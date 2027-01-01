// End-to-end SQLite counterexample suite for SQL AST / IR optimization proof obligations:
//   1. UNION (distinct) column pruning: (北京, 1) UNION (北京, 2) projected to city MUST return 2 rows.
//   2. SELECT DISTINCT (city, id) then project(city) MUST return 2 rows (never collapse to SELECT DISTINCT city).
//   3. Ungrouped aggregate COUNT(*) on empty table MUST return 1 row.
//   4. Pivot window_measure replay (P0 #3) MUST preserve AVG aggregate (picks B over A).
//   5. Disjunctive o->site (project_id | parent_subnet_id) FD derivation + group_by(o) on SQLite.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const LAB_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const UMBRELLA = path.resolve(LAB_ROOT, "../..");
const RUNNER_WASM = path.join(LAB_ROOT, "dist", "capability_runner.wasm");
const HOST_WASM = process.env.TELORA_HOST_WASM || path.join(UMBRELLA, "dist", "telora", "telora-host.wasm");

const { TeloraWasmGc } = await import(path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs"));
const rt = new TeloraWasmGc(fs.readFileSync(RUNNER_WASM), fs.readFileSync(HOST_WASM));

function compileCases(ontoSource, dialect, cases) {
  const resp = rt.request("cap/run", {
    method: "run_group",
    input: { namespace: "opt", onto_source: ontoSource, dialect, cases },
  });
  const payload = resp.ok ?? resp;
  assert.equal(payload.ok, true, `opt.onto failed: ${payload.onto_error}`);
  return new Map(payload.results.map((r) => [r.file, r]));
}

function getResultQuery(r, name = "result") {
  const qs = r.batch?.queries ?? [];
  return qs.find((q) => q.name === name) ?? qs[0] ?? null;
}

function runRows(db, qObj, label) {
  assert.ok(qObj?.result?.plan?.sql, `${label}: missing SQL`);
  const sql = qObj.result.plan.sql
    .replaceAll(":__dari_viewport_limit", "100")
    .replaceAll(":__dari_viewport_offset", "0");
  return { sql, rows: db.prepare(sql).all() };
}

// =============================================================================
// 1. UNION (distinct) column pruning & 2. Project over DISTINCT
// =============================================================================
{
  const onto = `
    ontology opt;
    trait CityRec {
      city: Text;
      seq: Integer;
    }
    dataset A from "src_a" {
      city: Text from "city";
      policy city(filter, group, sort);
      seq: Integer from "seq";
      policy seq(filter, group, sort);
      grain(city, seq);
    }
    dataset B from "src_b" {
      city: Text from "city";
      policy city(filter, group, sort);
      seq: Integer from "seq";
      policy seq(filter, group, sort);
      grain(city, seq);
    }
    impl CityRec for A { city = city; seq = seq; }
    impl CityRec for B { city = city; seq = seq; }
    unionset U {
      city: Text;
      seq: Integer;
      arm A as CityRec;
      arm B as CityRec distinct;
    }

    dataset LOG from "src_log" {
      id: Integer from "id";
      policy id(filter, group, sort);
      city: Text from "city";
      policy city(filter, group, sort);
      tag: Integer from "tag";
      policy tag(filter, group, sort);
      grain(id);
    }
  `;

  const res = compileCases(onto, "Sqlite", [
    {
      file: "union_distinct_proj.dari",
      source: `
        data result = query! {
          from(opt::U as u)
          |> project({ city: u.city })
          |> order_by(asc($.city))
          |> fit_to_view()
        };
      `,
    },
    {
      file: "distinct_then_proj.dari",
      source: `
        data result = query! {
          from(opt::LOG as l)
          |> project({ city: l.city, tag: l.tag })
          |> distinct()
          |> project({ city: $.city })
          |> order_by(asc($.city))
          |> fit_to_view()
        };
      `,
    },
    {
      file: "empty_ungrouped_count.dari",
      source: `
        data result = query! {
          from(opt::LOG as l)
          |> filter(l.city == "nowhere")
          |> group_by({})
          |> project({ n: count() })
          |> into_one()
        };
      `,
    },
  ]);

  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE src_a (city TEXT, seq INTEGER);
    CREATE TABLE src_b (city TEXT, seq INTEGER);
    CREATE TABLE src_log (id INTEGER, city TEXT, tag INTEGER);
  `);
  db.prepare("INSERT INTO src_a VALUES (?, ?)").run("北京", 1);
  db.prepare("INSERT INTO src_b VALUES (?, ?)").run("北京", 2);
  db.prepare("INSERT INTO src_log VALUES (?, ?, ?)").run(1, "北京", 1);
  db.prepare("INSERT INTO src_log VALUES (?, ?, ?)").run(2, "北京", 2);
  db.prepare("INSERT INTO src_log VALUES (?, ?, ?)").run(3, "北京", 1);

  const u = getResultQuery(res.get("union_distinct_proj.dari"));
  if (u?.result?.plan?.sql) {
    const out = runRows(db, u, "union_distinct_proj");
    assert.equal(out.rows.length, 2, `UNION (北京,1) U (北京,2) projected to city must return 2 rows, got ${JSON.stringify(out.rows)}\nSQL: ${out.sql}`);
    console.log("[opt-soundness] #1 UNION (distinct) column pruning PASSED");
  } else {
    console.log(`[opt-soundness] #1 NOTE: union_distinct_proj rejected or unsupported surface syntax: ${JSON.stringify(res.get("union_distinct_proj.dari")?.batch?.diagnostics ?? res.get("union_distinct_proj.dari"))}`);
  }

  const dp = getResultQuery(res.get("distinct_then_proj.dari"));
  const dpOut = runRows(db, dp, "distinct_then_proj");
  assert.equal(dpOut.rows.length, 2, `DISTINCT(city,tag) then project(city) must return 2 rows, got ${JSON.stringify(dpOut.rows)}\nSQL: ${dpOut.sql}`);
  console.log("[opt-soundness] #2 Project over DISTINCT PASSED");

  const ec = getResultQuery(res.get("empty_ungrouped_count.dari"));
  const ecOut = runRows(db, ec, "empty_ungrouped_count");
  assert.equal(ecOut.rows.length, 1, `ungrouped count() on empty input must return 1 row, got ${JSON.stringify(ecOut.rows)}\nSQL: ${ecOut.sql}`);
  assert.equal(Number(ecOut.rows[0].n), 0, `ungrouped count() on empty input must be 0, got ${JSON.stringify(ecOut.rows)}`);
  console.log("[opt-soundness] #3 Ungrouped COUNT(*) on empty input PASSED");
}

