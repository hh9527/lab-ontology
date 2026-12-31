// Review-10 Batch 2 counterexample suite:
//   #4: count_if empty-input SQL returns 0 (not NULL) & UQL ungrouped count uses COALESCE(..., 0)
//   #5: Strict call signature arity checks (time_bucket, count_if, asc/desc, nth, slice, distinct, fit_to_view)
//   #6: Literal-safe SQL post-processing (quotes with doubled '') & structured AST binding/consumption checks
//   #7: Prefix-preserving result_ordering (stop at first hidden leading sort column)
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
  const qs = r?.batch?.queries ?? [];
  return qs.find((q) => q.name === name) ?? qs[0] ?? null;
}

// =============================================================================
// #4: count_if empty-input SQL returns 0 & UQL COALESCE(..., 0)
// =============================================================================
{
  const onto = `
    ontology depot;
    dataset ITEM from "item" {
      id: Integer from "id";
      policy id(filter, group, sort);
      grp: Text from "grp";
      policy grp(filter, group, sort);
      score: Integer? from "score";
      policy score(filter, group, sort);
      grain(id);
    }
  `;
  const condSrc = `
    data result = query! {
      from(depot::ITEM as i)
      |> group_by({})
      |> project({ hits: count_if(i.score > 10), total: count() })
      |> into_one()
    };
  `;
  const grpSrc = `
    data result = query! {
      from(depot::ITEM as i)
      |> group_by({ g: i.grp })
      |> project({ g: $.g, hits: count_if(i.score > 10) })
      |> order_by(asc($.g))
      |> top(10)
    };
  `;
  const sqRes = compileCases(onto, "Sqlite", [
    { file: "cond_global.dari", source: condSrc },
    { file: "cond_grouped.dari", source: grpSrc },
  ]);
  const uqlRes = compileCases(onto, "Uql", [
    { file: "cond_global_uql.dari", source: condSrc },
  ]);

  const qGlobal = getResultQuery(sqRes.get("cond_global.dari"));
  assert.ok(qGlobal?.result?.plan?.sql, `cond_global failed: ${JSON.stringify(sqRes.get("cond_global.dari"))}`);
  const sqlG = qGlobal.result.plan.sql;
  assert.match(sqlG, /COUNT\s*\(\s*CASE\s+WHEN/i, `count_if should emit COUNT(CASE WHEN ...), got:\n${sqlG}`);

  const qGrp = getResultQuery(sqRes.get("cond_grouped.dari"));
  assert.ok(qGrp?.result?.plan?.sql, `cond_grouped failed: ${JSON.stringify(sqRes.get("cond_grouped.dari"))}`);

  const qUql = getResultQuery(uqlRes.get("cond_global_uql.dari"));
  assert.ok(qUql?.result?.plan?.sql, `cond_global_uql failed: ${JSON.stringify(uqlRes.get("cond_global_uql.dari"))}`);
  assert.match(qUql.result.plan.sql, /COALESCE\s*\(\s*COUNT\s*\(\s*CASE\s+WHEN/i, `UQL ungrouped count_if must wrap COALESCE, got:\n${qUql.result.plan.sql}`);
  assert.match(qUql.result.plan.sql, /COALESCE\s*\(\s*COUNT\s*\(\s*\*\s*\)\s*,\s*0\s*\)/i, `UQL ungrouped count() in reduce_many_cond must wrap COALESCE, got:\n${qUql.result.plan.sql}`);

  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE item (id INTEGER, grp TEXT, score INTEGER);`);
  // (1) Empty input
  let row = db.prepare(sqlG).get();
  assert.strictEqual(Number(row.hits), 0, `empty input must yield 0, got ${JSON.stringify(row)}`);
  assert.notStrictEqual(row.hits, null, `empty input must not yield NULL`);
  assert.strictEqual(db.prepare(qGrp.result.plan.sql).all().length, 0, "empty input grouped must yield 0 rows");
  // (2) All false
  db.exec(`INSERT INTO item VALUES (1, 'a', 1), (2, 'a', 5);`);
  row = db.prepare(sqlG).get();
  assert.strictEqual(Number(row.hits), 0, `all-false must yield 0, got ${JSON.stringify(row)}`);
  // (3) All NULL (UNKNOWN)
  db.exec(`DELETE FROM item; INSERT INTO item VALUES (1, 'a', NULL), (2, 'b', NULL);`);
  row = db.prepare(sqlG).get();
  assert.strictEqual(Number(row.hits), 0, `all-UNKNOWN must yield 0, got ${JSON.stringify(row)}`);
  // (4) Mixed grouped
  db.exec(`INSERT INTO item VALUES (3, 'c', 20);`);
  const grows = db.prepare(qGrp.result.plan.sql).all();
  assert.equal(grows.length, 3);
  assert.strictEqual(Number(grows.find((r) => r.g === "a").hits), 0);
  assert.strictEqual(Number(grows.find((r) => r.g === "c").hits), 1);

  console.log("[review10-b2] #4 (count_if empty-input & UQL COALESCE parity) PASSED");
}

// =============================================================================
// #5: Strict call signature arity checks
// =============================================================================
{
  const onto = `
    ontology depot;
    dataset LOG from "log" {
      id: Integer from "id";
      policy id(filter, group, sort);
      ts: Instant from "ts_ms" using EpochMillis;
      policy ts(filter, group, sort);
      val: Integer from "val";
      policy val(filter, group, sort);
      grain(id);
    }
  `;
  const badCases = [
    {
      file: "tb_3arg.dari",
      expectSub: "TimeZone",
      source: `
        data result = query! {
          from(depot::LOG as l)
          |> group_by({ b: time_bucket(l.ts, BucketUnit::Day, "Asia/Shanghai") })
          |> project({ b: $.b, n: count() })
          |> order_by(asc($.b))
          |> top(10)
        };
      `,
    },
    {
      file: "tb_4arg.dari",
      expectSub: "2 or 3 arguments",
      source: `
        data result = query! {
          from(depot::LOG as l)
          |> group_by({ b: time_bucket(l.ts, BucketUnit::Day, TimeZone("UTC"), "extra") })
          |> project({ b: $.b, n: count() })
          |> order_by(asc($.b))
          |> top(10)
        };
      `,
    },
    {
      file: "count_if_2arg.dari",
      expectSub: "count_if",
      source: `
        data result = query! {
          from(depot::LOG as l)
          |> group_by({})
          |> project({ n: count_if(l.val > 0, l.val < 10) })
          |> into_one()
        };
      `,
    },
    {
      file: "asc_2arg.dari",
      expectSub: "asc",
      source: `
        data result = query! {
          from(depot::LOG as l)
          |> order_by(asc(l.val, l.id))
          |> top(5)
        };
      `,
    },
    {
      file: "nth_2arg.dari",
      expectSub: "nth",
      source: `
        data result = query! {
          from(depot::LOG as l)
          |> order_by(asc(l.id))
          |> nth(1, 2)
        };
      `,
    },
    {
      file: "slice_3arg.dari",
      expectSub: "slice",
      source: `
        data result = query! {
          from(depot::LOG as l)
          |> order_by(asc(l.id))
          |> slice(5, 0, 99)
        };
      `,
    },
    {
      file: "distinct_1arg.dari",
      expectSub: "distinct",
      source: `
        data result = query! {
          from(depot::LOG as l)
          |> distinct(l.val)
          |> order_by(asc(l.id))
          |> top(5)
        };
      `,
    },
  ];
  const res = compileCases(onto, "Sqlite", badCases.map(({ file, source }) => ({ file, source })));
  for (const bc of badCases) {
    const r = res.get(bc.file);
    assert.equal(Boolean(r?.batch?.accepted), false, `${bc.file} must be rejected`);
    const diags = r?.batch?.queries?.[0]?.diagnostics ?? r?.issues ?? [];
    assert.ok(diags.length > 0, `${bc.file} must emit a diagnostic`);
    assert.ok(
      diags.some((d) => String(d.message ?? "").includes(bc.expectSub)),
      `${bc.file} expected diagnostic containing "${bc.expectSub}", got: ${JSON.stringify(diags)}`,
    );
  }
  console.log("[review10-b2] #5 (strict call signature arity checks) PASSED");

  // Positive 3-arg time_bucket tests (SQLite & UQL) + UQL Year rejection
  const tbSqlite = compileCases(onto, "Sqlite", [
    {
      file: "tb_ctx_tz.dari",
      source: `
        data ctx = context! { tz: Context::ClientTz };
        data result = query! {
          from(depot::LOG as l)
          |> group_by({ b: time_bucket(l.ts, BucketUnit::Day, ctx.tz) })
          |> project({ b: $.b, n: count() })
          |> order_by(asc($.b))
          |> top(10)
        };
      `,
    },
    {
      file: "tb_tz_lit.dari",
      source: `
        data result = query! {
          from(depot::LOG as l)
          |> group_by({ b: time_bucket(l.ts, BucketUnit::Month, TimeZone("Asia/Shanghai")) })
          |> project({ b: $.b, n: count() })
          |> order_by(asc($.b))
          |> top(10)
        };
      `,
    },
    {
      file: "tb_hod.dari",
      source: `
        data result = query! {
          from(depot::LOG as l)
          |> group_by({ h: time_bucket(l.ts, BucketUnit::HourOfDay, TimeZone("Asia/Shanghai")) })
          |> project({ h: $.h, n: count() })
          |> order_by(asc($.h))
          |> top(24)
        };
      `,
    },
  ]);
  const qCtxTz = getResultQuery(tbSqlite.get("tb_ctx_tz.dari"));
  assert.ok(qCtxTz?.result?.plan?.sql?.includes("dari_calendar_bucket("), `tb_ctx_tz sql: ${qCtxTz?.result?.plan?.sql}`);
  assert.ok(qCtxTz?.result?.plan?.sql?.includes("'Day'"), `tb_ctx_tz Day: ${qCtxTz?.result?.plan?.sql}`);
  assert.ok(
    (qCtxTz?.result?.parameters ?? []).some((p) => p.name === "ctx.tz" && p.logical === "TimeZone"),
    `tb_ctx_tz must bind ctx.tz as TimeZone: ${JSON.stringify(qCtxTz?.result?.parameters)}`,
  );
  const qTzLit = getResultQuery(tbSqlite.get("tb_tz_lit.dari"));
  assert.ok(
    qTzLit?.result?.plan?.sql?.includes("dari_calendar_bucket(") &&
      qTzLit?.result?.plan?.sql?.includes("'Month'") &&
      qTzLit?.result?.plan?.sql?.includes("'Asia/Shanghai'"),
    `tb_tz_lit sql: ${qTzLit?.result?.plan?.sql}`,
  );
  const qHod = getResultQuery(tbSqlite.get("tb_hod.dari"));
  assert.ok(
    qHod?.result?.plan?.sql?.includes("'HourOfDay'") && qHod?.result?.plan?.sql?.includes("'Asia/Shanghai'"),
    `tb_hod sql: ${qHod?.result?.plan?.sql}`,
  );

  const tbUql = compileCases(onto, "Uql", [
    {
      file: "tb_uql_day.dari",
      source: `
        data ctx = context! { tz: Context::ClientTz };
        data result = query! {
          from(depot::LOG as l)
          |> group_by({ b: time_bucket(l.ts, BucketUnit::Day, ctx.tz) })
          |> project({ b: $.b, n: count() })
          |> order_by(asc($.b))
          |> top(10)
        };
      `,
    },
    {
      file: "tb_uql_year.dari",
      source: `
        data ctx = context! { tz: Context::ClientTz };
        data result = query! {
          from(depot::LOG as l)
          |> group_by({ b: time_bucket(l.ts, BucketUnit::Year, ctx.tz) })
          |> project({ b: $.b, n: count() })
          |> order_by(asc($.b))
          |> top(10)
        };
      `,
    },
  ]);
  const qUqlDay = getResultQuery(tbUql.get("tb_uql_day.dari"));
  assert.ok(qUqlDay?.result?.plan?.sql?.includes("date_trunc('day',"), `tb_uql_day sql: ${qUqlDay?.result?.plan?.sql}`);
  assert.ok(
    (qUqlDay?.result?.parameters ?? []).some((p) => p.name === "ctx.tz" && p.logical === "TimeZone"),
    `tb_uql_day must bind ctx.tz as TimeZone: ${JSON.stringify(qUqlDay?.result?.parameters)}`,
  );
  const rUqlYear = tbUql.get("tb_uql_year.dari");
  assert.equal(Boolean(rUqlYear?.batch?.accepted), false, `tb_uql_year must be rejected on UQL: ${JSON.stringify(rUqlYear)}`);
  console.log("[review10-b2] #5b (3-arg time_bucket SQLite & UQL) PASSED");
}

// =============================================================================
// #6: Literal-safe SQL post-processing & structured AST binding checks
// =============================================================================
{
  const onto = `
    ontology depot;
    dataset NOTE from "note" {
      id: Integer from "id";
      policy id(filter, group, sort);
      msg: Text from "msg";
      policy msg(filter, group, sort);
      ts: Instant from "ts_ms" using EpochMillis;
      policy ts(filter, group, sort);
      grain(id);
    }
  `;
  const tricky = "it''s :__dari_ext_fake checked_real( LIMIT ? OFFSET ? SELECT COUNT(*) AS n FROM (";
  const res = compileCases(onto, "Sqlite", [
    {
      file: "lit_safe.dari",
      source: `
        data result = query! {
          from(depot::NOTE as n)
          |> filter(n.msg == "${tricky.replaceAll("''", "'")}")
          |> order_by(asc(n.id))
          |> fit_to_view()
        };
      `,
    },
    {
      file: "lit_pg.dari",
      source: `
        data result = query! {
          from(depot::NOTE as n)
          |> filter(n.msg == "what? it's :__dari_ext_fake")
          |> order_by(asc(n.id))
          |> fit_to_view()
        };
      `,
    },
    {
      file: "lit_exact_ext.dari",
      source: `
        data result = query! {
          from(depot::NOTE as n)
          |> filter(n.msg == ":__dari_ext_fake")
          |> order_by(asc(n.id))
          |> top(1)
        };
      `,
    },
    {
      file: "lit_exact_qmark.dari",
      source: `
        data result = query! {
          from(depot::NOTE as n)
          |> filter(n.msg == "?")
          |> order_by(asc(n.id))
          |> top(1)
        };
      `,
    },
    {
      file: "unconsumed_subname.dari",
      source: `
        data q = query! {
          from(depot::NOTE as n)
        };
        data result = query! {
          from(depot::NOTE as n)
          |> filter(n.msg == "q")
          |> order_by(asc(n.id))
          |> top(1)
        };
      `,
    },
  ]);

  const qLit = getResultQuery(res.get("lit_safe.dari"));
  assert.ok(qLit?.result?.plan?.sql, `lit_safe failed: ${JSON.stringify(res.get("lit_safe.dari"))}`);
  const sqlLit = qLit.result.plan.sql;
  assert.ok(sqlLit.includes(tricky), `string literal was corrupted in SQL:\n${sqlLit}`);
  assert.equal((qLit.result.parameters ?? []).length, 0, `fake external inside string literal must not create bindings, got: ${JSON.stringify(qLit.result.parameters)}`);
  assert.ok(sqlLit.endsWith("LIMIT :__dari_viewport_limit OFFSET :__dari_viewport_offset"), `outer viewport LIMIT/OFFSET must be rewritten:\n${sqlLit}`);

  const qExtSqlite = getResultQuery(res.get("lit_exact_ext.dari"));
  assert.ok(qExtSqlite?.result?.plan?.sql?.includes("':__dari_ext_fake'"), `SQLite exact ':__dari_ext_fake' literal corrupted:\n${qExtSqlite?.result?.plan?.sql}`);
  assert.equal((qExtSqlite.result.parameters ?? []).length, 0, `SQLite ':__dari_ext_fake' must produce 0 params`);
  const qQmarkSqlite = getResultQuery(res.get("lit_exact_qmark.dari"));
  assert.ok(qQmarkSqlite?.result?.plan?.sql?.includes("'?'"), `SQLite exact '?' literal corrupted:\n${qQmarkSqlite?.result?.plan?.sql}`);
  assert.equal((qQmarkSqlite.result.parameters ?? []).length, 0, `SQLite '?' must produce 0 params`);

  // Unconsumed helper query `q` must NOT be treated as referenced merely because `result` contains string literal "q"
  const uncons = res.get("unconsumed_subname.dari");
  assert.equal(Boolean(uncons?.batch?.accepted), false, `unconsumed unbounded query 'q' must fail remote-row-bound even when another query contains literal "q":\n${JSON.stringify(uncons)}`);

  console.log("[review10-b2] #6 (literal-safe SQL & structured AST refs) PASSED");
}

// =============================================================================
// #7: Prefix-preserving result_ordering
// =============================================================================
{
  const onto = `
    ontology depot;
    dataset ROW from "row_data" {
      id: Integer from "id";
      policy id(filter, group, sort);
      a: Integer from "a";
      policy a(filter, group, sort);
      b: Integer from "b";
      policy b(filter, group, sort);
      grain(id);
    }
  `;
  const res = compileCases(onto, "Sqlite", [
    {
      file: "hide_leading.dari",
      source: `
        data result = query! {
          from(depot::ROW as r)
          |> order_by(asc(r.a), asc(r.b))
          |> top(10)
          |> project({ b: r.b })
        };
      `,
    },
    {
      file: "keep_prefix.dari",
      source: `
        data result = query! {
          from(depot::ROW as r)
          |> order_by(asc(r.a), desc(r.b))
          |> top(10)
          |> project({ a: r.a })
        };
      `,
    },
    {
      file: "keep_both.dari",
      source: `
        data result = query! {
          from(depot::ROW as r)
          |> order_by(asc(r.a), desc(r.b))
          |> top(10)
          |> project({ a: r.a, b: r.b })
        };
      `,
    },
  ]);

  const qHide = getResultQuery(res.get("hide_leading.dari"));
  assert.ok(qHide?.result?.plan, `hide_leading failed: ${JSON.stringify(res.get("hide_leading.dari"))}`);
  assert.deepEqual(
    qHide.result.plan.ordering,
    [],
    `hiding leading sort column 'a' must NOT publish 'b' as sorted, got: ${JSON.stringify(qHide.result.plan.ordering)}`,
  );

  const qPrefix = getResultQuery(res.get("keep_prefix.dari"));
  assert.ok(qPrefix?.result?.plan, `keep_prefix failed: ${JSON.stringify(res.get("keep_prefix.dari"))}`);
  assert.deepEqual(
    qPrefix.result.plan.ordering,
    [{ key: "a", direction: "asc" }],
    `keeping leading sort column 'a' must publish prefix [{key:'a',direction:'asc'}], got: ${JSON.stringify(qPrefix.result.plan.ordering)}`,
  );

  const qKeep = getResultQuery(res.get("keep_both.dari"));
  assert.ok(qKeep?.result?.plan, `keep_both failed: ${JSON.stringify(res.get("keep_both.dari"))}`);
  assert.deepEqual(
    qKeep.result.plan.ordering,
    [{ key: "a", direction: "asc" }, { key: "b", direction: "desc" }],
    `keeping both sort columns must preserve exact order & directions`,
  );

  console.log("[review10-b2] #7 (prefix-preserving result_ordering) PASSED");
}

console.log("[review10-b2] ALL BATCH 2 COUNTEREXAMPLE CHECKS PASSED");
