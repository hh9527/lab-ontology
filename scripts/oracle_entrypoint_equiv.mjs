// Independent hand-computed "same semantics, different entrypoints" oracle
// + 5 targeted fault injections (Review-30 Batch 3).
//
// ALL expected answers are computed solely from pure hand-written JS row arrays,
// 3VL predicates, and JS mapping tables. Production member resolution, candidate
// normalization, and SQL constructors are NEVER called to derive expectations.
//
// Usage:
//   node vendors/lab-ontology/scripts/oracle_entrypoint_equiv.mjs
//   node vendors/lab-ontology/scripts/oracle_entrypoint_equiv.mjs --self-test

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const LAB_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const UMBRELLA = path.resolve(LAB_ROOT, "../..");
const HOST_WASM_PATH = process.env.TELORA_HOST_WASM || path.join(UMBRELLA, "dist", "telora", "telora-host.wasm");
const RUNNER_WASM = process.env.CAP_RUNNER_WASM || path.join(LAB_ROOT, "dist", "capability_runner.wasm");

const { wrapCodecWithWireDecode } = await import(
  path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "codec-descriptors.ts")
);

// =========================================================================
// Pure verifier helpers (exported/reused by --self-test fault injections)
// =========================================================================

function formatErr(ctx, msg) {
  return `[${ctx.model}/${ctx.entrypoint}] ${msg}`;
}

function rowDiffMsg(expected, actual) {
  const expS = expected.map((r) => JSON.stringify(r));
  const actS = actual.map((r) => JSON.stringify(r));
  const missing = expS.filter((x) => !actS.includes(x));
  const extra = actS.filter((x) => !expS.includes(x));
  const parts = [];
  if (missing.length) parts.push(`missing=${missing.join(",")}`);
  if (extra.length) parts.push(`extra=${extra.join(",")}`);
  if (!parts.length) parts.push(`order/multiset mismatch exp=${JSON.stringify(expected)} got=${JSON.stringify(actual)}`);
  return parts.join(" ");
}