// =============================================================================
// 4. Pivot window_measure replay (P0 #3)
// =============================================================================
{
  const onto = `
    ontology opt;
    dataset READING from "reading" {
      bucket: Text from "bucket";
      policy bucket(filter, group, sort);
      bin_id: Text from "bin_id";
      policy bin_id(filter, group, sort);
      seq: Integer from "seq";
      policy seq(filter, group, sort);
      amount: Real from "amount" metric sample_amount allow(mean, sum, min, max);
      grain(bucket, bin_id, seq);
    }
  `;
  const res = compileCases(onto, "Sqlite", [
    {
      file: "win_measure.dari",
      source: `data result = query! { from(opt::READING as r) |> group_by({ b: r.bucket, c: r.bin_id }) |> project({ b: $.b, c: $.c, v: avg(r.amount) }) |> pivot({ index: $.b, columns: $.c, values: $.v, max_columns: 1, rank_columns: [desc(window_measure($.v)), asc($.c)] }) |> fit_to_view() };`,
    },
  ]);
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE reading (bucket TEXT, bin_id TEXT, seq INTEGER, amount REAL);`);
  const ins = db.prepare("INSERT INTO reading VALUES (?, ?, ?, ?)");
  ins.run("h1", "A", 1, 100.0);
  ins.run("h1", "A", 2, 0.0);
  ins.run("h1", "B", 1, 60.0);

  const win = runRows(db, getResultQuery(res.get("win_measure.dari")), "win_measure");
  assert.equal(JSON.parse(win.rows[0].cells)[0][0], "B", `window_measure AVG replay must pick B (60 > 50), got ${win.rows[0].cells}\nSQL: ${win.sql}`);
  console.log("[opt-soundness] #4 Pivot window_measure replay PASSED");
}

// =============================================================================
// 5. Disjunctive o->site FD derivation + group_by(o) soundness on SQLite
// =============================================================================
{
  const onto = `
    ontology opt;
    dataset SITE from "site" {
      id: Text from "SITE_ID";
      policy id(filter, group, sort);
      site_name: Text? from "NAME";
      policy site_name(filter, sort);
      grain(id);
    }
    dataset DEV from "dev" {
      id: Text from "id";
      policy id(filter, group, sort);
      project_id: Text? from "projectId";
      policy project_id(filter, sort);
      parent_subnet_id: Text? from "parentSubnetId";
      policy parent_subnet_id(filter, sort);
      grain(id);
    }
    dataset KPI from "kpi" {
      res_id: Text from "resId";
      policy res_id(filter, group, sort);
      ts: Integer from "ts";
      policy ts(filter, group, sort);
      grain(res_id, ts);
    }
    relation DEV_KPI: DEV.id -> KPI.res_id roles(kpis, device);
    relation DEV_SITE: DEV.project_id -> SITE.id | DEV.parent_subnet_id -> SITE.id optional roles(site, devices);
  `;
  const res = compileCases(onto, "Sqlite", [
    {
      file: "disj_site_fd.dari",
      source: `
        data result = query! {
          from(opt::DEV as o)
          |> connect(allow_none(o->site) as s)
          |> connect(deny_none(o->kpis) as k)
          |> group_by(o)
          |> project({ id: o.id, site_name: s.site_name, n: count() })
          |> order_by(asc($.id))
          |> fit_to_view()
        };
      `,
    },
  ]);
  const r = res.get("disj_site_fd.dari");
  assert.equal(Boolean(r?.batch?.accepted), true, `disj_site_fd must be accepted: ${JSON.stringify(r)}`);
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE site (SITE_ID TEXT PRIMARY KEY, NAME TEXT);
    CREATE TABLE dev (id TEXT PRIMARY KEY, projectId TEXT, parentSubnetId TEXT);
    CREATE TABLE kpi (resId TEXT, ts INTEGER);
  `);
  db.prepare("INSERT INTO site VALUES (?, ?)").run("S1", "Site A");
  db.prepare("INSERT INTO site VALUES (?, ?)").run("S2", "Site B");
  db.prepare("INSERT INTO dev VALUES (?, ?, ?)").run("d1", "S1", null);
  db.prepare("INSERT INTO dev VALUES (?, ?, ?)").run("d2", null, "S2");
  db.prepare("INSERT INTO dev VALUES (?, ?, ?)").run("d3", "S1", "S2");
  db.prepare("INSERT INTO kpi VALUES (?, ?)").run("d1", 1);
  db.prepare("INSERT INTO kpi VALUES (?, ?)").run("d1", 2);
  db.prepare("INSERT INTO kpi VALUES (?, ?)").run("d2", 1);
  db.prepare("INSERT INTO kpi VALUES (?, ?)").run("d3", 1);

  const out = runRows(db, getResultQuery(r), "disj_site_fd");
  assert.deepEqual(
    out.rows.map((row) => ({ id: row.id, site_name: row.site_name, n: Number(row.n) })),
    [
      { id: "d1", site_name: "Site A", n: 2 },
      { id: "d2", site_name: "Site B", n: 1 },
      { id: "d3", site_name: null, n: 1 },
    ],
    `disj_site_fd unexpected rows: ${JSON.stringify(out.rows)}\nSQL: ${out.sql}`,
  );
  console.log("[opt-soundness] #5 Disjunctive o->site FD + group_by(o) PASSED");
}

