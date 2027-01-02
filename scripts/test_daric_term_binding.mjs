// End-to-end test suite for first-class `term` binding in `daric` + `onto`.
// Exercises real ontoc -> daric -> onto compilation via dist/capability_runner.wasm
// and verifies SQL results against an in-memory node:sqlite database.
//
// Usage:
//   node scripts/test_daric_term_binding.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const LAB_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const UMBRELLA = path.resolve(LAB_ROOT, "../..");
const HOST_WASM_PATH = process.env.TELORA_HOST_WASM || path.join(UMBRELLA, "dist", "telora", "telora-host.wasm");
const RUNNER_WASM = path.join(LAB_ROOT, "dist", "capability_runner.wasm");

const { TeloraWasmGc } = await import(
  path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs")
);

const rt = new TeloraWasmGc(fs.readFileSync(RUNNER_WASM), fs.readFileSync(HOST_WASM_PATH));

const TERMS_ORIGINAL = `
term Critical;
term Warning;
term Normal;
term Fault;
term Unknown;
term Offline;
term OfflineSite;
term Active;
term Standby;
term RawActive;
term RawPassive;
term Online = Fault | Normal;
`;

const TERMS_REVERSED = `
term Online = Fault | Normal;
term RawPassive;
term RawActive;
term Standby;
term Active;
term OfflineSite;
term Offline;
term Unknown;
term Fault;
term Normal;
term Warning;
term Critical;
`;

function makeOnto(termsBlock) {
  return `
ontology mini_fleet;
${termsBlock}
domain AlertLevel = Critical | Warning | Normal ordered {
  codec Text { Critical = "P1"; Warning = "P2"; Normal = "OK"; }
}
domain FanHealth = Critical | Fault | Normal | Unknown {
  codec Integer { Critical = 3; Fault = 2; Normal = 1; otherwise Unknown; }
}
domain RawFanCode = RawActive | RawPassive {
  codec Text { RawActive = "A"; RawPassive = "P"; }
}
domain NodeState = Normal | Offline {
  codec Text { Normal = "UP"; Offline = "DOWN"; }
}
domain SiteState = Normal | OfflineSite {
  codec Text { Normal = "ONLINE"; OfflineSite = "OFFLINE_SITE"; }
}
domain FlagState = Active | Standby {
  codec Text { Active = "1"; Standby = "0"; }
}

enum_map RAW_TO_FAN_HEALTH from RawFanCode -> FanHealth {
  RawActive = Normal;
  RawPassive = Fault;
}

trait BaseNode {
  id: Text;
  region: Text;
  grain(id);
}

trait WithFan {
  fan_health: FanHealth?;
  fan_tier: AlertLevel;
}

dataset ROUTER = table "tbl_router" {
  @filter @dimension @orderable id: Text from "router_id";
  @filter @dimension @orderable region: Text from "region";
  @filter @dimension flag: FlagState from "flag";
  @filter @dimension raw_fan: RawFanCode? from "raw_fan";
  grain(id);
};

dataset SENSOR = table "tbl_sensor" {
  @filter @dimension @orderable id: Text from "sensor_id";
  @filter @dimension @orderable region: Text from "region";
  grain(id);
};

dataset SITE = table "tbl_site" {
  @filter @dimension @orderable id: Text from "site_id";
  @filter @dimension state: SiteState from "site_state";
  grain(id);
};

dataset ALERT = table "tbl_alert" {
  @filter @dimension @orderable id: Text from "alert_id";
  @filter @dimension node_id: Text from "node_id";
  @filter @dimension @orderable level: AlertLevel from "severity";
  grain(id);
};

impl BaseNode for ROUTER { id = id; region = region; }
impl BaseNode for SENSOR { id = id; region = region; }
impl WithFan for ROUTER where flag == Active {
  fan_health = raw_fan using RAW_TO_FAN_HEALTH;
  fan_tier = Normal;
}

dataset ALL_NODES = unionset of BaseNode {
  member ROUTER;
  member SENSOR;
  assert unique(id);
};

relation ALERT_ROUTER: ALERT.node_id -> ROUTER.id optional roles(router, alerts);
`;
}

function buildDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE "tbl_router" ("router_id" TEXT, "region" TEXT, "flag" TEXT, "raw_fan" TEXT);
    INSERT INTO "tbl_router" VALUES
      ('r1', 'east', '1', 'A'),
      ('r2', 'west', '1', 'P'),
      ('r3', 'east', '0', 'A');
    CREATE TABLE "tbl_sensor" ("sensor_id" TEXT, "region" TEXT);
    INSERT INTO "tbl_sensor" VALUES ('s1', 'east');
    CREATE TABLE "tbl_site" ("site_id" TEXT, "site_state" TEXT);
    INSERT INTO "tbl_site" VALUES ('st1', 'ONLINE'), ('st2', 'OFFLINE_SITE');
    CREATE TABLE "tbl_alert" ("alert_id" TEXT, "node_id" TEXT, "severity" TEXT);
    INSERT INTO "tbl_alert" VALUES
      ('a1', 'r1', 'P1'),
      ('a2', 'r2', 'P2'),
      ('a3', 'r1', 'OK'),
      ('a4', 'r2', 'P1');
  `);
  return db;
}

function runGroup(ontoSource, cases) {
  const resp = rt.request("cap/run", {
    method: "run_group",
    input: { namespace: "mini_fleet", onto_source: ontoSource.trimStart(), dialect: "Sqlite", cases },
  });
  const payload = resp.ok ?? resp;
  assert.equal(payload?.ok, true, `ontoc failed: ${payload?.onto_error ?? JSON.stringify(payload)}`);
  return new Map((payload.results ?? []).map((r) => [r.file, r]));
}

function execPlan(db, res, name = "result") {
  assert.equal(res?.batch?.accepted, true, `expected query ${name} accepted, got: ${JSON.stringify(res?.issues ?? res?.diagnostics ?? res)}`);
  const q = (res.batch.queries ?? []).find((x) => x.name === name) ?? res.batch.queries?.[0];
  assert.ok(q?.result?.plan?.sql, `missing SQL for ${name}`);
  const sql = q.result.plan.sql
    .replaceAll(":__dari_viewport_limit", "100")
    .replaceAll(":__dari_viewport_offset", "0");
  const params = q.result.plan.params ?? q.result.plan.bindings ?? [];
  const rows = db.prepare(sql).all(...params);
  return { sql, params, rows };
}

function expectRejected(res, label, expectedSubstr) {
  const accepted = res?.batch?.accepted === true;
  assert.equal(accepted, false, `${label}: expected rejection, got accepted SQL: ${JSON.stringify(res?.batch?.queries?.[0]?.result?.plan?.sql)}`);
  const blob = JSON.stringify(res?.issues ?? res?.diagnostics ?? res);
  if (expectedSubstr) {
    assert.ok(
      blob.includes(expectedSubstr),
      `${label}: expected diagnostic containing '${expectedSubstr}', got: ${blob}`
    );
  }
}

const CASES = [
  {
    file: "tb01_bare_eq.dari",
    source: `data result = query! { from(mini_fleet::ALERT as a) |> filter(a.level == Critical) |> order_by(asc(a.id)) |> top(10) |> project({ id: a.id }); };`,
  },
  {
    file: "tb02_in_list.dari",
    source: `data result = query! { from(mini_fleet::ALERT as a) |> filter(a.level in [Critical, Warning]) |> order_by(asc(a.id)) |> top(10) |> project({ id: a.id }); };`,
  },
  {
    file: "tb03a_case_when_bare.dari",
    source: `data result = query! { from(mini_fleet::ALERT as a) |> filter(case_when(a.level == Critical, 1, case_when(a.level == Warning, 2, 3)) <= 2) |> order_by(asc(a.id)) |> top(10) |> project({ id: a.id }); };`,
  },
  {
    file: "tb03b_case_when_is_union.dari",
    source: `data result = query! { from(mini_fleet::ALL_NODES as n) |> narrow(mini_fleet::WithFan) |> filter(case_when(n.fan_health is Online, 1, 0) == 1) |> order_by(asc(n.id)) |> top(10) |> project({ id: n.id }); };`,
  },
  {
    file: "tb04_trait_using_eq.dari",
    source: `data result = query! { from(mini_fleet::ALL_NODES as n) |> narrow(mini_fleet::WithFan) |> filter(n.fan_health == Fault) |> order_by(asc(n.id)) |> top(10) |> project({ id: n.id }); };`,
  },
  {
    file: "tb04b_raw_source_term_rejected.dari",
    source: `data result = query! { from(mini_fleet::ALL_NODES as n) |> narrow(mini_fleet::WithFan) |> filter(n.fan_health == RawPassive) |> order_by(asc(n.id)) |> top(10) |> project({ id: n.id }); };`,
  },
  {
    file: "tb05_trait_const_no_fid.dari",
    source: `data result = query! { from(mini_fleet::ALL_NODES as n) |> narrow(mini_fleet::WithFan) |> filter(n.fan_tier == Normal) |> order_by(asc(n.id)) |> top(10) |> project({ id: n.id }); };`,
  },
  {
    file: "tb06_legacy_domain_term.dari",
    source: `data result = query! { from(mini_fleet::ALERT as a) |> filter(a.level == mini_fleet::AlertLevel::Critical) |> order_by(asc(a.id)) |> top(10) |> project({ id: a.id }); };`,
  },
  {
    file: "tb07_misapplied_other_domain.dari",
    source: `data result = query! { from(mini_fleet::ALERT as a) |> filter(a.level == mini_fleet::FanHealth::Critical) |> order_by(asc(a.id)) |> top(10) |> project({ id: a.id }); };`,
  },
  {
    file: "tb08a_cross_domain_filter.dari",
    source: `data result = query! { from(mini_fleet::ROUTER as r) |> narrow(mini_fleet::WithFan) |> connect(deny_none(r->alerts) as a) |> filter(a.level == r.fan_health) |> order_by(asc(a.id)) |> top(10) |> project({ id: a.id }); };`,
  },
  {
    file: "tb08b_cross_domain_case_when.dari",
    source: `data result = query! { from(mini_fleet::ROUTER as r) |> narrow(mini_fleet::WithFan) |> connect(deny_none(r->alerts) as a) |> filter(case_when(a.level == r.fan_health, 1, 0) == 1) |> order_by(asc(a.id)) |> top(10) |> project({ id: a.id }); };`,
  },
  {
    file: "tb09_offline_vs_offline_site.dari",
    source: `data result = query! { from(mini_fleet::SITE as s) |> filter(s.state == Offline) |> order_by(asc(s.id)) |> top(10) |> project({ id: s.id }); };`,
  },
  {
    file: "tb11a_union_is_online.dari",
    source: `data result = query! { from(mini_fleet::ALL_NODES as n) |> narrow(mini_fleet::WithFan) |> filter(n.fan_health is Online) |> order_by(asc(n.id)) |> top(10) |> project({ id: n.id }); };`,
  },
  {
    file: "tb11b_union_eq_rejected.dari",
    source: `data result = query! { from(mini_fleet::ALL_NODES as n) |> narrow(mini_fleet::WithFan) |> filter(n.fan_health == Online) |> order_by(asc(n.id)) |> top(10) |> project({ id: n.id }); };`,
  },
  {
    file: "tb12_union_mismatch.dari",
    source: `data result = query! { from(mini_fleet::ALERT as a) |> filter(a.level is Online) |> order_by(asc(a.id)) |> top(10) |> project({ id: a.id }); };`,
  },
  {
    file: "tb13a_is_eq_bare_term.dari",
    source: `data result = query! { from(mini_fleet::ALERT as a) |> filter(is_eq(a.level, Critical)) |> order_by(asc(a.id)) |> top(10) |> project({ id: a.id }); };`,
  },
  {
    file: "tb13b_nondomain_field_domain_term.dari",
    source: `data result = query! { from(mini_fleet::ROUTER as r) |> filter(r.region == mini_fleet::AlertLevel::Critical) |> order_by(asc(r.id)) |> top(10) |> project({ id: r.id }); };`,
  },
  {
    file: "tb14_wrong_namespace_prefix.dari",
    source: `data result = query! { from(mini_fleet::ALERT as a) |> filter(a.level == other::Critical) |> order_by(asc(a.id)) |> top(10) |> project({ id: a.id }); };`,
  },
];

const db = buildDb();
const resOrig = runGroup(makeOnto(TERMS_ORIGINAL), CASES);
const resRev = runGroup(makeOnto(TERMS_REVERSED), [
  CASES.find((c) => c.file === "tb01_bare_eq.dari"),
  CASES.find((c) => c.file === "tb09_offline_vs_offline_site.dari"),
]);

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

const idsOf = (rows) => rows.map((r) => Object.values(r)[0]).sort();

ok("tb-01 bare atom equality", () => {
  const { rows } = execPlan(db, resOrig.get("tb01_bare_eq.dari"));
  assert.deepEqual(idsOf(rows), ["a1", "a4"]);
});

ok("tb-02 bare atom in list", () => {
  const { rows } = execPlan(db, resOrig.get("tb02_in_list.dari"));
  assert.deepEqual(idsOf(rows), ["a1", "a2", "a4"]);
});

ok("tb-03a case_when with bare term equality", () => {
  const { rows } = execPlan(db, resOrig.get("tb03a_case_when_bare.dari"));
  assert.deepEqual(idsOf(rows), ["a1", "a2", "a4"]);
});

ok("tb-03b case_when with is union term on using trait field", () => {
  const { rows } = execPlan(db, resOrig.get("tb03b_case_when_is_union.dari"));
  assert.deepEqual(idsOf(rows), ["r1", "r2"]);
});

ok("tb-04 narrowed using trait field uses target domain FanHealth (not source RawFanCode)", () => {
  const { rows } = execPlan(db, resOrig.get("tb04_trait_using_eq.dari"));
  assert.deepEqual(idsOf(rows), ["r2"]);
  expectRejected(resOrig.get("tb04b_raw_source_term_rejected.dari"), "tb-04b", "FanHealth");
});

ok("tb-05 constant-mapped trait field (proto_fid == -1) binds AlertLevel terms", () => {
  const { rows } = execPlan(db, resOrig.get("tb05_trait_const_no_fid.dari"));
  assert.deepEqual(idsOf(rows), ["r1", "r2"]);
});

ok("tb-06 legacy qualified Domain::Term accepted when domain matches", () => {
  const { rows } = execPlan(db, resOrig.get("tb06_legacy_domain_term.dari"));
  assert.deepEqual(idsOf(rows), ["a1", "a4"]);
});

ok("tb-07 misapplied FanHealth::Critical on AlertLevel rejected", () => {
  expectRejected(resOrig.get("tb07_misapplied_other_domain.dari"), "tb-07", "enum-domain-mismatch");
});

ok("tb-08 cross-domain field comparison rejected in filter and case_when", () => {
  expectRejected(resOrig.get("tb08a_cross_domain_filter.dari"), "tb-08a", "incompatible-domains");
  expectRejected(resOrig.get("tb08b_cross_domain_case_when.dari"), "tb-08b", "incompatible-domains");
});

ok("tb-09 Offline rejected on SiteState = Normal | OfflineSite", () => {
  expectRejected(resOrig.get("tb09_offline_vs_offline_site.dari"), "tb-09", "SiteState");
});

ok("tb-10 declaration-order invariance", () => {
  const p1 = execPlan(db, resOrig.get("tb01_bare_eq.dari"));
  const p2 = execPlan(db, resRev.get("tb01_bare_eq.dari"));
  assert.equal(p1.sql, p2.sql);
  assert.deepEqual(p1.params, p2.params);
  expectRejected(resRev.get("tb09_offline_vs_offline_site.dari"), "tb-10-rev", "SiteState");
});

ok("tb-11 union term `is Online` accepted and `== Online` rejected", () => {
  const { rows } = execPlan(db, resOrig.get("tb11a_union_is_online.dari"));
  assert.deepEqual(idsOf(rows), ["r1", "r2"]);
  expectRejected(resOrig.get("tb11b_union_eq_rejected.dari"), "tb-11b", "union-term-eq");
});

ok("tb-12 union term mismatch reports missing Fault", () => {
  expectRejected(resOrig.get("tb12_union_mismatch.dari"), "tb-12", "Fault");
});

ok("tb-13 is_eq bare term accepted and non-domain field with domain term rejected", () => {
  const { rows } = execPlan(db, resOrig.get("tb13a_is_eq_bare_term.dari"));
  assert.deepEqual(idsOf(rows), ["a1", "a4"]);
  expectRejected(resOrig.get("tb13b_nondomain_field_domain_term.dari"), "tb-13b", "enum-domain-mismatch");
});

ok("tb-14 wrong namespace prefix rejected", () => {
  expectRejected(resOrig.get("tb14_wrong_namespace_prefix.dari"), "tb-14", null);
});

console.log(`[daric-term-binding] ALL ${passed}/${passed} SCENARIOS PASSED!`);
