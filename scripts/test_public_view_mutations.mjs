// Real Producer Mutation Tests for `ontoc/src/public_view.telora` (Review-102).
// Each mutant copies sql_ir/onto/ontoc into an isolated staging dir under dist/,
// applies a single targeted source mutation (asserting exact match count === 1),
// builds a throwaway ontoc_cli.wasm, runs monotonic soundness checks against it,
// and asserts the mutant is KILLED by its specific obligation check.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const LAB = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const UMBRELLA = path.resolve(LAB, "../..");
const TELORA_BIN = process.env.TELORA_BIN || path.join(UMBRELLA, "vendors", "telora", "target", "release", "telora");
const HOST_WASM_PATH = process.env.TELORA_HOST_WASM || path.join(UMBRELLA, "dist", "telora", "telora-host.wasm");
const DIST_DIR = path.join(LAB, "dist");
const BASELINE_WASM = path.join(DIST_DIR, "ontoc_cli.wasm");

const { TeloraWasmGc } = await import(
  path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs")
);

const ORACLE_A_ONTO = `
ontology rev_card;
dataset DEVICE = table "dev" { id: Text from "id"; grain(id); };
dataset SAMPLE = table "smp" { res_id: Text from "resId"; ts: Instant from "ts"; grain(res_id, ts); };
relation DEV_SAMPLES: DEVICE.id -> SAMPLE.res_id roles(samples, device);
`;

const ORACLE_B_ONTO = `
ontology priv_dim;
dataset ITEM = table "items" {
  _kind: Text from "kind";
  @filter @dimension(_kind) local_id: Text from "localId";
  grain(_kind, local_id);
};
`;

const ORACLE_C_ONTO = `
ontology overlap_via;
dataset A = table "ta" { id: Text from "id"; b1: Text from "b1"; b2: Text from "b2"; grain(id); };
dataset B = table "tb" { id: Text from "id"; grain(id); };
relation R1: A.b1 -> B.id roles(b1_ref, a1_refs);
relation R2: A.b2 -> B.id roles(b2_ref, a2_refs);
relation OVERLAP_B: via A -> B (R1) | (R2) roles(bs, as_back);
`;

const ORACLE_D_ONTO = `
ontology cond_req_scope;
trait Base { id: Text; grain(id); assert unique(id); }
trait IsManaged { ref_a: Text; ref_b: Text?; assert unique(ref_a, ref_b); }
dataset D1 = table "d1" { id: Text from "id"; sn: Text? from "sn"; grain(id); };
dataset D2 = table "d2" { id: Text from "id"; sn: Text? from "sn"; grain(id); };
dataset D3 = table "d3" { id: Text from "id"; grain(id); };
dataset ALL_D = unionset of Base { member D1; member D2; member D3; assert unique(id); };
impl Base for D1 { id = id; }
impl Base for D2 { id = id; }
impl Base for D3 { id = id; }
impl IsManaged for D1 { ref_a = id; ref_b = sn; }
dataset ALARM = table "al" { id: Text from "id"; dev_ref: Text? from "dref"; grain(id); };
relation MAIN_DEV: ALARM.dev_ref -> ALL_D[IsManaged].(ref_a, ref_b) optional roles(owner, alarms);
dataset ITEM = table "it" { id: Text from "id"; d_id: Text from "did"; grain(id); };
relation D1_IT: D1.id -> ITEM.d_id roles(it1, d1_it);
relation D2_IT: D2.id -> ITEM.d_id roles(it2, d2_it);
relation PARTIAL_VIA: via ALL_D -> ITEM (D1_IT) | (D2_IT) roles(items, owner);
`;

const ORACLE_E_ONTO = `
ontology subset_scope;
domain Kind { term Olt; term Onu; }
trait Dev { id: Text; grain(id); assert unique(id); }
dataset NET_DEV = table "nd" { id: Text from "id"; grain(id); };
dataset PON_DEVICE = table "pd" { id: Text from "id"; kind: Kind from "kind"; grain(id); };
dataset PON_OLT = subset PON_DEVICE where kind == Olt;
dataset ALL_DEV = unionset of Dev { member NET_DEV; member PON_DEVICE; assert unique(id); };
impl Dev for NET_DEV { id = id; }
impl Dev for PON_DEVICE { id = id; }
dataset ITEM = table "it" { id: Text from "id"; dev_id: Text from "dev_id"; grain(id); };
relation NET_IT: NET_DEV.id -> ITEM.dev_id roles(n_it, net_owner);
relation OLT_IT: PON_OLT.id -> ITEM.dev_id roles(o_it, olt_owner);
relation PARTIAL_DEV_IT: via ALL_DEV -> ITEM (NET_IT) | (OLT_IT) roles(items, owner);
`;

