// Review-10 P0 counterexample suite:
//   P0 #1: Hidden group key must NOT fabricate fake unique_keys or drop DISTINCT
//   P0 #2: FilterInRange / FilterScalar / post-slice OrderBy must wrap LIMIT/OFFSET
//   P0 #3: Pivot rank proof, strict binder validation, and authoritative replay SQL emission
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
    input: { namespace: "depot", onto_source: ontoSource, dialect, cases },
  });
  const payload = resp.ok ?? resp;
  assert.equal(payload.ok, true, `depot.onto failed: ${payload.onto_error}`);
  return new Map(payload.results.map((r) => [r.file, r]));
}

function getResultQuery(r, name = "result") {
  const qs = r.batch?.queries ?? [];
  return qs.find((q) => q.name === name) ?? qs[0] ?? null;
}

// =============================================================================
// P0 #1: Hidden group key must NOT fabricate fake unique_keys or drop DISTINCT
// =============================================================================
{
  const onto = `
    ontology depot;
    dataset WH from "wh_base" {
      id: Integer from "id";
      policy id(filter, group, sort);
      region: Text from "region";
      policy region(filter, group, sort);
      grain(id);
    }
  `;
  const res = compileCases(onto, "Sqlite", [
    {
      file: "p0_1_hidden_key.dari",
      source: `
        data result = query! {
          from(depot::WH as w)
          |> group_by({ id: w.id })
          |> project({ region: w.region, n: count() })
          |> order_by(asc($.region), asc($.n))
          |> top(10)
        };
      `,
    },
    {
      file: "p0_1_distinct.dari",
      source: `
        data result = query! {
          from(depot::WH as w)
          |> group_by({ id: w.id })
          |> project({ region: w.region, n: count() })
          |> distinct()
          |> order_by(asc($.region), asc($.n))
          |> top(10)
        };
      `,
    },
  ]);

  const rHidden = getResultQuery(res.get("p0_1_hidden_key.dari"));
  assert.ok(rHidden?.result?.plan?.sql, `p0_1_hidden_key failed: ${JSON.stringify(res.get("p0_1_hidden_key.dari"))}`);
  const keys = rHidden.result.plan.key_columns;
  assert.ok(!Array.isArray(keys) || !keys.includes("region"), `region must NOT be claimed as unique key, got key_columns=${JSON.stringify(keys)}`);

  const rDistinct = getResultQuery(res.get("p0_1_distinct.dari"));
  assert.ok(rDistinct?.result?.plan?.sql, `p0_1_distinct failed: ${JSON.stringify(res.get("p0_1_distinct.dari"))}`);
  const sql = rDistinct.result.plan.sql;
  assert.match(sql, /SELECT DISTINCT/i, `DISTINCT must be preserved when group key is hidden:\n${sql}`);

  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE wh_base (id INTEGER, region TEXT); INSERT INTO wh_base VALUES (1, 'West'), (2, 'West');`);
  const rows = db.prepare(sql).all();
  assert.equal(rows.length, 1, `expected 1 distinct row ('West', 1), got ${JSON.stringify(rows)}\nSQL: ${sql}`);
  assert.equal(rows[0].region, "West");
  assert.equal(Number(rows[0].n), 1);
  console.log("[review10] P0 #1 (hidden group key / DISTINCT) PASSED");
}

// =============================================================================
// P0 #2: FilterInRange / FilterScalar / post-slice OrderBy must wrap LIMIT/OFFSET
// =============================================================================
{
  const onto = `
    ontology depot;
    dataset READING from "reading" {
      shelf_id: Integer from "shelf_id";
      policy shelf_id(filter, group, sort);
      ts: Instant from "ts_ms" using EpochMillis;
      policy ts(filter, group, sort);
      amount: Float from "amount";
      policy amount(filter, group, sort);
      grain(shelf_id, ts);
    }
  `;
  const winStart = 1700000000000;
  const winEnd = 1700003600000;
  const res = compileCases(onto, "Sqlite", [
    {
      file: "p0_2_top_then_in_range.dari",
      source: `
        data ctx = context! { now: Context::Now };
        data win = rolling_range(ctx.now, hours(1));
        data result = query! {
          from(depot::READING as r)
          |> order_by(asc(r.shelf_id), asc(r.ts))
          |> top(1)
          |> filter(in_range(r.ts, win))
          |> count()
        };
      `,
    },
    {
      file: "p0_2_in_range_then_top.dari",
      source: `
        data ctx = context! { now: Context::Now };
        data win = rolling_range(ctx.now, hours(1));
        data result = query! {
          from(depot::READING as r)
          |> filter(in_range(r.ts, win))
          |> order_by(asc(r.shelf_id), asc(r.ts))
          |> top(1)
          |> count()
        };
      `,
    },
    {
      file: "p0_2_top_then_scalar.dari",
      source: `
        data result = query! {
          from(depot::READING as r)
          |> order_by(asc(r.shelf_id), asc(r.ts))
          |> top(1)
          |> filter(is_some(r.amount))
          |> count()
        };
      `,
    },
  ]);

  const qAfter = getResultQuery(res.get("p0_2_top_then_in_range.dari"));
  assert.ok(qAfter?.result?.plan?.sql, `p0_2_top_then_in_range failed: ${JSON.stringify(res.get("p0_2_top_then_in_range.dari"))}`);
  const sqlAfter = qAfter.result.plan.sql;
  const limitIdx = sqlAfter.indexOf("LIMIT 1");
  const whereIdx = sqlAfter.indexOf("WHERE");
  assert.ok(limitIdx >= 0 && whereIdx > limitIdx, `LIMIT 1 must appear INSIDE subquery before outer WHERE:\n${sqlAfter}`);

  const qBefore = getResultQuery(res.get("p0_2_in_range_then_top.dari"));
  assert.ok(qBefore?.result?.plan?.sql, `p0_2_in_range_then_top failed: ${JSON.stringify(res.get("p0_2_in_range_then_top.dari"))}`);
  const sqlBefore = qBefore.result.plan.sql;

  const qScalar = getResultQuery(res.get("p0_2_top_then_scalar.dari"));
  assert.ok(qScalar?.result?.plan?.sql, `p0_2_top_then_scalar failed: ${JSON.stringify(res.get("p0_2_top_then_scalar.dari"))}`);
  const sqlScalar = qScalar.result.plan.sql;
  assert.ok(sqlScalar.indexOf("LIMIT 1") < sqlScalar.indexOf("WHERE"), `scalar filter must be OUTSIDE LIMIT 1 subquery:\n${sqlScalar}`);

  // Execute on SQLite: row 1 is expired, row 2 is in window
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE reading (shelf_id INTEGER, ts_ms INTEGER, amount REAL);`);
  const ins = db.prepare("INSERT INTO reading VALUES (?, ?, ?)");
  ins.run(1, winStart - 10000, null); // expired, shelf 1, null amount
  ins.run(2, winStart + 10000, 100.0); // in window, shelf 2, non-null amount

  const bindTime = (sql, params) => {
    let out = sql;
    const vals = [];
    // Replace named :__dari_epoch_N or :__dari_N params with ?
    out = out.replace(/:__dari_(?:epoch_)?(\d+)/g, (_, idx) => {
      const p = params[Number(idx)];
      vals.push(p?.field === "start" ? winStart : winEnd);
      return "?";
    });
    return { sql: out, vals };
  };

  const bAfter = bindTime(sqlAfter, qAfter.result.parameters ?? []);
  const cntAfter = Number(Object.values(db.prepare(bAfter.sql).get(...bAfter.vals))[0]);
  assert.equal(cntAfter, 0, `top(1) |> filter(in_range) must return 0, got ${cntAfter}\nSQL: ${bAfter.sql}`);

  const bBefore = bindTime(sqlBefore, qBefore.result.parameters ?? []);
  const cntBefore = Number(Object.values(db.prepare(bBefore.sql).get(...bBefore.vals))[0]);
  assert.equal(cntBefore, 1, `filter(in_range) |> top(1) must return 1, got ${cntBefore}\nSQL: ${bBefore.sql}`);

  const cntScalar = Number(Object.values(db.prepare(sqlScalar).get())[0]);
  assert.equal(cntScalar, 0, `top(1) |> filter(scalar) must return 0, got ${cntScalar}\nSQL: ${sqlScalar}`);

  console.log("[review10] P0 #2 (slice boundary for FilterInRange / FilterScalar) PASSED");
}