function sortCanonical(rows) {
  return [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

export function verifyGuardRows(ctx, expectedRows, actualRows, ordered = true) {
  const exp = ordered ? expectedRows : sortCanonical(expectedRows);
  const act = ordered ? actualRows : sortCanonical(actualRows);
  if (JSON.stringify(exp) !== JSON.stringify(act)) {
    return [formatErr(ctx, `guard row mismatch: ${rowDiffMsg(exp, act)}`)];
  }
  return [];
}

export function verifyKeyParity(ctx, directKeys, collapsedKeys, forbiddenRefKeys = []) {
  const errs = [];
  const d = [...(directKeys ?? [])].sort();
  const c = [...(collapsedKeys ?? [])].sort();
  if (JSON.stringify(d) !== JSON.stringify(c)) {
    errs.push(formatErr(ctx, `key_columns parity mismatch: direct=${JSON.stringify(d)} collapsed=${JSON.stringify(c)}`));
  }
  for (const fk of forbiddenRefKeys) {
    if (c.includes(fk)) {
      errs.push(formatErr(ctx, `ref-only key upgraded into key_columns: forbidden='${fk}' in ${JSON.stringify(c)}`));
    }
    if (d.includes(fk)) {
      errs.push(formatErr(ctx, `ref-only key leaked into direct scan key_columns: forbidden='${fk}' in ${JSON.stringify(d)}`));
    }
  }
  return errs;
}

export function verifyOptReqParity(ctx, optFirst, reqFirst, expectedRows, expectedCols = null) {
  const errs = [];
  if (!optFirst.accepted) {
    errs.push(formatErr(ctx, `opt-first rejected or dropped optional col: ${optFirst.error ?? "unknown"}`));
  }
  if (!reqFirst.accepted) {
    errs.push(formatErr(ctx, `req-first rejected or dropped optional col: ${reqFirst.error ?? "unknown"}`));
  }
  if (optFirst.accepted && reqFirst.accepted) {
    if (JSON.stringify(optFirst.rows) !== JSON.stringify(expectedRows)) {
      errs.push(formatErr(ctx, `opt-first vs hand-computed mismatch: ${rowDiffMsg(expectedRows, optFirst.rows)}`));
    }
    if (JSON.stringify(reqFirst.rows) !== JSON.stringify(expectedRows)) {
      errs.push(formatErr(ctx, `req-first vs hand-computed mismatch: ${rowDiffMsg(expectedRows, reqFirst.rows)}`));
    }
    if (expectedCols) {
      const norm = (cols) => cols.map((c) => ({ name: c.name, type: c.type, logical: c.logical, nullable: c.nullable }));
      const oC = norm(optFirst.columns);
      const rC = norm(reqFirst.columns);
      if (JSON.stringify(oC) !== JSON.stringify(rC)) {
        errs.push(formatErr(ctx, `column metadata mismatch opt-first=${JSON.stringify(oC)} req-first=${JSON.stringify(rC)}`));
      }
    }
  }
  return errs;
}

export function verifyDeclOrderParity(ctx, fwd, rev, expectedAccept, expectedRows = null, expectedRejectCode = null) {
  const errs = [];
  if (fwd.accepted !== rev.accepted) {
    errs.push(
      formatErr(ctx, `declaration-order changed authorization: fwd.accepted=${fwd.accepted} rev.accepted=${rev.accepted}`)
    );
    return errs;
  }
  if (fwd.accepted !== expectedAccept) {
    errs.push(
      formatErr(ctx, `unexpected authorization: expected=${expectedAccept} got=${fwd.accepted} (fwd=${fwd.error ?? "ok"})`)
    );
  }
  if (!fwd.accepted && fwd.code !== rev.code) {
    errs.push(formatErr(ctx, `declaration-order changed reject code: fwd=${fwd.code} rev=${rev.code}`));
  }
  if (!fwd.accepted && expectedRejectCode && fwd.code !== expectedRejectCode) {
    errs.push(formatErr(ctx, `unexpected reject code: expected=${expectedRejectCode} got=${fwd.code} (msg=${fwd.error})`));
  }
  if (fwd.accepted && expectedRows !== null) {
    const exp = sortCanonical(expectedRows);
    const fR = sortCanonical(fwd.rows);
    const rR = sortCanonical(rev.rows);
    if (JSON.stringify(fR) !== JSON.stringify(exp)) {
      errs.push(formatErr(ctx, `fwd rows vs hand-computed mismatch: ${rowDiffMsg(exp, fR)}`));
    }
    if (JSON.stringify(rR) !== JSON.stringify(exp)) {
      errs.push(formatErr(ctx, `rev rows vs hand-computed mismatch: ${rowDiffMsg(exp, rR)}`));
    }
  }
  return errs;
}

export function verifyTypedMapRows(ctx, expectedRows, actualRows, ordered = true) {
  const exp = ordered ? expectedRows : sortCanonical(expectedRows);
  const act = ordered ? actualRows : sortCanonical(actualRows);
  if (JSON.stringify(exp) !== JSON.stringify(act)) {
    return [formatErr(ctx, `typed map value mismatch: ${rowDiffMsg(exp, act)}`)];
  }
  return [];
}

// =========================================================================
// Fault-injection self-test (6/6 targeted injections)
// =========================================================================

function runSelfTest() {
  const results = [];
  function expectCaught(name, substr, fn) {
    const errs = fn();
    const joined = errs.join(" | ");
    const ok = errs.length > 0 && joined.includes(substr);
    results.push({ name, ok, msg: errs.length === 0 ? "NOT CAUGHT (returned 0 errors)" : joined });
  }

  // 1. missed_subset_guard: collapsed query drops subset restriction and leaks flag='N' / NULL rows
  expectCaught("missed_subset_guard", "extra=[\"n2\",\"N\"]", () =>
    verifyGuardRows(
      { model: "model_req_opt", entrypoint: "ALL_DEV|>narrow(GuardedCap)" },
      [["n1", "Y"]],
      [["n1", "Y"], ["n2", "N"], ["n3", null]],
      true
    )
  );

  // 1b. missed_impl_guard: collapsed query drops direct Trait impl guard and leaks flag='N' / NULL rows
  expectCaught("missed_impl_guard", "extra=[\"n2\",20],[\"n3\",30]", () =>
    verifyGuardRows(
      { model: "model_req_opt", entrypoint: "ALL_DEV|>narrow(DirectGuardedCap)" },
      [["n1", 10], ["n4", null]],
      [["n1", 10], ["n2", 20], ["n3", 30], ["n4", null]],
      true
    )
  );

  // 2. ref_only_key_upgrade: collapsed unionset upgrades ref-only key into key_columns
  expectCaught("ref_only_key_upgrade", "forbidden='ref_code'", () =>
    verifyKeyParity(
      { model: "model_collapse", entrypoint: "REF_ONLY_U|>narrow(RefOnlyT)" },
      [],
      ["ref_code"],
      ["ref_code"]
    )
  );

  // 3. collapse_dropped_col: opt-first drops optional column while req-first keeps it
  expectCaught("collapse_dropped_col", "opt-first rejected or dropped optional col", () =>
    verifyOptReqParity(
      { model: "model_order_commute", entrypoint: "narrow(?IsManaged+NetOnly)" },
      { accepted: false, error: "unknown-field: alarm_ref", rows: [], columns: [] },
      { accepted: true, error: null, rows: [["n1", "n1"]], columns: [] },
      [["n1", "n1"]]
    )
  );

  // 4. first_impl_misuse: swapped arm order allows filter when forward order rejects
  expectCaught("first_impl_misuse", "declaration-order changed authorization", () =>
    verifyDeclOrderParity(
      { model: "model_decl_order", entrypoint: "U_AB|>filter(val==1)" },
      { accepted: false, code: "query-filter", error: "not filterable", rows: [] },
      { accepted: true, code: null, error: null, rows: [["a1", 1]] },
      false
    )
  );

  // 5. using_degraded_to_null: RawToNorm using mapping returns null instead of 'G'/'B'
  expectCaught("using_degraded_to_null", "missing=[\"b1\",\"KB\",\"G\"]", () =>
    verifyTypedMapRows(
      { model: "model_typed_maps", entrypoint: "DS_B|>narrow(TypedT)" },
      [["b1", "KB", "G"], ["b2", "KB", "B"]],
      [["b1", "KB", null], ["b2", "KB", null]],
      true
    )
  );

  console.log("Entrypoint Equivalence Oracle Fault-Injection Self-Test");
  let failed = 0;
  for (const r of results) {
    console.log(`  [${r.ok ? "PASS" : "FAIL"}] ${r.name}: ${r.msg}`);
    if (!r.ok) failed++;
  }
  if (failed > 0) process.exit(1);
  console.log(`[entrypoint-oracle] ALL ${results.length}/${results.length} FAULT INJECTIONS CAUGHT!`);
  process.exit(0);
}

if (process.argv.includes("--self-test")) {
  runSelfTest();
}

// =========================================================================
// Live oracle execution against capability_runner.wasm + real node:sqlite
// =========================================================================

const { TeloraWasmGc } = await import(
  path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs")
);
const rt = new TeloraWasmGc(fs.readFileSync(RUNNER_WASM), fs.readFileSync(HOST_WASM_PATH));

function compileGroup(namespace, ontoSource, cases, dialect = "Sqlite") {
  const resp = rt.request("cap/run", {
    method: "run_group",
    input: { namespace, onto_source: ontoSource.trimStart(), dialect, cases },
  });
  const payload = resp.ok ?? resp;
  assert.equal(payload?.ok, true, `ontoc failed for ${namespace}: ${payload?.onto_error ?? JSON.stringify(payload)}`);
  return new Map((payload.results ?? []).map((r) => [r.file, r]));
}

function getAccepted(res, name = "result") {
  const ok = res?.batch?.accepted === true;
  if (!ok) {
    const d0 = res?.issues?.[0] ?? res?.batch?.queries?.[0]?.diagnostics?.[0];
    return {
      accepted: false,
      code: d0?.code ?? "unknown",
      error: d0?.message ?? JSON.stringify(res?.issues ?? res),
      plan: null,
    };
  }
  const q = (res.batch.queries ?? []).find((x) => x.name === name) ?? res.batch.queries?.[0];
  return { accepted: true, code: null, error: null, plan: q?.result?.plan ?? null };
}

function applyColWireDecode(col, val) {
  if (!col?.wire_decode) return val;
  const idCodec = { decode: (v) => v, encode: (v) => v };
  const wrapped = wrapCodecWithWireDecode(idCodec, col.wire_decode, Boolean(col.nullable));
  return wrapped.decode(val);
}

function execPlan(db, plan, cols, limitOverride = null, offsetOverride = null) {
  assert.ok(plan?.sql, "missing plan.sql");
  let sql = plan.sql;
  if (limitOverride !== null) sql = sql.replaceAll(":__dari_viewport_limit", String(limitOverride));
  if (offsetOverride !== null) sql = sql.replaceAll(":__dari_viewport_offset", String(offsetOverride));
  const rawBindings = plan.bindings ?? [];
  const params = rawBindings.map((b) => (b && typeof b === "object" && "value" in b ? b.value : b));
  const qCount = (sql.match(/\?/g) || []).length;
  assert.equal(qCount, params.length, `binding count mismatch: qMarks=${qCount} bindings=${params.length} sql=${sql}`);
  const rawRows = db.prepare(sql).all(...params);
  const rows = rawRows.map((r) =>
    cols.map((cName) => {
      const colMeta = (plan.columns ?? []).find((c) => c.name === cName);
      const val = r[cName] === undefined ? null : r[cName];
      return applyColWireDecode(colMeta, val);
    })
  );
  let total = null;
  if (typeof plan.total_sql === "string" && plan.total_sql.length > 0) {
    const tRaw = plan.total_bindings ?? rawBindings;
    const tParams = tRaw.map((b) => (b && typeof b === "object" && "value" in b ? b.value : b));
    const tq = (plan.total_sql.match(/\?/g) || []).length;
    assert.equal(tq, tParams.length, `total_sql binding mismatch: qMarks=${tq} bindings=${tParams.length}`);
    const tRow = db.prepare(plan.total_sql).get(...tParams);
    total = tRow ? Object.values(tRow)[0] : null;
  }
  return { rows, total, columns: plan.columns ?? [], keyColumns: plan.key_columns ?? [], sql, bindingsCount: params.length };
}

const allErrors = [];
const stats = {
  collapse: 0,
  req_opt: 0,
  order_commute: 0,
  decl_order: 0,
  typed_maps: 0,
};

function record(axis, errs) {
  stats[axis]++;
  for (const e of errs) allErrors.push(e);
}

// -------------------------------------------------------------------------
// Hand-written ground-truth datasets (never derived from production code)
// -------------------------------------------------------------------------
const PEER_ROWS = [
  { peer_id: "pr1", label: "CorePeer" },
  { peer_id: "pr2", label: "EdgePeer" },
];
const NET_ROWS = [
  { id: "n1", flag: "Y", val: 10, ref_code: "rk1", priv_ref: "pr1", ts_rfc: "2026-01-01T00:00:00.000Z" },
  { id: "n2", flag: "N", val: 20, ref_code: "rk2", priv_ref: "pr2", ts_rfc: "2026-01-02T00:00:00.000Z" },
  { id: "n3", flag: null, val: 30, ref_code: "rk3", priv_ref: null, ts_rfc: "2026-01-03T00:00:00.000Z" },
  { id: "n4", flag: "Y", val: null, ref_code: "rk4", priv_ref: "pr1", ts_rfc: "2026-01-04T00:00:00.000Z" },
];
const PON_ROWS = [
  { id: "p_core", cls: "OLT", tier: "CORE", val: 100 },
  { id: "p_edge", cls: "OLT", tier: "EDGE", val: 200 },
  { id: "p_onu", cls: "ONU", tier: "CORE", val: 300 },
  { id: "p_null", cls: null, tier: "CORE", val: 400 },
];
const REF_ONLY_ROWS = [
  { ref_code: "x1", tag: "alpha" },
  { ref_code: "x2", tag: "beta" },
];

// =========================================================================
// Axis 1: Direct scan vs single-arm collapsed unionset
// =========================================================================
{
  const onto = `
ontology eo1;

domain FlagTag { term Y; term N; }
default codec for FlagTag : Text { Y = "Y"; N = "N"; }
domain PonCls { term OLT; term ONU; }
default codec for PonCls : Text { OLT = "OLT"; ONU = "ONU"; }
domain Tier { term CORE; term EDGE; }
default codec for Tier : Text { CORE = "CORE"; EDGE = "EDGE"; }

dataset PEER from "t_peer" {
  peer_id: Text from "peer_id";
  sortable peer_id;
  label: Text from "label";
  grain(peer_id);
}

dataset NET_DEV from "t_net" {
  id: Text from "id";
  sortable id;
  flag: FlagTag? from "flag";
  policy flag(filter, group);
  val: Integer? from "val" metric unit_val allow(sum) additive(id);
  policy val(filter, sort);
  ref_code: Text from "ref_code";
  reference_only ref_code;
  priv_ref: Text? from "priv_ref";
  private priv_ref;
  ts_rfc: Instant from "ts_rfc" using UtcRfc3339Millis;
  policy ts_rfc(filter, sort);
  grain(id);
}

dataset PON_DEV from "t_pon" {
  id: Text from "id";
  sortable id;
  cls: PonCls? from "cls";
  policy cls(filter, group);
  tier: Tier? from "tier";
  policy tier(filter, group);
  val: Integer? from "val" metric unit_val allow(sum) additive(id);
  grain(id);
}

dataset REF_ONLY_DS from "t_refonly" {
  ref_code: Text from "ref_code";
  reference_only ref_code;
  tag: Text from "tag";
  policy tag(filter, sort);
  grain(ref_code);
}

dataset OTHER_DS from "t_other" {
  ref_code: Text from "ref_code";
  tag: Text from "tag";
  grain(ref_code);
}

subset PON_OLT of PON_DEV where cls == OLT;
subset CORE_OLT of PON_OLT where tier == CORE;

relation NET_PEER: NET_DEV.priv_ref -> PEER.peer_id optional roles(peer, nets);

trait BaseDev { id: Text; grain(id); }
trait NetOnly { net_tag: Text; }
trait CoreOnly { core_tag: Text; }
trait BaseRef { tag: Text; }
trait RefOnlyT { rtag: Text; }

impl BaseDev for NET_DEV { id = id; }
impl BaseDev for PON_DEV { id = id; }
impl BaseDev for CORE_OLT { id = id; }
impl NetOnly for NET_DEV { net_tag = id; }
impl CoreOnly for CORE_OLT { core_tag = id; }

impl BaseRef for REF_ONLY_DS { tag = tag; }
impl BaseRef for OTHER_DS { tag = tag; }
impl RefOnlyT for REF_ONLY_DS { rtag = tag; }

unionset ALL_DEV of BaseDev { member NET_DEV; member PON_DEV; }
unionset ALL_SUB of BaseDev { member NET_DEV; member CORE_OLT; }
unionset REF_ONLY_U of BaseRef { member REF_ONLY_DS; member OTHER_DS; }
`;
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE t_peer (peer_id TEXT PRIMARY KEY, label TEXT);
    CREATE TABLE t_net (id TEXT PRIMARY KEY, flag TEXT, val INTEGER, ref_code TEXT, priv_ref TEXT, ts_rfc TEXT);
    CREATE TABLE t_pon (id TEXT PRIMARY KEY, cls TEXT, tier TEXT, val INTEGER);
    CREATE TABLE t_refonly (ref_code TEXT, tag TEXT);
    CREATE TABLE t_other (ref_code TEXT, tag TEXT);
  `);
  for (const r of PEER_ROWS) db.prepare("INSERT INTO t_peer VALUES (?, ?)").run(r.peer_id, r.label);
  for (const r of NET_ROWS) db.prepare("INSERT INTO t_net VALUES (?, ?, ?, ?, ?, ?)").run(r.id, r.flag, r.val, r.ref_code, r.priv_ref, r.ts_rfc);
  for (const r of PON_ROWS) db.prepare("INSERT INTO t_pon VALUES (?, ?, ?, ?)").run(r.id, r.cls, r.tier, r.val);
  for (const r of REF_ONLY_ROWS) db.prepare("INSERT INTO t_refonly VALUES (?, ?)").run(r.ref_code, r.tag);

  const res = compileGroup("eo1", onto, [
    { file: "net_direct_rows.dari", source: `data result = query! { from(eo1::NET_DEV as x) |> project({ id: x.id, val: x.val }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "net_collapse_rows.dari", source: `data result = query! { from(eo1::ALL_DEV as x) |> narrow(eo1::NetOnly) |> project({ id: x.id, val: x.val }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "net_direct_sum.dari", source: `data result = query! { from(eo1::NET_DEV as x) |> group_by({}) |> project({ n: count(), s: sum(x.val) }) };` },
    { file: "net_collapse_sum.dari", source: `data result = query! { from(eo1::ALL_DEV as x) |> narrow(eo1::NetOnly) |> group_by({}) |> project({ n: count(), s: sum(x.val) }) };` },
    { file: "net_direct_page_oor.dari", source: `data result = query! { from(eo1::NET_DEV as x) |> project({ id: x.id }) |> order_by(asc($.id)) |> fit_to_view() };` },
    { file: "net_collapse_page_oor.dari", source: `data result = query! { from(eo1::ALL_DEV as x) |> narrow(eo1::NetOnly) |> project({ id: x.id }) |> order_by(asc($.id)) |> fit_to_view() };` },
    { file: "net_direct_peer.dari", source: `data result = query! { from(eo1::NET_DEV as x) |> connect(x->peer as p) |> project({ id: x.id, lbl: p.label }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "net_collapse_peer.dari", source: `data result = query! { from(eo1::ALL_DEV as x) |> narrow(eo1::NetOnly) |> connect(x->peer as p) |> project({ id: x.id, lbl: p.label }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "net_direct_ts.dari", source: `data result = query! { from(eo1::NET_DEV as x) |> filter(x.ts_rfc >= "2026-01-03T00:00:00.000Z") |> project({ id: x.id }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "net_collapse_ts.dari", source: `data result = query! { from(eo1::ALL_DEV as x) |> narrow(eo1::NetOnly) |> filter(x.ts_rfc >= "2026-01-03T00:00:00.000Z") |> project({ id: x.id }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "core_direct.dari", source: `data result = query! { from(eo1::CORE_OLT as x) |> project({ id: x.id, val: x.val }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "core_collapse.dari", source: `data result = query! { from(eo1::ALL_SUB as x) |> narrow(eo1::CoreOnly) |> project({ id: x.id, val: x.val }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "refonly_direct.dari", source: `data result = query! { from(eo1::REF_ONLY_DS as x) |> project({ ref_code: x.ref_code, tag: x.tag }) |> order_by(asc($.tag)) |> top(10) };` },
    { file: "refonly_collapse.dari", source: `data result = query! { from(eo1::REF_ONLY_U as x) |> narrow(eo1::RefOnlyT) |> project({ ref_code: x.ref_code, tag: x.tag }) |> order_by(asc($.tag)) |> top(10) };` },
  ]);

  // Hand-computed ground truths
  const expNetRows = NET_ROWS.map((r) => [r.id, r.val]).sort((a, b) => a[0].localeCompare(b[0]));
  const expNetSum = [[NET_ROWS.length, NET_ROWS.reduce((acc, r) => acc + (r.val ?? 0), 0)]];
  const expNetPeer = NET_ROWS
    .map((r) => [r.id, r.priv_ref !== null ? PEER_ROWS.find((p) => p.peer_id === r.priv_ref).label : null])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const expNetTs = NET_ROWS.filter((r) => r.ts_rfc >= "2026-01-03T00:00:00.000Z").map((r) => [r.id]);
  const expCore = PON_ROWS.filter((r) => r.cls === "OLT" && r.tier === "CORE").map((r) => [r.id, r.val]);

  for (const [label, file, cols, exp] of [
    ["net_direct_rows", "net_direct_rows.dari", ["id", "val"], expNetRows],
    ["net_collapse_rows", "net_collapse_rows.dari", ["id", "val"], expNetRows],
    ["net_direct_sum", "net_direct_sum.dari", ["n", "s"], expNetSum],
    ["net_collapse_sum", "net_collapse_sum.dari", ["n", "s"], expNetSum],
    ["net_direct_peer", "net_direct_peer.dari", ["id", "lbl"], expNetPeer],
    ["net_collapse_peer", "net_collapse_peer.dari", ["id", "lbl"], expNetPeer],
    ["net_direct_ts", "net_direct_ts.dari", ["id"], expNetTs],
    ["net_collapse_ts", "net_collapse_ts.dari", ["id"], expNetTs],
    ["core_direct", "core_direct.dari", ["id", "val"], expCore],
    ["core_collapse", "core_collapse.dari", ["id", "val"], expCore],
  ]) {
    const a = getAccepted(res.get(file));
    if (!a.accepted) {
      record("collapse", [`[eo1/${label}] unexpectedly rejected: ${a.error}`]);
    } else {
      const out = execPlan(db, a.plan, cols);
      record("collapse", verifyGuardRows({ model: "eo1", entrypoint: label }, exp, out.rows, true));
    }
  }

  // Key parity & ref-only key non-upgrade
  const dNet = execPlan(db, getAccepted(res.get("net_direct_rows.dari")).plan, ["id", "val"]);
  const cNet = execPlan(db, getAccepted(res.get("net_collapse_rows.dari")).plan, ["id", "val"]);
  record("collapse", verifyKeyParity({ model: "eo1", entrypoint: "NET_DEV vs ALL_DEV|>NetOnly" }, dNet.keyColumns, cNet.keyColumns, ["ref_code"]));

  const dRef = getAccepted(res.get("refonly_direct.dari"));
  const cRef = getAccepted(res.get("refonly_collapse.dari"));
  assert.ok(dRef.accepted && cRef.accepted, `refonly rejected: d=${dRef.error} c=${cRef.error}`);
  const dRefOut = execPlan(db, dRef.plan, ["ref_code", "tag"]);
  const cRefOut = execPlan(db, cRef.plan, ["ref_code", "tag"]);
  record("collapse", verifyKeyParity({ model: "eo1", entrypoint: "REF_ONLY_DS vs REF_ONLY_U|>RefOnlyT" }, dRefOut.keyColumns, cRefOut.keyColumns, ["ref_code"]));

  // In-range and out-of-range page + total_sql parity
  const dPageIn = execPlan(db, getAccepted(res.get("net_direct_page_oor.dari")).plan, ["id"], 2, 1);
  const cPageIn = execPlan(db, getAccepted(res.get("net_collapse_page_oor.dari")).plan, ["id"], 2, 1);
  const dPageOor = execPlan(db, getAccepted(res.get("net_direct_page_oor.dari")).plan, ["id"], 2, 99);
  const cPageOor = execPlan(db, getAccepted(res.get("net_collapse_page_oor.dari")).plan, ["id"], 2, 99);
  record("collapse", verifyGuardRows({ model: "eo1", entrypoint: "net_direct_page_in" }, [["n2"], ["n3"]], dPageIn.rows, true));
  record("collapse", verifyGuardRows({ model: "eo1", entrypoint: "net_collapse_page_in" }, [["n2"], ["n3"]], cPageIn.rows, true));
  record("collapse", verifyGuardRows({ model: "eo1", entrypoint: "net_direct_page_oor" }, [], dPageOor.rows, true));
  record("collapse", verifyGuardRows({ model: "eo1", entrypoint: "net_collapse_page_oor" }, [], cPageOor.rows, true));
  if (dPageOor.total !== NET_ROWS.length || cPageOor.total !== NET_ROWS.length) {
    record("collapse", [`[eo1/page_oor_total] expected=${NET_ROWS.length} direct=${dPageOor.total} collapse=${cPageOor.total}`]);
  }
  db.close();
}

// =========================================================================
// Axis 2: Mandatory narrow(T) vs Optional narrow(?T)
//         (explicitly tests row with flag=='Y' AND val==NULL!)
// =========================================================================
{
  const onto = `
ontology eo2;

domain FlagTag { term Y; term N; }
default codec for FlagTag : Text { Y = "Y"; N = "N"; }

dataset NET_DEV from "t_net2" {
  id: Text from "id";
  sortable id;
  flag: FlagTag? from "flag";
  policy flag(filter, group);
  val: Integer? from "val";
  note: Text? from "note";
  grain(id);
}

dataset PON_DEV from "t_pon2" {
  id: Text from "id";
  sortable id;
  grain(id);
}

subset GUARDED_NET of NET_DEV where flag == Y;

trait BaseDev { id: Text; grain(id); }
trait GuardedCap { gval: Integer?; }
trait DirectGuardedCap { dgval: Integer?; }
trait RawLitGuardedCap { rval: Integer?; }

impl BaseDev for NET_DEV { id = id; }
impl BaseDev for PON_DEV { id = id; }
impl GuardedCap for GUARDED_NET { gval = val; }
impl DirectGuardedCap for NET_DEV where flag == Y { dgval = val; }
impl RawLitGuardedCap for NET_DEV where "$alias.note = '$alias.example'" { rval = val; }

unionset ALL_DEV of BaseDev { member NET_DEV; member PON_DEV; }
`;
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE t_net2 (id TEXT PRIMARY KEY, flag TEXT, val INTEGER, note TEXT); CREATE TABLE t_pon2 (id TEXT PRIMARY KEY);`);
  for (const r of NET_ROWS) {
    const note = r.id === "n2" ? "$alias.example" : r.id === "n1" ? "other" : null;
    db.prepare("INSERT INTO t_net2 VALUES (?, ?, ?, ?)").run(r.id, r.flag, r.val, note);
  }
  db.prepare("INSERT INTO t_pon2 VALUES (?)").run("p1");

  const res = compileGroup("eo2", onto, [
    { file: "net_req_rows.dari", source: `data result = query! { from(eo2::GUARDED_NET as x) |> narrow(eo2::GuardedCap) |> project({ id: x.id, gval: x.gval }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "all_req_rows.dari", source: `data result = query! { from(eo2::ALL_DEV as x) |> narrow(eo2::GuardedCap) |> project({ id: x.id, gval: x.gval }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "all_req_const.dari", source: `data result = query! { from(eo2::ALL_DEV as x) |> narrow(eo2::GuardedCap) |> project({ c: 1 }) |> count() };` },
    { file: "all_opt_rows.dari", source: `data result = query! { from(eo2::ALL_DEV as x) |> narrow(?eo2::GuardedCap) |> project({ id: x.id, gval: x.gval }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "net_direct_guard_rows.dari", source: `data result = query! { from(eo2::NET_DEV as x) |> narrow(eo2::DirectGuardedCap) |> project({ id: x.id, dgval: x.dgval }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "all_direct_guard_rows.dari", source: `data result = query! { from(eo2::ALL_DEV as x) |> narrow(eo2::DirectGuardedCap) |> project({ id: x.id, dgval: x.dgval }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "all_direct_guard_const.dari", source: `data result = query! { from(eo2::ALL_DEV as x) |> narrow(eo2::DirectGuardedCap) |> project({ c: 1 }) |> count() };` },
    { file: "all_direct_guard_opt.dari", source: `data result = query! { from(eo2::ALL_DEV as x) |> narrow(?eo2::DirectGuardedCap) |> project({ id: x.id, dgval: x.dgval }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "all_raw_lit_req.dari", source: `data result = query! { from(eo2::ALL_DEV as x) |> narrow(eo2::RawLitGuardedCap) |> project({ id: x.id, rval: x.rval }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "all_raw_lit_opt.dari", source: `data result = query! { from(eo2::ALL_DEV as x) |> narrow(?eo2::RawLitGuardedCap) |> project({ id: x.id, rval: x.rval }) |> order_by(asc($.id)) |> top(10) };` },
  ]);

  // Pure JS 3VL ground truth: guard is strictly row.flag === 'Y' (n4 has flag='Y' AND val=null -> KEPT!)
  const expReq = NET_ROWS.filter((r) => r.flag === "Y").map((r) => [r.id, r.val]).sort((a, b) => a[0].localeCompare(b[0]));
  const expOpt = [
    ...NET_ROWS.map((r) => [r.id, r.flag === "Y" ? r.val : null]),
    ["p1", null],
  ].sort((a, b) => a[0].localeCompare(b[0]));
  const expRawReq = [["n2", 20]];
  const expRawOpt = [
    ...NET_ROWS.map((r) => [r.id, r.id === "n2" ? r.val : null]),
    ["p1", null],
  ].sort((a, b) => a[0].localeCompare(b[0]));

  for (const [label, file, cols, exp] of [
    ["guarded_net_req_rows", "net_req_rows.dari", ["id", "gval"], expReq],
    ["all_req_rows", "all_req_rows.dari", ["id", "gval"], expReq],
    ["all_req_const", "all_req_const.dari", ["count"], [[expReq.length]]],
    ["all_opt_rows", "all_opt_rows.dari", ["id", "gval"], expOpt],
    ["net_direct_guard_rows", "net_direct_guard_rows.dari", ["id", "dgval"], expReq],
    ["all_direct_guard_rows", "all_direct_guard_rows.dari", ["id", "dgval"], expReq],
    ["all_direct_guard_const", "all_direct_guard_const.dari", ["count"], [[expReq.length]]],
    ["all_direct_guard_opt", "all_direct_guard_opt.dari", ["id", "dgval"], expOpt],
    ["all_raw_lit_req", "all_raw_lit_req.dari", ["id", "rval"], expRawReq],
    ["all_raw_lit_opt", "all_raw_lit_opt.dari", ["id", "rval"], expRawOpt],
  ]) {
    const a = getAccepted(res.get(file));
    if (!a.accepted) {
      record("req_opt", [`[eo2/${label}] rejected: ${a.error}`]);
    } else {
      const colNames = cols[0] === "count" ? [a.plan.columns[0].name] : cols;
      const out = execPlan(db, a.plan, colNames);
      record("req_opt", verifyGuardRows({ model: "eo2", entrypoint: label }, exp, out.rows, true));
    }
  }
  db.close();
}

// =========================================================================
// Axis 3: Optional-first narrow(?T1 + T2) vs Mandatory-first narrow(T2 + ?T1)
//         (both when surviving arm implements T1 and when T1 is absent)
// =========================================================================
{
  const onto = `
ontology eo3;

dataset NET_DEV from "t_net3" { id: Text from "id"; sortable id; grain(id); }
dataset PON_DEV from "t_pon3" { id: Text from "id"; sortable id; grain(id); }

trait BaseDev { id: Text; grain(id); }
trait IsManaged { alarm_ref: Text; }
trait NetOnly { net_tag: Text; }
trait AbsentOpt { opt_col: Text; }

impl BaseDev for NET_DEV { id = id; }
impl BaseDev for PON_DEV { id = id; }
impl IsManaged for NET_DEV { alarm_ref = id; }
impl NetOnly for NET_DEV { net_tag = id; }

unionset ALL_DEV of BaseDev { member NET_DEV; member PON_DEV; }
`;
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE t_net3 (id TEXT PRIMARY KEY); CREATE TABLE t_pon3 (id TEXT PRIMARY KEY); INSERT INTO t_net3 VALUES ('n1'), ('n2'); INSERT INTO t_pon3 VALUES ('p1');`);

  const res = compileGroup("eo3", onto, [
    { file: "opt_first.dari", source: `data result = query! { from(eo3::ALL_DEV as x) |> narrow(?eo3::IsManaged + eo3::NetOnly) |> project({ id: x.id, ref: x.alarm_ref }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "req_first.dari", source: `data result = query! { from(eo3::ALL_DEV as x) |> narrow(eo3::NetOnly + ?eo3::IsManaged) |> project({ id: x.id, ref: x.alarm_ref }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "abs_opt_first.dari", source: `data result = query! { from(eo3::ALL_DEV as x) |> narrow(?eo3::AbsentOpt + eo3::NetOnly) |> project({ id: x.id, opt: x.opt_col }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "abs_req_first.dari", source: `data result = query! { from(eo3::ALL_DEV as x) |> narrow(eo3::NetOnly + ?eo3::AbsentOpt) |> project({ id: x.id, opt: x.opt_col }) |> order_by(asc($.id)) |> top(10) };` },
  ]);

  const runSide = (file, cols) => {
    const a = getAccepted(res.get(file));
    if (!a.accepted) return { accepted: false, error: a.error, rows: [], columns: [] };
    const out = execPlan(db, a.plan, cols);
    return { accepted: true, error: null, rows: out.rows, columns: out.columns };
  };

  record(
    "order_commute",
    verifyOptReqParity(
      { model: "eo3", entrypoint: "present ?IsManaged + NetOnly" },
      runSide("opt_first.dari", ["id", "ref"]),
      runSide("req_first.dari", ["id", "ref"]),
      [["n1", "n1"], ["n2", "n2"]],
      true
    )
  );
  record(
    "order_commute",
    verifyOptReqParity(
      { model: "eo3", entrypoint: "absent ?AbsentOpt + NetOnly" },
      runSide("abs_opt_first.dari", ["id", "opt"]),
      runSide("abs_req_first.dari", ["id", "opt"]),
      [["n1", null], ["n2", null]],
      true
    )
  );
  db.close();
}

// =========================================================================
// Axis 4: Declaration-order invariance (arms, impls, sibling subsets)
// =========================================================================
{
  const makeOrderOnto = (swapArms, swapImpls, swapSubs) => `
ontology eo4;

domain KindTag { term KA; term KB; }
default codec for KindTag : Text { KA = "KA"; KB = "KB"; }

dataset DS_A from "t_o4a" {
  id: Text from "id";
  sortable id;
  cls: KindTag from "cls";
  policy cls(filter, group);
  val: Integer from "val";
  policy val(filter, group);
  col_a: Text from "col_a";
  col_b: Text from "col_b";
  grain(id);
}

dataset DS_B from "t_o4b" {
  id: Text from "id";
  sortable id;
  val: Integer from "val";
  policy val(group);
  grain(id);
}

${swapSubs ? `subset S2_A of DS_A where cls == KB;\nsubset S1_A of DS_A where cls == KA;` : `subset S1_A of DS_A where cls == KA;\nsubset S2_A of DS_A where cls == KB;`}

trait Base { id: Text; grain(id); }
trait CapT { val: Integer; }
trait SibLbl { label: Text; }
trait S2OrB { tag: Text; }

impl Base for DS_A { id = id; }
impl Base for DS_B { id = id; }
${swapImpls ? `impl CapT for DS_B { val = val; }\nimpl CapT for DS_A { val = val; }\nimpl SibLbl for S2_A { label = col_b; }\nimpl SibLbl for S1_A { label = col_a; }` : `impl CapT for DS_A { val = val; }\nimpl CapT for DS_B { val = val; }\nimpl SibLbl for S1_A { label = col_a; }\nimpl SibLbl for S2_A { label = col_b; }`}
impl S2OrB for S2_A { tag = col_b; }
impl S2OrB for DS_B { tag = id; }

unionset U_AB of Base {
  ${swapArms ? `member DS_B;\n  member DS_A;` : `member DS_A;\n  member DS_B;`}
}
`;
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE t_o4a (id TEXT PRIMARY KEY, cls TEXT, val INTEGER, col_a TEXT, col_b TEXT);
    CREATE TABLE t_o4b (id TEXT PRIMARY KEY, val INTEGER);
    INSERT INTO t_o4a VALUES ('a1', 'KA', 1, 'alpha1', 'beta1'), ('a2', 'KB', 2, 'alpha2', 'beta2');
    INSERT INTO t_o4b VALUES ('b1', 1);
  `);

  const cases = [
    { file: "filter_val.dari", source: `data result = query! { from(eo4::U_AB as x) |> narrow(eo4::CapT) |> filter(x.val == 1) |> project({ id: x.id }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "proj_val.dari", source: `data result = query! { from(eo4::U_AB as x) |> narrow(eo4::CapT) |> project({ id: x.id, val: x.val }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "sib_s2.dari", source: `data result = query! { from(eo4::U_AB as x) |> narrow(?eo4::SibLbl + eo4::S2OrB) |> project({ id: x.id, label: x.label }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "sib_opt.dari", source: `data result = query! { from(eo4::U_AB as x) |> narrow(?eo4::SibLbl) |> project({ id: x.id, label: x.label }) |> order_by(asc($.id)) |> top(10) };` },
  ];

  const fwd = compileGroup("eo4", makeOrderOnto(false, false, false), cases);
  const rev = compileGroup("eo4", makeOrderOnto(true, true, true), cases);

  const runSide = (map, file, cols) => {
    const a = getAccepted(map.get(file));
    if (!a.accepted) return { accepted: false, code: a.code, error: a.error, rows: [] };
    const out = execPlan(db, a.plan, cols);
    return { accepted: true, code: null, error: null, rows: out.rows };
  };

  record("decl_order", verifyDeclOrderParity({ model: "eo4", entrypoint: "filter_val" }, runSide(fwd, "filter_val.dari", ["id"]), runSide(rev, "filter_val.dari", ["id"]), false, null, "query-filter"));
  record("decl_order", verifyDeclOrderParity({ model: "eo4", entrypoint: "proj_val" }, runSide(fwd, "proj_val.dari", ["id", "val"]), runSide(rev, "proj_val.dari", ["id", "val"]), true, [["a1", 1], ["a2", 2], ["b1", 1]]));
  record("decl_order", verifyDeclOrderParity({ model: "eo4", entrypoint: "sib_s2" }, runSide(fwd, "sib_s2.dari", ["id", "label"]), runSide(rev, "sib_s2.dari", ["id", "label"]), true, [["a2", "beta2"], ["b1", null]]));
  record("decl_order", verifyDeclOrderParity({ model: "eo4", entrypoint: "sib_opt" }, runSide(fwd, "sib_opt.dari", ["id", "label"]), runSide(rev, "sib_opt.dari", ["id", "label"]), true, [["a1", "alpha1"], ["a2", "beta2"], ["b1", null]]));
  db.close();
}

// =========================================================================
// Axis 5: Typed mappings (const / using / explicit none / subset none / unmapped)
// =========================================================================
{
  const onto = `
ontology eo5;

domain RawState { term OK_RAW; term BAD_RAW; term UNK_RAW; }
default codec for RawState : Text { OK_RAW = "1"; BAD_RAW = "0"; otherwise UNK_RAW; }
domain NormState { term GOOD; term BAD; term UNK_NORM; }
default codec for NormState : Text { GOOD = "G"; BAD = "B"; otherwise UNK_NORM; }
enum_map RawToNorm from RawState -> NormState { OK_RAW = GOOD; BAD_RAW = BAD; }
domain KindTag { term KIND_A; term KIND_B; term KIND_C; }
default codec for KindTag : Text { KIND_A = "KA"; KIND_B = "KB"; KIND_C = "KC"; }

dataset DS_A from "t_m5a" { id: Text from "id"; sortable id; st: NormState from "st"; policy st(filter, group); cls: KindTag from "cls"; policy cls(filter, group); grain(id); }
dataset DS_B from "t_m5b" { id: Text from "id"; sortable id; raw_st: RawState from "raw_st"; policy raw_st(filter, group); grain(id); }
dataset DS_C from "t_m5c" { id: Text from "id"; sortable id; grain(id); }
dataset DS_D from "t_m5d" { id: Text from "id"; sortable id; grain(id); }

subset SUB_A_NONE of DS_A where cls == KIND_C;

trait Base { id: Text; grain(id); }
trait TypedT { dim: KindTag; state: NormState?; }

impl Base for DS_A { id = id; }
impl Base for DS_B { id = id; }
impl Base for DS_C { id = id; }
impl Base for DS_D { id = id; }
impl TypedT for DS_A { dim = KIND_A; state = st; }
impl TypedT for DS_B { dim = KIND_B; state = raw_st using RawToNorm; }
impl TypedT for DS_C { dim = KIND_C; state = none; }
impl TypedT for SUB_A_NONE { dim = KIND_C; state = none; }

unionset ALL_M5 of Base { member DS_A; member DS_B; member DS_C; member DS_D; }
`;
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE t_m5a (id TEXT PRIMARY KEY, st TEXT, cls TEXT);
    CREATE TABLE t_m5b (id TEXT PRIMARY KEY, raw_st TEXT);
    CREATE TABLE t_m5c (id TEXT PRIMARY KEY);
    CREATE TABLE t_m5d (id TEXT PRIMARY KEY);
    INSERT INTO t_m5a VALUES ('a1', 'G', 'KA'), ('ac', 'G', 'KC');
    INSERT INTO t_m5b VALUES ('b1', '1'), ('b2', '0'), ('b_dirty', '999');
    INSERT INTO t_m5c VALUES ('c1');
    INSERT INTO t_m5d VALUES ('d1');
  `);

  const RAW_TO_NORM = { "1": "G", "0": "B" };
  const expB = [
    ["b1", "KB", RAW_TO_NORM["1"] ?? null],
    ["b2", "KB", RAW_TO_NORM["0"] ?? null],
    ["b_dirty", "KB", RAW_TO_NORM["999"] ?? null],
  ];
  const expUnion = [
    ["a1", "KA", "G"],
    ["ac", "KA", "G"],
    ...expB,
    ["c1", "KC", null],
    ["d1", null, null],
  ].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  const res = compileGroup("eo5", onto, [
    { file: "union_opt.dari", source: `data result = query! { from(eo5::ALL_M5 as x) |> narrow(?eo5::TypedT) |> project({ id: x.id, dim: x.dim, state: x.state }) |> order_by(asc($.id)) |> fit_to_view() };` },
    { file: "ds_b_req.dari", source: `data result = query! { from(eo5::DS_B as b) |> narrow(eo5::TypedT) |> project({ id: b.id, dim: b.dim, state: b.state }) |> order_by(asc($.id)) |> top(10) };` },
    { file: "sub_none.dari", source: `data result = query! { from(eo5::SUB_A_NONE as s) |> narrow(eo5::TypedT) |> project({ id: s.id, dim: s.dim, state: s.state }) |> order_by(asc($.id)) |> top(10) };` },
  ]);

  const uOut = execPlan(db, getAccepted(res.get("union_opt.dari")).plan, ["id", "dim", "state"], 20, 0);
  const uOor = execPlan(db, getAccepted(res.get("union_opt.dari")).plan, ["id", "dim", "state"], 20, 99);
  const bOut = execPlan(db, getAccepted(res.get("ds_b_req.dari")).plan, ["id", "dim", "state"]);
  const snOut = execPlan(db, getAccepted(res.get("sub_none.dari")).plan, ["id", "dim", "state"]);

  record("typed_maps", verifyTypedMapRows({ model: "eo5", entrypoint: "ALL_M5|>narrow(?TypedT)" }, expUnion, uOut.rows, true));
  record("typed_maps", verifyTypedMapRows({ model: "eo5", entrypoint: "ALL_M5|>narrow(?TypedT) OOR" }, [], uOor.rows, true));
  if (uOor.total !== expUnion.length) {
    record("typed_maps", [`[eo5/union_opt OOR total] expected=${expUnion.length} got=${uOor.total}`]);
  }
  record("typed_maps", verifyTypedMapRows({ model: "eo5", entrypoint: "DS_B|>narrow(TypedT)" }, expB, bOut.rows, true));
  record("typed_maps", verifyTypedMapRows({ model: "eo5", entrypoint: "SUB_A_NONE|>narrow(TypedT)" }, [["ac", "KC", null]], snOut.rows, true));
  db.close();
}

const total = Object.values(stats).reduce((a, b) => a + b, 0);
console.log("Entrypoint Equivalence Oracle (hand-computed JS reference)");
for (const [axis, count] of Object.entries(stats)) {
  console.log(`  ${axis.padEnd(16)} ${count} checks`);
}
console.log(`  TOTAL            ${total} checks, ${allErrors.length} failed`);
if (allErrors.length > 0) {
  for (const e of allErrors) console.error("  FAIL:", e);
  process.exit(1);
}
console.log("[entrypoint-oracle] ALL HAND-COMPUTED ENTRYPOINT EQUIVALENCE CHECKS PASSED!");
