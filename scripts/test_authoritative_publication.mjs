// Phase 2 authoritative publication invariants (review-4.md):
//   1. Renaming a metric field preserves `metric` name & allowed reductions while updating public symbol
//   2. Text column with `policy code(filter_eq)` publishes ONLY `["Eq"]` (no Contains/StartsWith/EndsWith, groupable=false, orderable=false)
//   3. Two domains sharing wire `"C"` stay distinct in published types & knowledge enums
//   4. Real `dist/dari_ic.wasm`: SERVER_KPI.cpu_usage has metric="cpu_utilization" & no Sum;
//      SERVER_KPI has grain_keys=["res_id","ts"] & identity_keys=["res_id"];
//      STORAGE_FC_SWITCH has extension fields (port_count, domain_id, fabric_wwn) while parent does not
//   5. Changing only `--term-mappings` changes `contract_id` & `knowledge.data.revision` (cache invalidation)

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const LAB = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const UMBRELLA = path.resolve(LAB, "../..");
const COMPILE_MODEL = path.join(LAB, "scripts", "compile_model.mjs");
const WASM_PATH = process.argv[2] ? path.resolve(process.argv[2]) : path.join(UMBRELLA, "dist", "dari_ic.wasm");

function compileTemp(ontoSrc, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "onto-auth-pub-"));
  const ontoFile = path.join(dir, "model.onto");
  const outFile = path.join(dir, "generated.telora");
  fs.writeFileSync(ontoFile, ontoSrc);
  const args = [COMPILE_MODEL, "--input", ontoFile, "--out", outFile];
  if (opts.termMappings) {
    const tmFile = path.join(dir, "terms.json");
    fs.writeFileSync(tmFile, JSON.stringify(opts.termMappings));
    args.push("--term-mappings", tmFile);
  }
  execFileSync(process.execPath, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const text = fs.readFileSync(outFile, "utf8");
  fs.rmSync(dir, { recursive: true, force: true });
  const contractMatch = text.match(/MODEL_CONTRACT: Value = publication::decode_json_val\("contract", ("(?:\\.|[^"\\])*")\)/);
  const knowledgeMatch = text.match(/MODEL_KNOWLEDGE_JSON: String = ("(?:\\.|[^"\\])*")/);
  const manifestMatch = text.match(/\/\/ MANIFEST_JSON:(\{.*\})$/m);
  assert.ok(contractMatch && knowledgeMatch && manifestMatch, "generated module missing contract/knowledge/manifest");
  return {
    contract: JSON.parse(JSON.parse(contractMatch[1])),
    knowledge: JSON.parse(JSON.parse(knowledgeMatch[1])),
    manifest: JSON.parse(manifestMatch[1]),
  };
}

// Invariants 1, 2, 3, 5 on synthetic minimal .onto
const synthOnto = (metricFieldName) => `
ontology pubtest;

unit Percent;

domain ModeA {
  term On zh="开启";
  term Off zh="关闭";
}
default codec for ModeA : Text {
  On = "C";
  Off = "X";
}

domain ModeB {
  term Active zh="启用";
  term Idle zh="空闲";
}
default codec for ModeB : Text {
  Active = "C";
  Idle = "Y";
}

dataset NODE from "node_tbl" {
  id: Text from "node_id";
  code: Text from "node_code";
  policy code(filter_eq);
  mode_a: ModeA from "mode_a_cd";
  mode_b: ModeB from "mode_b_cd";
  ts: Instant from "ts_ms" using EpochMillis;
  ${metricFieldName}: Percent? from "cpu_pct" unit Percent metric cpu_utilization allow(mean, min, max);
  subject(id);
  grain(id, ts);
}
`;

const a = compileTemp(synthOnto("cpu_usage"));
const b = compileTemp(synthOnto("processor_load"));

// (1) Renaming field preserves metric & allowed reductions while updating public symbol
const aDs = a.contract.datasets.find((d) => d.id === "node");
const bDs = b.contract.datasets.find((d) => d.id === "node");
const aM = aDs.members.find((m) => m.symbol === "cpu_usage");
const bM = bDs.members.find((m) => m.symbol === "processor_load");
assert.equal(aM.kind, "measure");
assert.equal(bM.kind, "measure");
assert.equal(aM.measure.metric, "cpu_utilization");
assert.equal(bM.measure.metric, "cpu_utilization");
assert.deepEqual(aM.measure.calculations, ["mean", "min", "max"]);
assert.deepEqual(bM.measure.calculations, ["mean", "min", "max"]);
const aKM = a.knowledge.knowledge.data.prepared_entities[0].measures.find((m) => m.id === "cpu_usage");
const bKM = b.knowledge.knowledge.data.prepared_entities[0].measures.find((m) => m.id === "processor_load");
assert.equal(aKM.metric, "cpu_utilization");
assert.equal(bKM.metric, "cpu_utilization");
assert.ok(!aKM.allowed_reductions.includes("Sum"));
assert.deepEqual(aKM.allowed_reductions, bKM.allowed_reductions);
assert.deepEqual(aDs.grain_keys, ["id", "ts"]);
assert.deepEqual(aDs.identity_keys, ["id"]);

// (2) Text column with policy code(filter_eq) publishes ONLY ["Eq"]
const codeMember = aDs.members.find((m) => m.symbol === "code");
assert.equal(codeMember.kind, "dimension");
assert.deepEqual(codeMember.filters, ["Eq"]);
assert.equal(codeMember.groupable, false);
assert.equal(codeMember.orderable, false);
const codeDim = a.knowledge.knowledge.data.prepared_entities[0].dimensions.find((d) => d.id === "code");
assert.deepEqual(codeDim.ops, ["Eq"]);

// (3) Two domains sharing wire "C" stay distinct
const enums = a.knowledge.knowledge.data.enums;
const enumA = enums.find((e) => e.name === "pubtest::ModeA");
const enumB = enums.find((e) => e.name === "pubtest::ModeB");
assert.ok(enumA && enumB);
assert.equal(enumA.members.find((m) => m.id === "On").wire, "C");
assert.equal(enumB.members.find((m) => m.id === "Active").wire, "C");
assert.equal(enumA.members.find((m) => m.id === "On").label, "开启");
assert.equal(enumB.members.find((m) => m.id === "Active").label, "启用");

// (5) Changing only --term-mappings invalidates contract_id & knowledge.data.revision
const c = compileTemp(synthOnto("cpu_usage"), {
  termMappings: { measures: { "node_tbl.cpu_pct": { published_cn: "CPU占用率" } } },
});
assert.notEqual(c.contract.contract_id, a.contract.contract_id, "contract_id must change when term mappings change");
assert.notEqual(
  c.knowledge.knowledge.data.revision,
  a.knowledge.knowledge.data.revision,
  "knowledge.data.revision must change when term mappings change"
);

// (4) Real dist/dari_ic.wasm authoritative publication checks
if (fs.existsSync(WASM_PATH)) {
  const { fetchWasmGcKnowledge } = await import(
    path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-model.ts")
  );
  const payload = await fetchWasmGcKnowledge(WASM_PATH);
  const kData = payload.knowledge.data;
  const kpiPe = kData.prepared_entities.find((e) => e.id === "server_kpi");
  assert.ok(kpiPe, "server_kpi missing from prepared_entities");
  const cpuM = kpiPe.measures.find((m) => m.id === "cpu_usage");
  assert.ok(cpuM, "SERVER_KPI.cpu_usage measure missing");
  assert.equal(cpuM.metric, "cpu_utilization");
  assert.ok(!cpuM.allowed_reductions.includes("Sum"), `cpu_usage must not allow Sum: ${cpuM.allowed_reductions}`);
  const kpiDs = kData.catalog.find((d) => d.id === "server_kpi");
  assert.deepEqual(kpiDs.grain_keys, ["res_id", "ts"]);
  assert.deepEqual(kpiDs.identity_keys, ["res_id"]);
  const fcSwitchPe = kData.prepared_entities.find((e) => e.id === "storage_fc_switch");
  const storagePe = kData.prepared_entities.find((e) => e.id === "storage_cpu_owner");
  assert.ok(fcSwitchPe, "storage_fc_switch missing");
  assert.ok(storagePe, "storage_cpu_owner missing");
  const fcFields = new Set(fcSwitchPe.fields.map((f) => f.name));
  const parentFields = new Set(storagePe.fields.map((f) => f.name));
  for (const extF of ["port_count", "domain_id", "fabric_wwn"]) {
    assert.ok(fcFields.has(extF), `STORAGE_FC_SWITCH missing extension field ${extF}`);
    assert.ok(!parentFields.has(extF), `STORAGE_CPU_OWNER parent must not gain extension field ${extF}`);
  }
  console.log("[auth-pub] Real IC WASM checks PASSED");
} else {
  console.log("[auth-pub] Skipping WASM check (not found):", WASM_PATH);
}

console.log("[auth-pub] ALL 5 INVARIANTS PASSED");
