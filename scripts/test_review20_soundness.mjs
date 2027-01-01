// End-to-end Review-20 soundness verification suite.
// Uses real node:sqlite, capability_runner.wasm (ontoc+daric+onto), finalizeBoundaryTie,
// and routesByDatasetSymbol.
//
// Usage: node vendors/lab-ontology/scripts/test_review20_soundness.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const LAB_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const UMBRELLA = path.resolve(LAB_ROOT, "../..");
const HOST_WASM_PATH = process.env.TELORA_HOST_WASM || path.join(UMBRELLA, "dist", "telora", "telora-host.wasm");
const RUNNER_WASM = path.join(LAB_ROOT, "dist", "capability_runner.wasm");

const { TeloraWasmGc } = await import(path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs"));
const { finalizeBoundaryTie } = await import(path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "dari-integration.ts"));
const { routesByDatasetSymbol } = await import(path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "dataset-routes.ts"));

const rt = new TeloraWasmGc(fs.readFileSync(RUNNER_WASM), fs.readFileSync(HOST_WASM_PATH));

function compileGroup(namespace, ontoSource, cases, dialect = "Sqlite") {
  const resp = rt.request("cap/run", {
    method: "run_group",
    input: { namespace, onto_source: ontoSource.trimStart(), dialect, cases },
  });
  const payload = resp.ok ?? resp;
  assert.equal(payload?.ok, true, `ontoc failed: ${payload?.onto_error ?? JSON.stringify(payload)}`);
  return new Map((payload.results ?? []).map((r) => [r.file, r]));
}

function getPlan(res, name = "result") {
  assert.equal(res?.batch?.accepted, true, `query ${name} rejected: ${JSON.stringify(res?.issues ?? res?.diagnostics ?? res)}`);
  const q = (res.batch.queries ?? []).find((x) => x.name === name) ?? res.batch.queries?.[0];
  assert.ok(q?.result?.plan?.sql, `missing SQL for ${name}`);
  return q.result;
}