const ORACLE_F_ONTO = `
ontology branch_pairs_map;
trait D { id: Text; grain(id); assert unique(id); }
trait C { id: Text; grain(id); assert unique(id); }
dataset D0 = table "d0" { id: Text from "id"; grain(id); };
dataset D1 = table "d1" { id: Text from "id"; grain(id); };
dataset D2 = table "d2" { id: Text from "id"; grain(id); };
dataset D3 = table "d3" { id: Text from "id"; grain(id); };
dataset C0 = table "c0" { id: Text from "id"; pid: Text from "pid"; grain(id); };
dataset C1 = table "c1" { id: Text from "id"; pid: Text from "pid"; grain(id); };
dataset C2 = table "c2" { id: Text from "id"; pid: Text from "pid"; grain(id); };
dataset C3 = table "c3" { id: Text from "id"; pid: Text from "pid"; grain(id); };
dataset AD = unionset of D { member D0; member D1; member D2; member D3; assert unique(id); };
dataset AC = unionset of C { member C0; member C1; member C2; member C3; assert unique(id); };
impl D for D0 { id = id; }
impl D for D1 { id = id; }
impl D for D2 { id = id; }
impl D for D3 { id = id; }
impl C for C0 { id = id; }
impl C for C1 { id = id; }
impl C for C2 { id = id; }
impl C for C3 { id = id; }
relation R0: D0.id -> C0.pid roles(c0s, d0);
relation R1: D1.id -> C1.pid roles(c1s, d1);
relation R2: D2.id -> C2.pid roles(c2s, d2);
relation MEM: via AD -> AC (R0) | (R1) | (R2) roles(cs, owner);
`;

function emitPublic(rt, src) {
  const resp = rt.request("compile", {
    source_name: "oracle.onto",
    target: "public_onto",
    source: src,
    max_enum_terms: 12,
    preview_enum_terms: 6,
    include_labels: false,
  });
  const reply = resp.ok ?? resp;
  if (!reply || reply.ok !== true || typeof reply.public_onto !== "string") {
    throw new Error(`ontoc failed: ${JSON.stringify(resp).slice(0, 400)}`);
  }
  return reply.public_onto;
}

function runOracleChecks(wasmPath) {
  const rt = new TeloraWasmGc(fs.readFileSync(wasmPath), fs.readFileSync(HOST_WASM_PATH));
  const failures = [];

  const pubA = emitPublic(rt, ORACLE_A_ONTO);
  if (!pubA.includes("role device: DEVICE?;") || pubA.includes("role device: DEVICE;")) {
    failures.push(`ORACLE_A(rev_1_to_N): expected 'role device: DEVICE?;'`);
  }

  const pubB = emitPublic(rt, ORACLE_B_ONTO);
  if (pubB.includes("@dimension @orderable local_id:") || pubB.includes("@dimension local_id:") || !pubB.includes("@dimension(restricted)")) {
    failures.push(`ORACLE_B(private_dim_prereq): private prereq downgraded to bare @dimension`);
  }

  const pubC = emitPublic(rt, ORACLE_C_ONTO);
  if (!pubC.includes("role bs: B*;") || pubC.includes("role bs: B?;")) {
    failures.push(`ORACLE_C(overlap_via): expected 'role bs: B*;'`);
  }

  const pubD = emitPublic(rt, ORACLE_D_ONTO);
  if (!pubD.includes("@conditional(requires: IsManaged) role alarms: ALARM*;")) {
    failures.push(`ORACLE_D(requires_trait): expected '@conditional(requires: IsManaged) role alarms: ALARM*;'`);
  }
  if (!pubD.includes("@conditional(from: D1 | D2) role items: ITEM*;")) {
    failures.push(`ORACLE_D(from_scope): expected '@conditional(from: D1 | D2) role items: ITEM*;'`);
  }
  if (!pubD.includes("@conditional(to: D1 | D2) role owner: ALL_D*;")) {
    failures.push(`ORACLE_D(to_scope): expected '@conditional(to: D1 | D2) role owner: ALL_D*;'`);
  }

  const pubE = emitPublic(rt, ORACLE_E_ONTO);
  if (!pubE.includes("@conditional(from: NET_DEV | PON_OLT) role items: ITEM*;") || pubE.includes("from: NET_DEV | PON_DEVICE")) {
    failures.push(`ORACLE_E(subset_partial_scope): expected '@conditional(from: NET_DEV | PON_OLT) role items: ITEM*;'`);
  }

  const pubF = emitPublic(rt, ORACLE_F_ONTO);
  if (
    !pubF.includes("@conditional(map: D0 -> C0 | D1 -> C1 | D2 -> C2) role cs: AC*;") ||
    !pubF.includes("@conditional(map: C0 -> D0 | C1 -> D1 | C2 -> D2) role owner: AD?;")
  ) {
    failures.push(`ORACLE_F(branch_pairs_map): expected exact paired map: annotations`);
  }
  const rfResp = rt.request("compile", { source_name: "oracle.onto", target: "role_facts_json", source: ORACLE_F_ONTO });
  const rfReply = rfResp.ok ?? rfResp;
  const rfAll = rfReply?.role_facts ?? [];
  const adCs = rfAll.find((d) => d.dataset === "AD")?.roles?.find((r) => r.name === "cs");
  const pairLabel = (ep) => ep?.Arm ? ep.Arm.arm_name : (ep?.Dataset ?? String(ep));
  const pairStrs = (adCs?.branch_pairs ?? []).map((p) => `${pairLabel(p.from)}->${pairLabel(p.to)}`);
  if (pairStrs.length !== 3 || !pairStrs.includes("D0->C0") || !pairStrs.includes("D1->C1") || !pairStrs.includes("D2->C2") || pairStrs.includes("D0->C2")) {
    failures.push(`ORACLE_F(role_facts_json): expected 3 exact pairs, got ${JSON.stringify(pairStrs)}`);
  }

  return failures;
}

