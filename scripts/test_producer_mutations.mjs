// Real producer-level mutation testing for oracle_entrypoint_equiv.mjs.
//
// Stages an isolated copy of sql_ir/onto/ontoc/daric under dist/.mut-*,
// applies a single targeted .telora source mutation (asserting exact match count === 1),
// builds a throwaway capability_runner.wasm, runs oracle_entrypoint_equiv.mjs against it,
// and asserts the oracle fails with the expected diagnostic (never a build failure).
// The live workspace and production WASM artifacts are never modified.
//
// Usage:
//   node vendors/lab-ontology/scripts/test_producer_mutations.mjs

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const LAB_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const UMBRELLA = path.resolve(LAB_ROOT, "../..");
const TELORA_BIN = process.env.TELORA_BIN || path.join(UMBRELLA, "vendors", "telora", "target", "release", "telora");
const DIST_DIR = path.join(LAB_ROOT, "dist");
const ORACLE_SCRIPT = path.join(LAB_ROOT, "scripts", "oracle_entrypoint_equiv.mjs");

// Extract CAP_RUNNER_LIB verbatim from run_capability_cases.mjs to avoid duplication.
function loadCapRunnerLib() {
  const src = fs.readFileSync(path.join(LAB_ROOT, "scripts", "run_capability_cases.mjs"), "utf8");
  const start = src.indexOf("const CAP_RUNNER_LIB = `");
  assert.ok(start >= 0, "CAP_RUNNER_LIB not found in run_capability_cases.mjs");
  const bodyStart = start + "const CAP_RUNNER_LIB = `".length;
  const end = src.indexOf("\n`;", bodyStart);
  assert.ok(end > bodyStart, "CAP_RUNNER_LIB closing backtick not found");
  const raw = src.slice(bodyStart, end);
  // Evaluate JS template literal escapes (\` and \\) safely via JSON/replace.
  return raw.replace(/\\`/g, "`").replace(/\\\\/g, "\\");
}

const CAP_RUNNER_LIB = loadCapRunnerLib();

const MUTANTS = [
  {
    name: "missed_subset_guard",
    file: "onto/src/proof.telora",
    target: "let next_arm_subsets = array::filter(kept_entries, fn(e) { array::length(e.1) > 0 });",
    replacement: "let next_arm_subsets = [].ty!(Array((Int, Array(Int))));",
    expectSubstrs: ["eo2/all_req_const", "missing=[2] extra=[4]"],
  },
  {
    name: "missed_impl_guard",
    file: "onto/src/proof.telora",
    target: "let arm_guards = arm_guards_for(next_arm_guards, arm_idx);",
    replacement: "let arm_guards = [].ty!(Array(Int));",
    expectSubstrs: ["eo2/all_direct_guard_rows", 'extra=["n2",20],["n3",30]'],
  },
  {
    name: "ref_only_key_upgrade",
    file: "onto/src/proof.telora",
    target:
      "unique_keys: dsf.unique_keys,\n" +
      "                        fds: dsf.fds,\n" +
      "                        visible_slots: dsf.vis_slots,\n" +
      "                        root_key_slots: dsf.key_slots,\n" +
      "                        order_slots: [].ty!(Array(Int)),\n" +
      "                        active_traits: next_active_traits,\n" +
      "                        alias_ds: [arm_ds],\n" +
      "                        alias_mult: f.alias_mult,\n" +
      "                        nullable_slots: dsf.nullable_slots,\n" +
      "                        known_null_slots: [].ty!(Array(Int)),\n" +
      "                        fixed_slots: [].ty!(Array(Int)),\n" +
      "                        slot_caps: dsf.slot_caps,\n" +
      "                        slot_stats: dsf.slot_stats,\n" +
      "                        join_masks: [].ty!(Array(join_null::Mask)),\n" +
      "                        pred_domains: [].ty!(Array(pred::DomainFact)),\n" +
      "                        pred_equal: [].ty!(Array(pred::ValuePair)),\n" +
      "                        pred_different: [].ty!(Array(pred::ValuePair)),\n" +
      "                        bounds: bounds::UNBOUNDED,\n" +
      "                        observations: dsf.observations,\n" +
      "                        ordered_total: False,\n" +
      "                        order_tie_slots: [].ty!(Array(Int)),\n" +
      "                        active_arms: Some([0]),\n" +
      "                        sort_certs: [].ty!(Array((Int, order::OrderCert))),\n" +
      "                        private_slots: dsf.priv_slots,\n" +
      "                        reference_only_keys: dsf.ref_only_keys,",
    replacement:
      "unique_keys: array::concat([dsf.unique_keys, dsf.ref_only_keys]),\n" +
      "                        fds: dsf.fds,\n" +
      "                        visible_slots: dsf.vis_slots,\n" +
      "                        root_key_slots: dsf.key_slots,\n" +
      "                        order_slots: [].ty!(Array(Int)),\n" +
      "                        active_traits: next_active_traits,\n" +
      "                        alias_ds: [arm_ds],\n" +
      "                        alias_mult: f.alias_mult,\n" +
      "                        nullable_slots: dsf.nullable_slots,\n" +
      "                        known_null_slots: [].ty!(Array(Int)),\n" +
      "                        fixed_slots: [].ty!(Array(Int)),\n" +
      "                        slot_caps: dsf.slot_caps,\n" +
      "                        slot_stats: dsf.slot_stats,\n" +
      "                        join_masks: [].ty!(Array(join_null::Mask)),\n" +
      "                        pred_domains: [].ty!(Array(pred::DomainFact)),\n" +
      "                        pred_equal: [].ty!(Array(pred::ValuePair)),\n" +
      "                        pred_different: [].ty!(Array(pred::ValuePair)),\n" +
      "                        bounds: bounds::UNBOUNDED,\n" +
      "                        observations: dsf.observations,\n" +
      "                        ordered_total: False,\n" +
      "                        order_tie_slots: [].ty!(Array(Int)),\n" +
      "                        active_arms: Some([0]),\n" +
      "                        sort_certs: [].ty!(Array((Int, order::OrderCert))),\n" +
      "                        private_slots: dsf.priv_slots,\n" +
      "                        reference_only_keys: [].ty!(Array(Array(Int))),",
    expectSubstrs: ["eo1/REF_ONLY_DS vs REF_ONLY_U|>RefOnlyT", "forbidden='ref_code'"],
  },
  {
    name: "collapse_dropped_col",
    file: "onto/src/proof.telora",
    target: "rebind_optional_traits_after_collapse(col_pair.0, col_pair.1, f.optional_traits, next_active_traits)",
    replacement: "Ok(col_pair)",
    expectSubstrs: ["eo3/present ?IsManaged + NetOnly", "opt-first rejected"],
  },
  {
    name: "first_impl_misuse",
    file: "onto/src/proof.telora",
    target: "acc.3 & ccap,",
    replacement: "acc.3,",
    expectSubstrs: ["eo4/filter_val", "declaration-order changed authorization"],
  },
  {
    name: "using_degraded_to_null",
    file: "onto/src/sql.telora",
    target: 'table::TraitFieldMap::Using(up) => sql_ast::rewrite_expr_alias(sql_ast::rewrite_expr_alias(up.1, "$a", src_alias), "$alias", src_alias),',
    replacement: "table::TraitFieldMap::Using(_) => sql_ast::lit_null(),",
    expectSubstrs: ["eo5/DS_B|>narrow(TypedT)", 'missing=["b1","KB","G"]'],
  },
];

function applySingleMutation(filePath, target, replacement) {
  const src = fs.readFileSync(filePath, "utf8");
  const idx = src.indexOf(target);
  assert.ok(idx >= 0, `mutation target not found in ${filePath}: ${target.slice(0, 80)}`);
  assert.equal(src.indexOf(target, idx + 1), -1, `mutation target matched more than once in ${filePath}`);
  fs.writeFileSync(filePath, src.slice(0, idx) + replacement + src.slice(idx + target.length));
}

function runMutant(mut) {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const stage = fs.mkdtempSync(path.join(DIST_DIR, `.mut-${mut.name}-`));
  const t0 = performance.now();
  try {
    for (const crate of ["sql_ir", "onto", "ontoc", "daric"]) {
      fs.cpSync(path.join(LAB_ROOT, crate), path.join(stage, crate), { recursive: true });
      fs.rmSync(path.join(stage, crate, ".telora-cache"), { recursive: true, force: true });
    }
    const mutPath = path.join(stage, mut.file);
    applySingleMutation(mutPath, mut.target, mut.replacement);

    const runnerDir = path.join(stage, "cap_runner");
    fs.mkdirSync(path.join(runnerDir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(runnerDir, "telora-crate.json"),
      JSON.stringify({ name: "cap_runner", dependencies: ["sql_ir", "onto", "ontoc", "daric"] }, null, 2)
    );
    fs.writeFileSync(path.join(runnerDir, "src", "lib.telora"), CAP_RUNNER_LIB);
    fs.writeFileSync(
      path.join(stage, "telora-config.json"),
      JSON.stringify(
        {
          version: 1,
          members: ["sql_ir", "onto", "ontoc", "daric", "cap_runner"],
          runtime: {
            buildtimeFuel: 2000000,
            buildtimeMemoryLimit: 256,
            initializationFuel: 2000000,
            requestFuel: 2000000,
            memoryLimit: 256,
          },
        },
        null,
        2
      )
    );

    execFileSync(TELORA_BIN, ["-C", stage, "lock"], { stdio: "pipe" });
    const mutWasm = path.join(stage, "mut_cap_runner.wasm");
    execFileSync(TELORA_BIN, ["-C", runnerDir, "build", "cap_runner", "-o", mutWasm], { stdio: "pipe" });

    const run = spawnSync(process.execPath, [ORACLE_SCRIPT], {
      env: { ...process.env, CAP_RUNNER_WASM: mutWasm },
      encoding: "utf8",
    });
    const combined = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
    const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
    const hitAll = mut.expectSubstrs.every((s) => combined.includes(s));
    const failLine =
      combined
        .split("\n")
        .find((ln) => ln.includes("FAIL:") && mut.expectSubstrs.some((s) => ln.includes(s))) ??
      combined.split("\n").find((ln) => ln.includes("FAIL:")) ??
      "(no FAIL line)";
    if (run.status === 0) {
      return { name: mut.name, killed: false, elapsed, detail: "SURVIVED (oracle exited 0)" };
    }
    if (!hitAll) {
      return {
        name: mut.name,
        killed: false,
        elapsed,
        detail: `WRONG FAILURE (missing ${JSON.stringify(mut.expectSubstrs)}): ${combined.trim().slice(-400)}`,
      };
    }
    return { name: mut.name, killed: true, elapsed, detail: failLine.trim() };
  } catch (err) {
    const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
    const msg = `${err?.stderr?.toString() ?? ""}\n${err?.message ?? String(err)}`.trim().slice(-400);
    return { name: mut.name, killed: false, elapsed, detail: `BUILD/HARNESS ERROR: ${msg}` };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

console.log("Real Producer Mutation Tests (isolated .telora WASM builds)");
let failed = 0;
for (const mut of MUTANTS) {
  const r = runMutant(mut);
  console.log(`  [${r.killed ? "KILLED" : "FAILED"}] ${r.name} (${r.elapsed}s): ${r.detail}`);
  if (!r.killed) failed++;
}
if (failed > 0) {
  console.error(`[producer-mut] ${failed}/${MUTANTS.length} mutants NOT properly killed`);
  process.exit(1);
}
console.log(`[producer-mut] ALL ${MUTANTS.length}/${MUTANTS.length} REAL PRODUCER MUTANTS KILLED!`);