// =============================================================================
// P0 #3: Pivot ranking proof, strict binding, and authoritative replay SQL
// =============================================================================
{
  const onto = `
    ontology depot;
    dataset READING from "reading" {
      bucket: Text from "bucket";
      policy bucket(filter, group, sort);
      bin_id: Text from "bin_id";
      policy bin_id(filter, group, sort);
      seq: Integer from "seq";
      policy seq(filter, group, sort);
      amount: Real from "amount" metric sample_amount allow(mean, sum, min, max);
      other: Real from "other" metric other_amount allow(mean, sum);
      grain(bucket, bin_id, seq);
    }
  `;
  const res = compileCases(onto, "Sqlite", [
    // Strict binder rejections
    {
      file: "bad_dir.dari",
      source: `data result = query! { from(depot::READING as r) |> group_by({ b: r.bucket, c: r.bin_id }) |> project({ b: $.b, c: $.c, v: avg(r.amount) }) |> pivot({ index: $.b, columns: $.c, values: $.v, max_columns: 1, rank_columns: [bogus(sum($.v))] }) |> fit_to_view() };`,
    },
    {
      file: "bad_score.dari",
      source: `data result = query! { from(depot::READING as r) |> group_by({ b: r.bucket, c: r.bin_id }) |> project({ b: $.b, c: $.c, v: avg(r.amount) }) |> pivot({ index: $.b, columns: $.c, values: $.v, max_columns: 1, rank_columns: [desc(median($.v))] }) |> fit_to_view() };`,
    },
    {
      file: "bad_target.dari",
      source: `data result = query! { from(depot::READING as r) |> group_by({ b: r.bucket, c: r.bin_id }) |> project({ b: $.b, c: $.c, v: avg(r.amount), o: avg(r.other) }) |> pivot({ index: $.b, columns: $.c, values: $.v, max_columns: 1, rank_columns: [desc(window_measure($.o))] }) |> fit_to_view() };`,
    },
    {
      file: "bad_extra_arg.dari",
      source: `data result = query! { from(depot::READING as r) |> group_by({ b: r.bucket, c: r.bin_id }) |> project({ b: $.b, c: $.c, v: avg(r.amount) }) |> pivot({ index: $.b, columns: $.c, values: $.v, max_columns: 1, rank_columns: [desc(window_measure($.v), $.c)] }) |> fit_to_view() };`,
    },
    // Valid axis asc vs desc
    {
      file: "axis_asc.dari",
      source: `data result = query! { from(depot::READING as r) |> group_by({ b: r.bucket, c: r.bin_id }) |> project({ b: $.b, c: $.c, v: avg(r.amount) }) |> pivot({ index: $.b, columns: $.c, values: $.v, max_columns: 1, rank_columns: [asc($.c)] }) |> fit_to_view() };`,
    },
    {
      file: "axis_desc.dari",
      source: `data result = query! { from(depot::READING as r) |> group_by({ b: r.bucket, c: r.bin_id }) |> project({ b: $.b, c: $.c, v: avg(r.amount) }) |> pivot({ index: $.b, columns: $.c, values: $.v, max_columns: 1, rank_columns: [desc($.c)] }) |> fit_to_view() };`,
    },
    // Valid window_measure replay with unequal bucket counts:
    //   A = [100, 0] -> sum=100, avg=50
    //   B = [60]     -> sum=60,  avg=60 (winner under AVG replay, loser under SUM!)
    {
      file: "win_measure.dari",
      source: `data result = query! { from(depot::READING as r) |> group_by({ b: r.bucket, c: r.bin_id }) |> project({ b: $.b, c: $.c, v: avg(r.amount) }) |> pivot({ index: $.b, columns: $.c, values: $.v, max_columns: 1, rank_columns: [desc(window_measure($.v)), asc($.c)] }) |> fit_to_view() };`,
    },
  ]);

  for (const bad of ["bad_dir.dari", "bad_score.dari", "bad_target.dari", "bad_extra_arg.dari"]) {
    const r = res.get(bad);
    assert.equal(Boolean(r?.batch?.accepted), false, `${bad} must be rejected, got accepted: ${JSON.stringify(r)}`);
  }

  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE reading (bucket TEXT, bin_id TEXT, seq INTEGER, amount REAL, other REAL);`);
  const ins = db.prepare("INSERT INTO reading VALUES (?, ?, ?, ?, ?)");
  ins.run("h1", "A", 1, 100.0, 1.0);
  ins.run("h1", "A", 2, 0.0, 1.0);
  ins.run("h1", "B", 1, 60.0, 1.0);

  const runPivot = (file) => {
    const q = getResultQuery(res.get(file));
    assert.ok(q?.result?.plan?.sql, `${file} failed: ${JSON.stringify(res.get(file))}`);
    const sql = q.result.plan.sql
      .replaceAll(":__dari_viewport_limit", "10")
      .replaceAll(":__dari_viewport_offset", "0");
    return { sql, row: db.prepare(sql).get() };
  };

  const asc = runPivot("axis_asc.dari");
  const desc = runPivot("axis_desc.dari");
  assert.equal(JSON.parse(asc.row.cells)[0][0], "A", `axis_asc must select A, got ${asc.row.cells}\nSQL: ${asc.sql}`);
  assert.equal(JSON.parse(desc.row.cells)[0][0], "B", `axis_desc must select B, got ${desc.row.cells}\nSQL: ${desc.sql}`);
  assert.doesNotMatch(asc.sql, /SUM\(pivot_value\)/i, `axis ranking must NOT use SUM(pivot_value):\n${asc.sql}`);

  const win = runPivot("win_measure.dari");
  assert.match(win.sql, /col_replay_score/i, `window_measure must use replay score CTE:\n${win.sql}`);
  assert.doesNotMatch(win.sql, /SUM\(pivot_value\)/i, `window_measure must NOT fall back to SUM(pivot_value):\n${win.sql}`);
  assert.equal(JSON.parse(win.row.cells)[0][0], "B", `window_measure AVG replay must pick B (60 > 50), got ${win.row.cells}\nSQL: ${win.sql}`);

  console.log("[review10] P0 #3 (pivot rank strict bind + axis/replay SQL) PASSED");
}

console.log("[review10] ALL P0 COUNTEREXAMPLE CHECKS PASSED");