const MUTANTS = [
  {
    name: "rev_optional_to_one",
    file: "ontoc/src/public_view.telora",
    target:
      "                let (min_c, max_c) = if is_rev {\n" +
      "                    if card == table::CARD_ONE_TO_ONE || card == table::CARD_ONE_TO_MANY {\n" +
      "                        (0, 1)\n" +
      "                    } else {\n" +
      "                        (0, -1)\n" +
      "                    }",
    replacement:
      "                let (min_c, max_c) = if is_rev {\n" +
      "                    if card == table::CARD_ONE_TO_ONE || card == table::CARD_ONE_TO_MANY {\n" +
      "                        (if opt { 0 } else { 1 }, 1)\n" +
      "                    } else {\n" +
      "                        (0, -1)\n" +
      "                    }",
    expectSubstr: "ORACLE_A(rev_1_to_N)",
  },
  {
    name: "drop_private_dim_prereq",
    file: "ontoc/src/public_view.telora",
    target:
      "                if st.1 {\n" +
      "                    DimPub::Restricted(st.0)\n" +
      "                } else {\n" +
      "                    DimPub::Prereqs(st.0)\n" +
      "                }",
    replacement:
      "                if st.1 {\n" +
      "                    if array::length(st.0) == 0 { DimPub::Independent } else { DimPub::Prereqs(st.0) }\n" +
      "                } else {\n" +
      "                    DimPub::Prereqs(st.0)\n" +
      "                }",
    expectSubstr: "ORACLE_B(private_dim_prereq)",
  },
  {
    name: "overlap_via_branches_to_one",
    file: "ontoc/src/public_view.telora",
    target:
      "        let entries = array::map(branches, fn(br) { branch_entry_ds(m, br, outer_rev) });\n" +
      "        if array::any(entries, fn(e) { e < 0 }) {\n" +
      "            False\n" +
      "        } else {",
    replacement:
      "        let entries = array::map(branches, fn(br) { branch_entry_ds(m, br, outer_rev) });\n" +
      "        if array::length(entries) >= 0 {\n" +
      "            True\n" +
      "        } else {",
    expectSubstr: "ORACLE_C(overlap_via)",
  },
  {
    name: "drop_required_trait",
    file: "ontoc/src/public_view.telora",
    target:
      "                let req_trait = if is_rev && to_trait_id >= 0 && !uncond_has_trait {\n" +
      "                    let tnm = table::trait_name(m, to_trait_id);\n" +
      "                    if tnm != \"\" && !is_private_name(tnm) { tnm } else { \"\" }\n" +
      "                } else {\n" +
      "                    \"\"\n" +
      "                };",
    replacement:
      "                let req_trait = \"\";",
    expectSubstr: "ORACLE_D(requires_trait)",
  },
  {
    name: "conflate_subset_with_full_arm",
    file: "ontoc/src/public_view.telora",
    target:
      "                    let full_hit = array::any(candidate_dss, fn(cand) {\n" +
      "                        cand >= 0 && table::ds_is_or_sub(m, arm_ds, cand, md)\n" +
      "                    });",
    replacement:
      "                    let full_hit = array::any(candidate_dss, fn(cand) {\n" +
      "                        cand >= 0 && (table::ds_is_or_sub(m, arm_ds, cand, md) || table::ds_is_or_sub(m, cand, arm_ds, md))\n" +
      "                    });",
    expectSubstr: "ORACLE_E(subset_partial_scope)",
  },
  {
    name: "cartesian_branch_pairs",
    file: "ontoc/src/public_view.telora",
    target:
      "    let a2 = if s_from != \"\" && s_to != \"\" && array::length(rd.branch_pairs) > 0 {\n" +
      "        array::push(a1, `map: \\{format_branch_pairs(rd.branch_pairs)}`)\n" +
      "    } else {",
    replacement:
      "    let a2 = if False && s_from != \"\" && s_to != \"\" && array::length(rd.branch_pairs) > 0 {\n" +
      "        array::push(a1, `map: \\{format_branch_pairs(rd.branch_pairs)}`)\n" +
      "    } else {",
    expectSubstr: "ORACLE_F(branch_pairs_map)",
  },
];