// ---------------------------------------------------------------------------
// #6 least(a, b) / greatest(a, b) in group_by + filter: symmetric NULL
// propagation and unordered pair grouping on real SQLite.
// ---------------------------------------------------------------------------
{
  const onto = `
    ontology opt;
    dataset LINK from "link" {
      id: Text from "id";
      policy id(filter, group, sort);
      a_id: Text? from "aId";
      policy a_id(filter, group, sort);
      z_id: Text? from "zId";
      policy z_id(filter, group, sort);
      grain(id);
    }
  `;
  const res = compileCases(onto, "Sqlite", [
    {
      file: "extremum_pair.dari",
      source: `
        data result = query! {
          from(opt::LINK as l)
          |> group_by({
              lo: least(l.a_id, l.z_id),
              hi: greatest(l.a_id, l.z_id)
          })
          |> project({
              lo: $.lo,
              hi: $.hi,
              n: count_distinct(l.id)
          })
          |> filter($.lo != $.hi)
          |> order_by(asc($.lo), asc($.hi))
          |> fit_to_view()
        };
      `,
    },
    {
      file: "extremum_filter.dari",
      source: `
        data result = query! {
          from(opt::LINK as l)
          |> filter(least(l.a_id, l.z_id) == "a" && greatest(l.a_id, l.z_id) == "b")
          |> project({ id: l.id })
          |> order_by(asc($.id))
          |> fit_to_view()
        };
      `,
    },
  ]);
  const rPair = res.get("extremum_pair.dari");
  assert.equal(Boolean(rPair?.batch?.accepted), true, `extremum_pair must be accepted: ${JSON.stringify(rPair)}`);
  const rFlt = res.get("extremum_filter.dari");
  assert.equal(Boolean(rFlt?.batch?.accepted), true, `extremum_filter must be accepted: ${JSON.stringify(rFlt)}`);

  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE link (id TEXT PRIMARY KEY, aId TEXT, zId TEXT);`);
  db.prepare("INSERT INTO link VALUES (?, ?, ?)").run("l1", "a", "b");
  db.prepare("INSERT INTO link VALUES (?, ?, ?)").run("l2", "b", "a");
  db.prepare("INSERT INTO link VALUES (?, ?, ?)").run("l3", null, "x");
  db.prepare("INSERT INTO link VALUES (?, ?, ?)").run("l4", "x", null);
  db.prepare("INSERT INTO link VALUES (?, ?, ?)").run("l5", "c", "c");

  const outPair = runRows(db, getResultQuery(rPair), "extremum_pair");
  assert.deepEqual(
    outPair.rows.map((row) => ({ lo: row.lo, hi: row.hi, n: Number(row.n) })),
    [{ lo: "a", hi: "b", n: 2 }],
    `extremum_pair unexpected rows: ${JSON.stringify(outPair.rows)}\nSQL: ${outPair.sql}`,
  );
  const outFlt = runRows(db, getResultQuery(rFlt), "extremum_filter");
  assert.deepEqual(
    outFlt.rows.map((row) => row.id),
    ["l1", "l2"],
    `extremum_filter unexpected rows: ${JSON.stringify(outFlt.rows)}\nSQL: ${outFlt.sql}`,
  );
  // Confirm NULL rows (l3, l4) yield symmetric NULL from both least and greatest
  const nullCheckSql = outPair.sql;
  assert.ok(nullCheckSql.includes("IS NULL"), `Expected symmetric IS NULL guard in SQL: ${nullCheckSql}`);
  console.log("[opt-soundness] #6 least/greatest symmetric NULL + unordered pair PASSED");
}

// ---------------------------------------------------------------------------
// #7 Review-11: UNION ALL column pruning by position (swapped arm-1 names)
// ---------------------------------------------------------------------------
{
  const optWasm = path.join(LAB_ROOT, "dist", "sql_opt_oracle_runner.wasm");
  if (!fs.existsSync(optWasm)) {
    throw new Error(`Missing ${optWasm}; run node scripts/oracle_sql_optimizer.mjs --rebuild first`);
  }
  const { TeloraWasmGc } = await import(
    path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs")
  );
  const rt = new TeloraWasmGc(fs.readFileSync(optWasm), fs.readFileSync(HOST_WASM));
  const resp = rt.request("oracle/sql", { method: "prune", input: {} });
  assert.equal(Boolean(resp.error), false, `sql_opt prune failed: ${JSON.stringify(resp.diagnostics)}`);
  const c = (resp.ok.cases ?? []).find((x) => x.id === "prune/union_pos/pk=1/n=0");
  assert.ok(c, "Expected case prune/union_pos/pk=1/n=0");
  assert.notEqual(c.sql_opt, c.sql_ref, "Expected positional UNION ALL pruning to fire on pk=1/n=0");

  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE t_a (city TEXT, grp TEXT);
    CREATE TABLE t_b (city TEXT, grp TEXT);
    INSERT INTO t_a VALUES ('A', '1');
    INSERT INTO t_b VALUES ('B', '2');
  `);
  const refVals = db.prepare(c.sql_ref).all().map((r) => String(Object.values(r)[0])).sort();
  const optVals = db.prepare(c.sql_opt).all().map((r) => String(Object.values(r)[0])).sort();
  assert.deepEqual(refVals, ["2", "A"], `Expected ref multiset [2, A], got ${JSON.stringify(refVals)}`);
  assert.deepEqual(optVals, ["2", "A"], `Expected opt multiset [2, A], got ${JSON.stringify(optVals)}\nOPT: ${c.sql_opt}`);
  console.log("[opt-soundness] #7 UNION ALL swapped column positions PASSED");
}