// =========================================================================
// 1. P0: is_member subset directionality, 3VL-safe complement, scope guard,
//    and pruned-empty column shape preservation on real SQLite.
// =========================================================================
{
  const ontoSrc = `
ontology r20;

domain PonCls {
  term OLT;
  term ONU;
}

default codec for PonCls : Text {
  OLT = "OLT";
  ONU = "ONU";
}

dataset NET_DEV from "t_net" {
  id: Text from "id";
  sortable id;
  name: Text from "name";
  policy name(filter, group, sort);
  grain(id);
}

dataset PON_DEV from "t_pon" {
  id: Text from "id";
  sortable id;
  name: Text from "name";
  policy name(filter, group, sort);
  classification: PonCls? from "cls";
  policy classification(filter, group);
  grain(id);
}

subset PON_OLT of PON_DEV where classification == OLT;
subset PON_ONU of PON_DEV where classification == ONU;

trait Device {
  id: Text;
  name: Text;
  grain(id);
}

impl Device for NET_DEV {
  id = id;
  name = name;
}

impl Device for PON_DEV {
  id = id;
  name = name;
}

unionset ALL_DEVICES of Device {
  member NET_DEV;
  member PON_DEV;
}
`;
  const results = compileGroup("r20", ontoSrc, [
    {
      file: "pos.dari",
      source: `data result = query! { from(r20::ALL_DEVICES as d) |> filter(is_member(r20::PON_OLT)) |> project({ id: d.id, name: d.name }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "neg.dari",
      source: `data result = query! { from(r20::ALL_DEVICES as d) |> filter(!is_member(r20::PON_OLT)) |> project({ id: d.id, name: d.name }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "after_slice.dari",
      source: `data result = query! { from(r20::ALL_DEVICES as d) |> order_by(asc(d.id)) |> top(1) |> filter(is_member(r20::PON_OLT)) };`,
    },
    {
      file: "empty_proj.dari",
      source: `data result = query! { from(r20::ALL_DEVICES as d) |> filter(is_member(r20::PON_OLT)) |> filter(!is_member(r20::PON_OLT)) |> project({ id: d.id, name: d.name }) };`,
    },
    {
      file: "empty_grp.dari",
      source: `data result = query! { from(r20::ALL_DEVICES as d) |> filter(is_member(r20::PON_OLT)) |> filter(!is_member(r20::PON_OLT)) |> group_by({ name: d.name }) |> project({ name: $.name, n: count() }) };`,
    },
    {
      file: "empty_cnt.dari",
      source: `data result = query! { from(r20::ALL_DEVICES as d) |> filter(is_member(r20::PON_OLT)) |> filter(!is_member(r20::PON_OLT)) |> group_by({}) |> project({ n: count() }) };`,
    },
  ]);

  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE t_net (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE t_pon (id TEXT PRIMARY KEY, name TEXT, cls TEXT);
    INSERT INTO t_net VALUES ('net-1', 'SW-1');
    INSERT INTO t_pon VALUES ('olt-1', 'OLT-1', 'OLT');
    INSERT INTO t_pon VALUES ('onu-1', 'ONU-1', 'ONU');
    INSERT INTO t_pon VALUES ('null-1', 'UNK-1', NULL);
  `);

  const posPlan = getPlan(results.get("pos.dari"));
  const negPlan = getPlan(results.get("neg.dari"));
  const posRows = db.prepare(posPlan.plan.sql).all();
  const negRows = db.prepare(negPlan.plan.sql).all();

  const posIds = posRows.map((r) => r.id);
  const negIds = negRows.map((r) => r.id);
  assert.deepEqual(posIds, ["olt-1"], `is_member(PON_OLT) wrong rows: ${JSON.stringify(posIds)}`);
  assert.deepEqual(negIds, ["net-1", "null-1", "onu-1"], `!is_member(PON_OLT) must keep ONU, NULL-cls, and NET: ${JSON.stringify(negIds)}`);

  const overlap = posIds.filter((x) => negIds.includes(x));
  assert.deepEqual(overlap, [], "positive and negative partitions must be disjoint");
  assert.deepEqual([...posIds, ...negIds].sort(), ["net-1", "null-1", "olt-1", "onu-1"], "union must recover all 4 input rows");

  // Scope guard: top(1) |> filter(is_member(...)) must be rejected.
  const sliceRes = results.get("after_slice.dari");
  assert.equal(sliceRes?.batch?.accepted, false, "is_member after top(1) MUST be rejected");
  const sliceMsg = JSON.stringify(sliceRes?.issues ?? sliceRes?.diagnostics ?? sliceRes);
  assert.match(sliceMsg, /slice/i, `expected slice guard message, got: ${sliceMsg}`);

  // Pruned-empty column shape into project, group_by, and global count().
  const emptyProjRows = db.prepare(getPlan(results.get("empty_proj.dari")).plan.sql).all();
  assert.deepEqual(emptyProjRows, [], "empty project must return 0 rows");
  const emptyGrpRows = db.prepare(getPlan(results.get("empty_grp.dari")).plan.sql).all();
  assert.deepEqual(emptyGrpRows, [], "empty group_by must return 0 rows");
  const emptyCntRows = db.prepare(getPlan(results.get("empty_cnt.dari")).plan.sql).all();
  assert.equal(emptyCntRows.length, 1, "empty global count must return 1 row");
  assert.equal(Number(emptyCntRows[0].n), 0, "empty global count must equal 0");

  db.close();
  console.log("[review20] 1. is_member subset partition + 3VL NULL + slice guard + empty shape: PASS");
}

// =========================================================================
// 2. P1: include_empty chunking (500, 501, 1000 pass on SQLite; 1001 rejected)
//    & 3. P1: 101-value viewport bounds (0 <= min_rows <= max_rows === 100).
// =========================================================================
function makeEnumOnto(n) {
  const terms = Array.from({ length: n }, (_, i) => `  term V${i};`).join("\n");
  const maps = Array.from({ length: n }, (_, i) => `  V${i} = "V${i}";`).join("\n");
  return `
ontology e${n};

domain Code {
  complete;
${terms}
}

default codec for Code : Text {
${maps}
}

dataset ITEM from "t_item" {
  id: Text from "id";
  sortable id;
  code: Code? from "code";
  policy code(filter, group, sort);
  grain(id);
}
`;
}

for (const n of [101, 500, 501, 1000, 1001]) {
  const ns = `e${n}`;
  const cases = [
    {
      file: "ie.dari",
      source: `data result = query! { from(${ns}::ITEM as x) |> group_by({ code: x.code }) |> project({ code: $.code, n: count() }) |> include_empty() |> order_by(asc($.code)) };`,
    },
  ];
  if (n === 101) {
    cases.push({
      file: "vp.dari",
      source: `data result = query! { from(${ns}::ITEM as x) |> group_by({ code: x.code }) |> project({ code: $.code, n: count() }) |> include_empty() |> order_by(asc($.code)) |> fit_to_view() };`,
    });
  }
  const results = compileGroup(ns, makeEnumOnto(n), cases);
  if (n === 1001) {
    assert.equal(results.get("ie.dari")?.batch?.accepted, false, "1001-value include_empty must be rejected");
    continue;
  }
  const iePlan = getPlan(results.get("ie.dari"));
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE t_item (id TEXT PRIMARY KEY, code TEXT);`);
  db.prepare(`INSERT INTO t_item VALUES ('a', 'V0'), ('b', 'V0'), ('c', NULL);`).run();
  const rows = db.prepare(iePlan.plan.sql).all();
  assert.equal(rows.length, n + 1, `expected ${n + 1} rows (incl. NULL group) for n=${n}, got ${rows.length}`);
  const rowV0 = rows.find((r) => r.code === "V0");
  const rowV1 = rows.find((r) => r.code === "V1");
  const rowNull = rows.find((r) => r.code === null);
  assert.equal(Number(rowV0?.n), 2, `n=${n}: V0 count should be 2`);
  assert.equal(Number(rowV1?.n), 0, `n=${n}: V1 count should be 0`);
  assert.equal(Number(rowNull?.n), 1, `n=${n}: NULL group count should be 1`);
  db.close();

  if (n === 101) {
    const vpRes = getPlan(results.get("vp.dari"));
    assert.equal(vpRes.plan.container, "viewport", "expected viewport container");
    assert.equal(vpRes.plan.min_rows, 0, `viewport min_rows must be 0, got ${vpRes.plan.min_rows}`);
    assert.equal(vpRes.plan.max_rows, 100, `viewport max_rows must be 100, got ${vpRes.plan.max_rows}`);
    assert.ok(0 <= vpRes.plan.min_rows && vpRes.plan.min_rows <= vpRes.plan.max_rows, "must satisfy 0 <= min_rows <= max_rows");
    assert.ok(typeof vpRes.plan.total_sql === "string" && vpRes.plan.total_sql.length > 0, "viewport must preserve total_sql");
  }
}
console.log("[review20] 2. include_empty 101/500/501/1000 SQLite + 1001 reject: PASS");
console.log("[review20] 3. 101-value viewport bounds 0 <= min_rows(0) <= max_rows(100): PASS");

// =========================================================================
// 4. P2: finalizeBoundaryTie distinguishes real NULL from missing column.
// =========================================================================
{
  const nullTie = finalizeBoundaryTie(
    [{ score: null, name: "a" }, { score: null, name: "b" }],
    [{ name: "score" }, { name: "name" }],
    { limit: 1, keys: ["score"], display_keys: ["score"] },
  );
  assert.equal(nullTie.boundaryTie?.tied, true, "two real nulls must tie");
  assert.equal(nullTie.rows.length, 1);

  assert.throws(
    () => finalizeBoundaryTie(
      [{ name: "a" }, { score: null, name: "b" }],
      [{ name: "name" }],
      { limit: 1, keys: ["score"], display_keys: ["score"] },
    ),
    /score/,
    "missing probe column on row A must throw naming 'score'",
  );
  assert.throws(
    () => finalizeBoundaryTie(
      [{ score: 1, name: "a" }, { score: undefined, name: "b" }],
      [{ name: "name" }],
      { limit: 1, keys: ["score"], display_keys: ["score"] },
    ),
    /score/,
    "undefined probe column on row B must throw naming 'score'",
  );
  console.log("[review20] 4. finalizeBoundaryTie real null vs missing column: PASS");
}

// =========================================================================
// 5. P2: dataset-routes unionCoverage isolated per union for same relation name.
// =========================================================================
{
  const graph = {
    points: [],
    datasets: {
      M1: { symbol: "demo::M1" },
      M2: { symbol: "demo::M2" },
      M3: { symbol: "demo::M3" },
      M4: { symbol: "demo::M4" },
      TGT: { symbol: "demo::TGT" },
    },
    abstractDatasetUnions: new Map([
      ["unions/UA", {
        id: "unions/UA",
        all: "demo::UNION_A",
        datasets: ["M1", "M2"],
        relations: [
          {
            symbol: "shared_rel",
            peer: "TGT",
            fromRole: "shared_rel",
            toRole: "src_a",
            cardinality: { from: "Many0", to: "One" },
            members: [
              { dataset: "M1", absent: false },
              { dataset: "M2", absent: true },
            ],
          },
        ],
      }],
      ["unions/UB", {
        id: "unions/UB",
        all: "demo::UNION_B",
        datasets: ["M3", "M4"],
        relations: [
          {
            symbol: "shared_rel",
            peer: "TGT",
            fromRole: "shared_rel",
            toRole: "src_b",
            cardinality: { from: "Many0", to: "One" },
            members: [
              { dataset: "M3", absent: false },
              { dataset: "M4", absent: false },
            ],
          },
        ],
      }],
    ]),
  };
  const inspect = async (pts) => Object.fromEntries(
    pts.map((p) => {
      if (p.symbol) return [p.symbol, { knowledgeId: "datasets/" + p.symbol.split("::")[1] }];
      return [p.id, { symbol: "demo::" + p.id.replace(/^datasets\//, "") }];
    }),
  );
  const resA = await routesByDatasetSymbol(graph, { from: "demo::UNION_A", to: "demo::TGT" }, inspect);
  const resB = await routesByDatasetSymbol(graph, { from: "demo::UNION_B", to: "demo::TGT" }, inspect);

  assert.deepEqual(resA.unionCoverage?.["unions/UA\0shared_rel"]?.absent, ["demo::M2"], "UNION_A must report M2 absent");
  assert.equal(resB.unionCoverage?.["unions/UB\0shared_rel"], undefined, "UNION_B has complete coverage; must not inherit UNION_A absent member");
  assert.deepEqual(resB.pathSummaries?.[0]?.absentMembers, [], "UNION_B pathSummary must not leak UNION_A absent member");
  console.log("[review20] 5. dataset-routes cross-union same-name relation isolation: PASS");
}

// =========================================================================
// 6. Multi-level subset chain (PON_DEV -> PON_OLT -> CORE_OLT) & top_per barrier.
// =========================================================================
{
  const ontoSrc = `
ontology r20ml;

domain PonCls {
  term OLT;
  term ONU;
}

default codec for PonCls : Text {
  OLT = "OLT";
  ONU = "ONU";
}

domain Tier {
  term CORE;
  term EDGE;
}

default codec for Tier : Text {
  CORE = "CORE";
  EDGE = "EDGE";
}

domain RoleTag {
  term PRIMARY;
  term BACKUP;
}

default codec for RoleTag : Text {
  PRIMARY = "PRIMARY";
  BACKUP = "BACKUP";
}

dataset NET_DEV from "t_net" {
  id: Text from "id";
  sortable id;
  grp: Text from "grp";
  policy grp(filter, group, sort);
  score: Integer from "score";
  policy score(filter, group, sort);
  grain(id);
}

dataset PON_DEV from "t_pon" {
  id: Text from "id";
  sortable id;
  grp: Text from "grp";
  policy grp(filter, group, sort);
  score: Integer from "score";
  policy score(filter, group, sort);
  classification: PonCls? from "cls";
  policy classification(filter, group);
  tier: Tier? from "tier";
  policy tier(filter, group);
  tag: RoleTag? from "tag";
  policy tag(filter, group);
  grain(id);
}

subset PON_OLT of PON_DEV where classification == OLT;
subset CORE_OLT of PON_OLT where tier == CORE;
subset CORE_OLT_L3 of CORE_OLT where tag == PRIMARY;
subset PON_ONU of PON_DEV where classification == ONU;

dataset SRC_LINK from "t_src" {
  src_id: Text from "src_id";
  sortable src_id;
  tgt_id: Text from "tgt_id";
  grain(src_id);
}

relation CORE_TARGET: SRC_LINK.tgt_id -> CORE_OLT.id optional roles(core_dev, src_links);

trait Device {
  id: Text;
  grp: Text;
  score: Integer;
  grain(id);
}

impl Device for NET_DEV {
  id = id;
  grp = grp;
  score = score;
}

impl Device for PON_DEV {
  id = id;
  grp = grp;
  score = score;
}

unionset ALL_DEVICES of Device {
  member NET_DEV;
  member PON_DEV;
}
`;
  const results = compileGroup("r20ml", ontoSrc, [
    {
      file: "olt_then_core.dari",
      source: `data result = query! { from(r20ml::ALL_DEVICES as d) |> filter(is_member(r20ml::PON_OLT)) |> filter(is_member(r20ml::CORE_OLT)) |> project({ id: d.id }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "core_then_olt.dari",
      source: `data result = query! { from(r20ml::ALL_DEVICES as d) |> filter(is_member(r20ml::CORE_OLT)) |> filter(is_member(r20ml::PON_OLT)) |> project({ id: d.id }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "not_core.dari",
      source: `data result = query! { from(r20ml::ALL_DEVICES as d) |> filter(!is_member(r20ml::CORE_OLT)) |> project({ id: d.id }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "direct_core.dari",
      source: `data result = query! { from(r20ml::CORE_OLT as d) |> project({ id: d.id }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "direct_l3.dari",
      source: `data result = query! { from(r20ml::CORE_OLT_L3 as d) |> project({ id: d.id }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "left_join_core.dari",
      source: `data result = query! { from(r20ml::SRC_LINK as s) |> connect(allow_none(s->core_dev) as c) |> project({ src_id: s.src_id, cid: c.id }) |> order_by(asc($.src_id)) |> top(10) };`,
    },
    {
      file: "cte_iso.dari",
      source: `
        data base = query! { from(r20ml::ALL_DEVICES as d) };
        data olt_q = query! { from(base as b) |> filter(is_member(r20ml::PON_OLT)) |> project({ id: b.id }) |> order_by(asc($.id)) |> top(10) };
        data onu_q = query! { from(base as b) |> filter(is_member(r20ml::PON_ONU)) |> project({ id: b.id }) |> order_by(asc($.id)) |> top(10) };
        data all_q = query! { from(base as b) |> project({ id: b.id }) |> order_by(asc($.id)) |> top(10) };
        answer tree! {
          Answer [
            Table(data = olt_q),
            Table(data = onu_q),
            Table(data = all_q)
          ]
        };
      `,
    },
    {
      file: "top_per_then_member.dari",
      source: `data result = query! { from(r20ml::ALL_DEVICES as d) |> top_per({ grp: d.grp }, desc(d.score), 1, asc(d.id)) |> filter(is_member(r20ml::CORE_OLT)) |> project({ id: d.id }) |> order_by(asc($.id)) |> top(10) };`,
    },
  ]);

  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE t_net (id TEXT PRIMARY KEY, grp TEXT, score INTEGER);
    CREATE TABLE t_pon (id TEXT PRIMARY KEY, grp TEXT, score INTEGER, cls TEXT, tier TEXT, tag TEXT);
    CREATE TABLE t_src (src_id TEXT PRIMARY KEY, tgt_id TEXT);
    INSERT INTO t_net VALUES ('net-b', 'G', 100);
    INSERT INTO t_pon VALUES ('core-olt', 'G', 80, 'OLT', 'CORE', 'PRIMARY');
    INSERT INTO t_pon VALUES ('core-olt-bk', 'G', 78, 'OLT', 'CORE', 'BACKUP');
    INSERT INTO t_pon VALUES ('edge-olt', 'G', 60, 'OLT', 'EDGE', 'PRIMARY');
    INSERT INTO t_pon VALUES ('core-onu', 'G', 70, 'ONU', 'CORE', 'PRIMARY');
    INSERT INTO t_pon VALUES ('null-cls-core', 'G', 50, NULL, 'CORE', 'PRIMARY');
    INSERT INTO t_src VALUES ('s1', 'core-olt'), ('s2', 'core-onu'), ('s3', 'edge-olt');
  `);

  const ids12 = db.prepare(getPlan(results.get("olt_then_core.dari")).plan.sql).all().map((r) => r.id);
  const ids21 = db.prepare(getPlan(results.get("core_then_olt.dari")).plan.sql).all().map((r) => r.id);
  const idsNeg = db.prepare(getPlan(results.get("not_core.dari")).plan.sql).all().map((r) => r.id);
  const idsDirect = db.prepare(getPlan(results.get("direct_core.dari")).plan.sql).all().map((r) => r.id);
  const idsL3 = db.prepare(getPlan(results.get("direct_l3.dari")).plan.sql).all().map((r) => r.id);
  assert.deepEqual(ids12, ["core-olt", "core-olt-bk"], `OLT |> CORE_OLT wrong: ${JSON.stringify(ids12)}`);
  assert.deepEqual(ids21, ["core-olt", "core-olt-bk"], `CORE_OLT |> OLT wrong: ${JSON.stringify(ids21)}`);
  assert.deepEqual(idsDirect, ["core-olt", "core-olt-bk"], `direct scan CORE_OLT leaked non-OLT rows: ${JSON.stringify(idsDirect)}`);
  assert.deepEqual(idsL3, ["core-olt"], `3rd-level subset CORE_OLT_L3 failed: ${JSON.stringify(idsL3)}`);
  assert.deepEqual(idsNeg, ["core-onu", "edge-olt", "net-b", "null-cls-core"], `!CORE_OLT wrong: ${JSON.stringify(idsNeg)}`);

  const ljRows = db.prepare(getPlan(results.get("left_join_core.dari")).plan.sql).all().map((r) => [r.src_id, r.cid]);
  assert.deepEqual(
    ljRows,
    [["s1", "core-olt"], ["s2", null], ["s3", null]],
    `LEFT JOIN CORE_OLT must keep s2/s3 with NULL right cols: ${JSON.stringify(ljRows)}`,
  );

  const cteRes = results.get("cte_iso.dari");
  assert.equal(cteRes?.batch?.accepted, true, `cte_iso.dari MUST be accepted: ${JSON.stringify(cteRes?.issues ?? cteRes?.diagnostics ?? cteRes)}`);
  const oltIds = db.prepare(getPlan(cteRes, "olt_q").plan.sql).all().map((r) => r.id);
  const onuIds = db.prepare(getPlan(cteRes, "onu_q").plan.sql).all().map((r) => r.id);
  const allIds = db.prepare(getPlan(cteRes, "all_q").plan.sql).all().map((r) => r.id);
  assert.deepEqual(allIds, ["core-olt", "core-olt-bk", "core-onu", "edge-olt", "net-b", "null-cls-core"], `cte all_q wrong: ${JSON.stringify(allIds)}`);
  assert.deepEqual(oltIds, ["core-olt", "core-olt-bk", "edge-olt"], `cte olt_q wrong: ${JSON.stringify(oltIds)}`);
  assert.deepEqual(onuIds, ["core-onu"], `cte onu_q wrong: ${JSON.stringify(onuIds)}`);

  const tpRes = results.get("top_per_then_member.dari");
  assert.equal(tpRes?.batch?.accepted, false, "top_per |> is_member MUST be rejected");
  assert.match(JSON.stringify(tpRes?.issues ?? tpRes?.diagnostics ?? tpRes), /barrier/i);

  db.close();
  console.log("[review20] 6. multi-level CORE_OLT direct scan/L3/LEFT JOIN/CTE iso + top_per barrier: PASS");
}

// =========================================================================
// 7. Review-22: 9-level subset inheritance end-to-end (past old depth 8).
//    Verifies field inheritance, key inheritance (auto tie-breaker),
//    trait/role inheritance, all 9 ancestor predicates, and unionset is_member.
// =========================================================================
{
  const ontoSrc = `
domain Flag {
  term Y;
  term N;
}

default codec for Flag : Text {
  Y = "Y";
  N = "N";
}

dataset OWNER from "t_owner" {
  id: Text from "id";
  sortable id;
  name: Text from "name";
  policy name(filter, group, sort);
  grain(id);
}

dataset L0_BASE from "t_deep" {
  id: Text from "id";
  sortable id;
  owner_id: Text from "owner_id" nullable;
  policy owner_id(filter, group, sort);
  score: Integer from "score";
  policy score(filter, group, sort);
  f1: Flag from "f1";
  f2: Flag from "f2";
  f3: Flag from "f3";
  f4: Flag from "f4";
  f5: Flag from "f5";
  f6: Flag from "f6";
  f7: Flag from "f7";
  f8: Flag from "f8";
  f9: Flag from "f9";
  grain(id);
}

trait Identifiable {
  id: Text;
  grain(id);
}

impl Identifiable for L0_BASE {
  id = id;
}

relation L0_OWNER: L0_BASE.owner_id -> OWNER.id optional roles(owner, items);

subset L1 of L0_BASE where f1 == Y;
subset L2 of L1 where f2 == Y;
subset L3 of L2 where f3 == Y;
subset L4 of L3 where f4 == Y;
subset L5 of L4 where f5 == Y;
subset L6 of L5 where f6 == Y;
subset L7 of L6 where f7 == Y;
subset L8 of L7 where f8 == Y;
subset L9 of L8 where f9 == Y;

unionset ALL_ITEMS of Identifiable {
  member L0_BASE;
}
`;

  const results = compileGroup("r22deep", ontoSrc, [
    {
      file: "direct_l9.dari",
      source: `data result = query! { from(r22deep::L9 as x) |> project({ id: x.id, score: x.score }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "key_inherit_l9.dari",
      source: `data result = query! { from(r22deep::L9 as x) |> order_by(desc(x.score)) |> top(1) };`,
    },
    {
      file: "role_inherit_l9.dari",
      source: `data result = query! { from(r22deep::L9 as x) |> connect(allow_none(x->owner) as o) |> project({ id: x.id, oname: o.name }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "union_member_l9.dari",
      source: `data result = query! { from(r22deep::ALL_ITEMS as x) |> filter(is_member(r22deep::L9)) |> project({ id: x.id }) |> order_by(asc($.id)) |> top(10) };`,
    },
  ]);

  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE t_owner (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE t_deep (
      id TEXT PRIMARY KEY, owner_id TEXT, score INTEGER,
      f1 TEXT, f2 TEXT, f3 TEXT, f4 TEXT, f5 TEXT, f6 TEXT, f7 TEXT, f8 TEXT, f9 TEXT
    );
    INSERT INTO t_owner VALUES ('o1', 'OwnerA');
    INSERT INTO t_deep VALUES ('ok-1', 'o1', 100, 'Y','Y','Y','Y','Y','Y','Y','Y','Y');
  `);
  for (let k = 1; k <= 9; k++) {
    const vals = Array.from({ length: 9 }, (_, i) => (i + 1 === k ? "'N'" : "'Y'")).join(",");
    db.exec(`INSERT INTO t_deep VALUES ('bad-${k}', 'o1', 90, ${vals});`);
  }

  const directIds = db.prepare(getPlan(results.get("direct_l9.dari")).plan.sql).all().map((r) => r.id);
  assert.deepEqual(directIds, ["ok-1"], `9-level L9 direct scan must enforce all 9 ancestor predicates: ${JSON.stringify(directIds)}`);

  const keyIds = db.prepare(getPlan(results.get("key_inherit_l9.dari")).plan.sql).all().map((r) => r.id);
  assert.deepEqual(keyIds, ["ok-1"], `9-level L9 key-inheritance top(1) wrong: ${JSON.stringify(keyIds)}`);

  const roleRows = db.prepare(getPlan(results.get("role_inherit_l9.dari")).plan.sql).all().map((r) => [r.id, r.oname]);
  assert.deepEqual(roleRows, [["ok-1", "OwnerA"]], `9-level L9 inherited role join wrong: ${JSON.stringify(roleRows)}`);

  const unionIds = db.prepare(getPlan(results.get("union_member_l9.dari")).plan.sql).all().map((r) => r.id);
  assert.deepEqual(unionIds, ["ok-1"], `9-level ALL_ITEMS is_member(L9) wrong: ${JSON.stringify(unionIds)}`);

  db.close();
  console.log("[review22] 7. 9-level L9 direct scan/key inherit/role inherit/unionset is_member: PASS");
}

// =========================================================================
// 8. Optional trait narrowing (?Trait): row preservation, nullability,
//    partial-subset non-leakage (PON_SPLITTER -> NULL), guarded impl,
//    and rejection of '?' outside narrow(...).
// =========================================================================
{
  const depotSrc = fs.readFileSync(path.join(LAB_ROOT, "test-cases", "05-trait", "depot.onto"), "utf8");
  const depotRes = compileGroup("depot", depotSrc, [
    {
      file: "opt_count.dari",
      source: `data result = query! { from(depot::PLACES as p) |> narrow(depot::Place + ?depot::Regional) |> count() };`,
    },
    {
      file: "opt_proj.dari",
      source: `data result = query! { from(depot::PLACES as p) |> narrow(depot::Place + ?depot::Regional) |> project({ id: p.place_id, region: p.region }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "opt_standalone.dari",
      source: `data result = query! { from(depot::PLACES as p) |> narrow(?depot::Regional) |> project({ id: p.place_id, region: p.region }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "opt_reject_outside.dari",
      source: `data result = query! { from(depot::PLACES as p) |> project({ id: p.place_id, bad: ?p.region }) };`,
    },
  ]);

  const depotDb = new DatabaseSync(":memory:");
  depotDb.exec(`
    CREATE TABLE wh_base (wh_key TEXT PRIMARY KEY, region_txt TEXT, storage_cd TEXT, parent_key TEXT, internal_tag TEXT);
    CREATE TABLE rack_base (rack_key TEXT PRIMARY KEY, owner_key TEXT, rack_cd INTEGER);
    INSERT INTO wh_base VALUES ('w1', 'north', 'C', NULL, 's1'), ('w2', 'south', 'A', NULL, 's2');
    INSERT INTO rack_base VALUES ('r1', 'w1', 9), ('r2', 'w2', 3);
  `);

  const cntRow = depotDb.prepare(getPlan(depotRes.get("opt_count.dari")).plan.sql).get();
  assert.equal(Number(Object.values(cntRow)[0]), 4, "depot narrow(Place + ?Regional) must keep all 4 rows");

  const expectedPlaces = [
    ["r1", null],
    ["r2", null],
    ["w1", "north"],
    ["w2", "south"],
  ];
  const projRows = depotDb.prepare(getPlan(depotRes.get("opt_proj.dari")).plan.sql).all().map((r) => [r.id, r.region]);
  assert.deepEqual(projRows, expectedPlaces, "depot narrow(Place + ?Regional) project mismatch");

  const standaloneRows = depotDb.prepare(getPlan(depotRes.get("opt_standalone.dari")).plan.sql).all().map((r) => [r.id, r.region]);
  assert.deepEqual(standaloneRows, expectedPlaces, "depot standalone narrow(?Regional) mismatch");

  const optReject = depotRes.get("opt_reject_outside.dari");
  assert.notEqual(optReject?.batch?.accepted, true, "'?' outside narrow(...) must be rejected");
  const optRejectStr = JSON.stringify(optReject ?? {});
  assert.ok(optRejectStr.includes("?") || optRejectStr.includes("syntax"), `unexpected opt_reject_outside error: ${optRejectStr}`);
  depotDb.close();

  const optOnto = `
ontology r20opt;

domain PonCls {
  term OLT;
  term ONU;
  term SPL;
}

default codec for PonCls : Text {
  OLT = "OLT";
  ONU = "ONU";
  SPL = "SPL";
}

domain FlagTag {
  term Y;
  term N;
}

default codec for FlagTag : Text {
  Y = "Y";
  N = "N";
}

dataset NET_DEV from "t_onet" {
  id: Text from "id";
  sortable id;
  flag: FlagTag from "flag";
  policy flag(filter, group);
  grain(id);
}

dataset PON_DEV from "t_opon" {
  id: Text from "id";
  sortable id;
  cls: PonCls from "cls";
  policy cls(filter, group);
  grain(id);
}

subset PON_OLT of PON_DEV where cls == OLT;
subset PON_ONU of PON_DEV where cls == ONU;
subset FLAGGED_NET of NET_DEV where flag == Y;

trait BaseDev {
  id: Text;
  grain(id);
}

trait IsManaged {
  alarm_ref: Text;
}

trait Flagged {
  tag: Text;
}

impl BaseDev for NET_DEV { id = id; }
impl BaseDev for PON_DEV { id = id; }
impl IsManaged for NET_DEV { alarm_ref = id; }
impl IsManaged for PON_OLT { alarm_ref = id; }
impl IsManaged for PON_ONU { alarm_ref = id; }
impl Flagged for FLAGGED_NET { tag = id; }

unionset ALL_DEV of BaseDev {
  member NET_DEV;
  member PON_DEV;
}
`;
  const optRes = compileGroup("r20opt", optOnto, [
    {
      file: "partial_subset.dari",
      source: `data result = query! { from(r20opt::ALL_DEV as d) |> narrow(?r20opt::IsManaged) |> project({ id: d.id, ref: d.alarm_ref }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "guarded_concrete.dari",
      source: `data result = query! { from(r20opt::NET_DEV as n) |> narrow(?r20opt::Flagged) |> project({ id: n.id, tag: n.tag }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "absent_concrete.dari",
      source: `data result = query! { from(r20opt::PON_DEV as p) |> narrow(?r20opt::Flagged) |> project({ id: p.id, tag: p.tag }) |> order_by(asc($.id)) |> top(10) };`,
    },
  ]);

  const optDb = new DatabaseSync(":memory:");
  optDb.exec(`
    CREATE TABLE t_onet (id TEXT PRIMARY KEY, flag TEXT);
    CREATE TABLE t_opon (id TEXT PRIMARY KEY, cls TEXT);
    INSERT INTO t_onet VALUES ('n1', 'Y'), ('n2', 'N');
    INSERT INTO t_opon VALUES ('o1', 'OLT'), ('u1', 'ONU'), ('s1', 'SPL');
  `);

  const psRows = optDb.prepare(getPlan(optRes.get("partial_subset.dari")).plan.sql).all().map((r) => [r.id, r.ref]);
  assert.deepEqual(psRows, [
    ["n1", "n1"],
    ["n2", "n2"],
    ["o1", "o1"],
    ["s1", null],
    ["u1", "u1"],
  ], `partial-subset narrow(?IsManaged) leaked or dropped PON_SPLITTER: ${JSON.stringify(psRows)}`);

  const gcRows = optDb.prepare(getPlan(optRes.get("guarded_concrete.dari")).plan.sql).all().map((r) => [r.id, r.tag]);
  assert.deepEqual(gcRows, [
    ["n1", "n1"],
    ["n2", null],
  ], `guarded narrow(?Flagged) on concrete ds mismatch: ${JSON.stringify(gcRows)}`);

  const acRows = optDb.prepare(getPlan(optRes.get("absent_concrete.dari")).plan.sql).all().map((r) => [r.id, r.tag]);
  assert.deepEqual(acRows, [
    ["o1", null],
    ["s1", null],
    ["u1", null],
  ], `absent narrow(?Flagged) on concrete ds mismatch: ${JSON.stringify(acRows)}`);

  optDb.close();
  console.log("[?Trait] 8. depot + partial-subset PON_SPLITTER + guarded + absent concrete SQLite E2E: PASS");
}

// =========================================================================
// 9. Review-30 Batch 1: 2-level subset arm collapse preserves ancestor
//    predicates, and optional traits survive single-arm collapse in BOTH
//    orders (narrow(?T1 + T2) == narrow(T2 + ?T1), and absent surviving arm).
// =========================================================================
{
  const r30Onto = `
ontology r30b1;

domain PonCls { term OLT; term ONU; }
default codec for PonCls : Text { OLT = "OLT"; ONU = "ONU"; }
domain Tier { term CORE; term EDGE; }
default codec for Tier : Text { CORE = "CORE"; EDGE = "EDGE"; }
domain FlagTag { term Y; term N; }
default codec for FlagTag : Text { Y = "Y"; N = "N"; }

dataset NET_DEV from "t_rnet" {
  id: Text from "id";
  sortable id;
  flag: FlagTag from "flag";
  policy flag(filter, group);
  grain(id);
}

dataset PON_DEV from "t_rpon" {
  id: Text from "id";
  sortable id;
  cls: PonCls from "cls";
  policy cls(filter, group);
  tier: Tier from "tier";
  policy tier(filter, group);
  grain(id);
}

subset PON_OLT of PON_DEV where cls == OLT;
subset CORE_OLT of PON_OLT where tier == CORE;
subset FLAGGED_NET of NET_DEV where flag == Y;

trait BaseDev { id: Text; grain(id); }
trait IsManaged { alarm_ref: Text; }
trait NetOnly { net_tag: Text; }
trait CoreOnly { core_tag: Text; }
trait Flagged { ftag: Text; }

impl BaseDev for NET_DEV { id = id; }
impl BaseDev for PON_DEV { id = id; }
impl BaseDev for CORE_OLT { id = id; }
impl IsManaged for NET_DEV { alarm_ref = id; }
impl IsManaged for PON_OLT { alarm_ref = id; }
impl NetOnly for NET_DEV { net_tag = id; }
impl CoreOnly for CORE_OLT { core_tag = id; }
impl Flagged for FLAGGED_NET { ftag = id; }

unionset ALL_DEV of BaseDev {
  member NET_DEV;
  member PON_DEV;
}

unionset ALL_SUB of BaseDev {
  member NET_DEV;
  member CORE_OLT;
}
`;
  const r30Res = compileGroup("r30b1", r30Onto, [
    {
      file: "sub_collapse_rows.dari",
      source: `data result = query! { from(r30b1::ALL_SUB as d) |> narrow(r30b1::CoreOnly) |> project({ id: d.id }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "sub_collapse_cnt.dari",
      source: `data result = query! { from(r30b1::ALL_SUB as d) |> narrow(r30b1::CoreOnly) |> count() };`,
    },
    {
      file: "opt_then_req.dari",
      source: `data result = query! { from(r30b1::ALL_DEV as d) |> narrow(?r30b1::IsManaged + r30b1::NetOnly) |> project({ id: d.id, ref: d.alarm_ref }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "req_then_opt.dari",
      source: `data result = query! { from(r30b1::ALL_DEV as d) |> narrow(r30b1::NetOnly + ?r30b1::IsManaged) |> project({ id: d.id, ref: d.alarm_ref }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "opt_absent_collapse.dari",
      source: `data result = query! { from(r30b1::ALL_SUB as d) |> narrow(?r30b1::Flagged + r30b1::CoreOnly) |> project({ id: d.id, ftag: d.ftag }) |> order_by(asc($.id)) |> top(10) };`,
    },
  ]);

  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE t_rnet (id TEXT PRIMARY KEY, flag TEXT);
    CREATE TABLE t_rpon (id TEXT PRIMARY KEY, cls TEXT, tier TEXT);
    INSERT INTO t_rnet VALUES ('n1', 'Y'), ('n2', 'N');
    INSERT INTO t_rpon VALUES ('p_core', 'OLT', 'CORE'), ('p_edge', 'OLT', 'EDGE'), ('p_onu_core', 'ONU', 'CORE');
  `);

  const subIds = db.prepare(getPlan(r30Res.get("sub_collapse_rows.dari")).plan.sql).all().map((r) => r.id);
  assert.deepEqual(subIds, ["p_core"], `2-level subset arm collapse leaked rows: ${JSON.stringify(subIds)}`);
  const subCnt = Number(Object.values(db.prepare(getPlan(r30Res.get("sub_collapse_cnt.dari")).plan.sql).get())[0]);
  assert.equal(subCnt, 1, `2-level subset arm collapse count mismatch: ${subCnt}`);

  const optReqRows = db.prepare(getPlan(r30Res.get("opt_then_req.dari")).plan.sql).all().map((r) => [r.id, r.ref]);
  const reqOptRows = db.prepare(getPlan(r30Res.get("req_then_opt.dari")).plan.sql).all().map((r) => [r.id, r.ref]);
  assert.deepEqual(optReqRows, [["n1", "n1"], ["n2", "n2"]], `opt_then_req mismatch: ${JSON.stringify(optReqRows)}`);
  assert.deepEqual(reqOptRows, optReqRows, "narrow(?T1 + T2) must match narrow(T2 + ?T1)");

  const absRows = db.prepare(getPlan(r30Res.get("opt_absent_collapse.dari")).plan.sql).all().map((r) => [r.id, r.ftag]);
  assert.deepEqual(absRows, [["p_core", null]], `absent optional after collapse mismatch: ${JSON.stringify(absRows)}`);

  db.close();
  console.log("[review30-b1] 9. 2-level subset arm collapse + opt-first/req-first + absent collapse SQLite E2E: PASS");
}

// =========================================================================
// 10. Review-30 Batch 2: typed Trait mappings (const/using/explicit none),
//     subset `none` blocking parent fallback, sibling subset S1(a)/S2(b)
//     non-contamination, narrow module prefix validation, and error span.
// =========================================================================
{
  const b2Onto = `
ontology r30b2;

domain RawState { term OK_RAW; term BAD_RAW; term UNK_RAW; }
default codec for RawState : Text { OK_RAW = "1"; BAD_RAW = "0"; otherwise UNK_RAW; }

domain NormState { term GOOD; term BAD; term UNK_NORM; }
default codec for NormState : Text { GOOD = "G"; BAD = "B"; otherwise UNK_NORM; }

enum_map RawToNorm from RawState -> NormState {
  OK_RAW = GOOD;
  BAD_RAW = BAD;
}

domain KindTag { term KIND_A; term KIND_B; term KIND_C; }
default codec for KindTag : Text { KIND_A = "KA"; KIND_B = "KB"; KIND_C = "KC"; }

dataset DS_A from "t_b2a" {
  id: Text from "id";
  sortable id;
  st: NormState from "st";
  policy st(filter, group);
  cls: KindTag from "cls";
  policy cls(filter, group);
  col_a: Text from "col_a";
  col_b: Text from "col_b";
  grain(id);
}

dataset DS_B from "t_b2b" {
  id: Text from "id";
  sortable id;
  raw_st: RawState from "raw_st";
  policy raw_st(filter, group);
  grain(id);
}

dataset DS_C from "t_b2c" {
  id: Text from "id";
  sortable id;
  grain(id);
}

dataset DS_D from "t_b2d" {
  id: Text from "id";
  sortable id;
  grain(id);
}

subset SUB_A_NONE of DS_A where cls == KIND_C;
subset S1_A of DS_A where cls == KIND_A;
subset S2_A of DS_A where cls == KIND_B;

trait Base { id: Text; grain(id); }
trait TypedT {
  dim: KindTag;
  state: NormState?;
}
trait SibLbl { label: Text; }
trait S2OrB { tag: Text; }

impl Base for DS_A { id = id; }
impl Base for DS_B { id = id; }
impl Base for DS_C { id = id; }
impl Base for DS_D { id = id; }
impl TypedT for DS_A { dim = KIND_A; state = st; }
impl TypedT for DS_B { dim = KIND_B; state = raw_st using RawToNorm; }
impl TypedT for DS_C { dim = KIND_C; state = none; }
impl TypedT for SUB_A_NONE { dim = KIND_C; state = none; }
impl SibLbl for S1_A { label = col_a; }
impl SibLbl for S2_A { label = col_b; }
impl S2OrB for S2_A { tag = col_b; }
impl S2OrB for DS_B { tag = id; }

unionset ALL_B2 of Base {
  member DS_A;
  member DS_B;
  member DS_C;
  member DS_D;
}
`;
  const b2Res = compileGroup("r30b2", b2Onto, [
    {
      file: "union_opt_typed.dari",
      source: `data result = query! { from(r30b2::ALL_B2 as x) |> narrow(?r30b2::TypedT) |> project({ id: x.id, dim: x.dim, state: x.state }) |> order_by(asc($.id)) |> top(20) };`,
    },
    {
      file: "concrete_b_typed.dari",
      source: `data result = query! { from(r30b2::DS_B as b) |> narrow(r30b2::TypedT) |> project({ id: b.id, dim: b.dim, state: b.state }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "sub_none_override.dari",
      source: `data result = query! { from(r30b2::SUB_A_NONE as s) |> narrow(r30b2::TypedT) |> project({ id: s.id, dim: s.dim, state: s.state }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "sib_s2.dari",
      source: `data result = query! { from(r30b2::ALL_B2 as x) |> narrow(?r30b2::SibLbl + r30b2::S2OrB) |> project({ id: x.id, label: x.label }) |> order_by(asc($.id)) |> top(10) };`,
    },
    {
      file: "wrong_mod.dari",
      source: `data result = query! { from(r30b2::ALL_B2 as x) |> narrow(wrong_mod::TypedT) |> count() };`,
    },
    {
      file: "bad_span.dari",
      source: `data result = query! { from(r30b2::ALL_B2 as x) |> narrow(r30b2::Base + ?r30b2::Missing + r30b2::TypedT) |> count() };`,
    },
  ]);

  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE t_b2a (id TEXT PRIMARY KEY, st TEXT, cls TEXT, col_a TEXT, col_b TEXT);
    CREATE TABLE t_b2b (id TEXT PRIMARY KEY, raw_st TEXT);
    CREATE TABLE t_b2c (id TEXT PRIMARY KEY);
    CREATE TABLE t_b2d (id TEXT PRIMARY KEY);
    INSERT INTO t_b2a VALUES ('a1', 'G', 'KA', 'alpha1', 'beta1'), ('a2', 'B', 'KB', 'alpha2', 'beta2'), ('ac', 'G', 'KC', 'alpha_c', 'beta_c');
    INSERT INTO t_b2b VALUES ('b1', '1'), ('b2', '0');
    INSERT INTO t_b2c VALUES ('c1');
    INSERT INTO t_b2d VALUES ('d1');
  `);

  const uRows = db.prepare(getPlan(b2Res.get("union_opt_typed.dari")).plan.sql).all().map((r) => [r.id, r.dim, r.state]);
  assert.deepEqual(uRows, [
    ["a1", "KA", "G"],
    ["a2", "KA", "B"],
    ["ac", "KA", "G"],
    ["b1", "KB", "G"],
    ["b2", "KB", "B"],
    ["c1", "KC", null],
    ["d1", null, null],
  ], `union_opt_typed mismatch: ${JSON.stringify(uRows)}`);

  const bPlan = getPlan(b2Res.get("concrete_b_typed.dari")).plan;
  const bStateCol = bPlan.columns.find((c) => c.name === "state");
  const decodeWire = (col, v) => {
    const wd = col?.wire_decode;
    if (!wd) return v;
    if (v === null) return null;
    const hit = wd.entries.find(([w]) => w === String(v));
    return hit ? hit[1] : wd.fallback;
  };
  const bRows = db.prepare(bPlan.sql).all().map((r) => [r.id, r.dim, decodeWire(bStateCol, r.state)]);
  assert.deepEqual(bRows, [
    ["b1", "KB", "G"],
    ["b2", "KB", "B"],
  ], `concrete DS_B const+using mismatch (raw sql=${bPlan.sql}, wd=${JSON.stringify(bStateCol?.wire_decode)}): ${JSON.stringify(bRows)}`);
  assert.equal(bStateCol?.nullable, true, "partial enum_map using ELSE NULL must be nullable");
  if (bStateCol?.wire_decode) {
    const { wrapCodecWithWireDecode } = await import(path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "codec-descriptors.ts"));
    const idCodec = { decode: (v) => v, encode: (v) => v };
    const wrappedState = wrapCodecWithWireDecode(idCodec, bStateCol.wire_decode, bStateCol.nullable);
    assert.equal(wrappedState.decode("UNMAPPED_RAW"), null, "unmapped wire value through partial enum_map must decode to null, not throw");
  }

  const snRows = db.prepare(getPlan(b2Res.get("sub_none_override.dari")).plan.sql).all().map((r) => [r.id, r.dim, r.state]);
  assert.deepEqual(snRows, [["ac", "KC", null]], `SUB_A_NONE explicit none must block parent DS_A.st: ${JSON.stringify(snRows)}`);

  const sibRows = db.prepare(getPlan(b2Res.get("sib_s2.dari")).plan.sql).all().map((r) => [r.id, r.label]);
  assert.deepEqual(sibRows, [
    ["a2", "beta2"],
    ["b1", null],
    ["b2", null],
  ], `sibling subset S2_A leaked S1_A col_a: ${JSON.stringify(sibRows)}`);

  const wm = b2Res.get("wrong_mod.dari");
  assert.notEqual(wm?.batch?.accepted, true, "wrong module prefix must be rejected");
  assert.ok(JSON.stringify(wm).includes("wrong_mod"), `wrong_mod diagnostic missing module name: ${JSON.stringify(wm)}`);

  const bsSrc = `data result = query! { from(r30b2::ALL_B2 as x) |> narrow(r30b2::Base + ?r30b2::Missing + r30b2::TypedT) |> count() };`;
  const bs = b2Res.get("bad_span.dari");
  assert.notEqual(bs?.batch?.accepted, true, "bad_span must be rejected");
  const bsDiag = bs?.issues?.[0] ?? bs?.batch?.queries?.[0]?.diagnostics?.[0];
  assert.ok(bsDiag && typeof bsDiag.start_byte === "number" && typeof bsDiag.end_byte === "number", `missing span on bad_span: ${JSON.stringify(bs)}`);
  const bsSlice = bsSrc.slice(bsDiag.start_byte, bsDiag.end_byte);
  assert.equal(bsSlice, "?r30b2::Missing", `bad_span must highlight only '?r30b2::Missing', got ${JSON.stringify(bsSlice)}`);

  db.close();
  console.log("[review30-b2] 10. const/using/none/SUB_A_NONE/sibling S1-S2/wrong_mod/span SQLite E2E: PASS");
}

// =========================================================================
// 11. Strict navigation-base validation: reject x.col->role and $.col->role
//     in both connect(...) and exists(...), highlighting exact base span.
// =========================================================================
{
  const navOnto = `
ontology navbase;
dataset A from "t_na" { id: Text from "id"; sortable id; peer_id: Text? from "peer_id"; grain(id); }
dataset P from "t_np" { id: Text from "id"; sortable id; grain(id); }
relation A_PEER: A.peer_id -> P.id optional roles(peer, back);
`;
  const cases = [
    { file: "conn_field.dari", source: `data result = query! { from(navbase::A as x) |> connect(x.id->peer as p) |> count() };`, wantSpan: "x.id" },
    { file: "conn_proj.dari", source: `data result = query! { from(navbase::A as x) |> project({ id: x.id }) |> connect($.id->peer as p) |> count() };`, wantSpan: "$.id" },
    { file: "exists_field.dari", source: `data result = query! { from(navbase::A as x) |> filter(exists(x.id->peer)) |> count() };`, wantSpan: "x.id" },
    { file: "exists_proj.dari", source: `data result = query! { from(navbase::A as x) |> project({ id: x.id }) |> filter(exists($.id->peer)) |> count() };`, wantSpan: "$.id" },
    { file: "conn_alias_ok.dari", source: `data result = query! { from(navbase::A as x) |> connect(x->peer as p) |> count() };`, wantOk: true },
    { file: "conn_cur_ok.dari", source: `data result = query! { from(navbase::A as x) |> group_by({ peer_id: x.peer_id }) |> project({ peer_id: x.peer_id }) |> connect(allow_none($->peer) as p) |> count() };`, wantOk: true },
  ];
  const nRes = compileGroup("navbase", navOnto, cases.map(({ file, source }) => ({ file, source })));
  for (const c of cases) {
    const r = nRes.get(c.file);
    if (c.wantOk) {
      assert.equal(r?.batch?.accepted, true, `${c.file} should be accepted: ${JSON.stringify(r)}`);
    } else {
      assert.notEqual(r?.batch?.accepted, true, `${c.file} must be rejected`);
      const d = r?.issues?.[0] ?? r?.batch?.queries?.[0]?.diagnostics?.[0];
      assert.equal(d?.code, "navigation-base", `${c.file} wrong code: ${JSON.stringify(d)}`);
      assert.equal(c.source.slice(d.start_byte, d.end_byte), c.wantSpan, `${c.file} wrong span: ${JSON.stringify(d)}`);
    }
  }
  console.log("[navigation-base] 11. reject x.col->role / $.col->role with exact span (connect & exists): PASS");
}

console.log("[review20] ALL 11 REVIEW-20/22/?TRAIT/REVIEW-30/NAV-BASE SOUNDNESS CHECKS PASSED");