function buildMutantWasm(mutant, stage) {
  for (const crate of ["sql_ir", "onto", "ontoc"]) {
    fs.cpSync(path.join(LAB, crate), path.join(stage, crate), { recursive: true });
    fs.rmSync(path.join(stage, crate, ".telora-cache"), { recursive: true, force: true });
  }
  fs.writeFileSync(
    path.join(stage, "telora-config.json"),
    JSON.stringify(
      {
        version: 1,
        members: ["sql_ir", "onto", "ontoc"],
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
  const targetPath = path.join(stage, mutant.file);
  const src = fs.readFileSync(targetPath, "utf8");
  const hits = src.split(mutant.target).length - 1;
  if (hits !== 1) {
    throw new Error(`mutation target matched ${hits} times (expected 1) in ${mutant.file}`);
  }
  fs.writeFileSync(targetPath, src.replace(mutant.target, mutant.replacement), "utf8");
  execFileSync(TELORA_BIN, ["-C", stage, "lock"], { stdio: "pipe" });
  const mutWasm = path.join(stage, "ontoc_cli_mut.wasm");
  execFileSync(
    TELORA_BIN,
    ["-C", path.join(stage, "ontoc"), "build", "ontoc/cli", "--request-fuel", "2000000", "--with-memory-limit", "256", "-o", mutWasm],
    { stdio: "pipe" }
  );
  return mutWasm;
}

console.log("Public View Producer Mutation Tests (Review-102)");

// Ensure baseline wasm is up to date
execFileSync(process.execPath, [path.join(LAB, "scripts", "emit_public_onto.mjs"), "--input", path.join(LAB, "onto_ic", "ic.onto"), "--out", path.join(DIST_DIR, ".baseline-check.onto")], { stdio: "pipe" });
fs.rmSync(path.join(DIST_DIR, ".baseline-check.onto"), { force: true });

const baseFails = runOracleChecks(BASELINE_WASM);
if (baseFails.length > 0) {
  console.error(`[FAIL] baseline failed oracle checks: ${baseFails.join("; ")}`);
  process.exit(1);
}
console.log("  [PASS] baseline passed all 4 monotonic soundness checks");

fs.mkdirSync(DIST_DIR, { recursive: true });
let notKilled = 0;
for (const mutant of MUTANTS) {
  const stage = fs.mkdtempSync(path.join(DIST_DIR, `.pub-mut-${mutant.name}-`));
  const t0 = performance.now();
  try {
    const mutWasm = buildMutantWasm(mutant, stage);
    const fails = runOracleChecks(mutWasm);
    const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
    const matched = fails.find((f) => f.includes(mutant.expectSubstr));
    if (matched) {
      console.log(`  [KILLED] ${mutant.name} (${elapsed}s): ${matched}`);
    } else {
      notKilled++;
      console.log(`  [SURVIVED] ${mutant.name} (${elapsed}s): fails=${JSON.stringify(fails)}`);
    }
  } catch (err) {
    notKilled++;
    const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
    console.log(`  [FAILED] ${mutant.name} (${elapsed}s): BUILD/HARNESS ERROR: ${err.message}`);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

if (notKilled > 0) {
  console.error(`[public-view-mut] ${notKilled}/${MUTANTS.length} mutants NOT properly killed`);
  process.exit(1);
}
console.log(`[public-view-mut] ALL ${MUTANTS.length}/${MUTANTS.length} PUBLIC VIEW MUTANTS KILLED!`);