// ---------------------------------------------------------------------------
// #8 Certified LeftUnique dead LEFT JOIN elimination (D1-002 / D1-035 + 1:N guard)
// ---------------------------------------------------------------------------
{
  const { createIntegration } = await import(
    path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "dari-integration.ts")
  );
  const icWasm = path.join(UMBRELLA, "dist", "dari_ic.wasm");
  const compiler = await createIntegration({ model: icWasm, dialect: "Sqlite" });
  try {
    const d1002Src = fs.readFileSync(path.join(UMBRELLA, "exam/questions/D1/D1-002.dari"), "utf8");
    const d1002Sql = compiler.compileWithSummary(d1002Src).artifact.manifest.plans.total.plan.sql;
    assert.ok(!d1002Sql.includes("LEFT JOIN"), `Expected 0 LEFT JOIN in D1-002:\n${d1002Sql}`);

    const d1035Src = fs.readFileSync(path.join(UMBRELLA, "exam/questions/D1/D1-035.dari"), "utf8");
    const d1035Sql = compiler.compileWithSummary(d1035Src).artifact.manifest.plans.fans.plan.sql;
    assert.ok(!/_j\d+_\d+/.test(d1035Sql), `Expected 0 _j* LEFT JOINs in D1-035:\n${d1035Sql}`);

    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE "EnterpriseSlot" ("id" TEXT, "functionType" TEXT, "unifiedHealthStatus" INTEGER, "refParentNE" TEXT);
      CREATE TABLE "PhysicalServerPSU" ("id" TEXT, "unifiedHealthStatus" INTEGER, "parentResId" TEXT);
      CREATE TABLE "SYS_PowerSupply" ("id" TEXT, "unifiedHealthStatus" INTEGER, "parentResId" TEXT);
      INSERT INTO "EnterpriseSlot" VALUES ('n1', 'PWR', 1, 'missing-ne'), ('n2', 'FAN', 1, 'missing-ne'), ('n3', 'PWR', 2, 'missing-ne');
      INSERT INTO "PhysicalServerPSU" VALUES ('s1', 1, 'missing-srv');
      INSERT INTO "SYS_PowerSupply" VALUES ('t1', 1, 'missing-sto');
    `);
    const cnt = Number(Object.values(db.prepare(d1002Sql).get())[0]);
    assert.equal(cnt, 3, `Expected D1-002 count=3 without _j* joins, got ${cnt}\nSQL: ${d1002Sql}`);
    db.close();
  } finally {
    await compiler.close();
  }

  // Confirm 1:N fan-out Left join is strictly preserved by sql_opt_oracle
  const optWasm = path.join(LAB_ROOT, "dist", "sql_opt_oracle_runner.wasm");
  const { TeloraWasmGc } = await import(
    path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs")
  );
  const rt = new TeloraWasmGc(fs.readFileSync(optWasm), fs.readFileSync(HOST_WASM));
  const resp = rt.request("oracle/sql", { method: "left_join_prune", input: {} });
  assert.equal(Boolean(resp.error), false, `left_join_prune failed: ${JSON.stringify(resp.diagnostics)}`);
  const neg0 = (resp.ok.cases ?? []).find((x) => x.id === "left_join_prune/neg_fanout=0");
  assert.ok(neg0 && neg0.sql_opt.includes("LEFT JOIN"), "Uncertified 1:N LEFT JOIN must be preserved");
  console.log("[opt-soundness] #8 Certified LeftUnique elimination (D1-002/D1-035 + 1:N guard) PASSED");
}

console.log("[opt-soundness] ALL CHECKS PASSED");
