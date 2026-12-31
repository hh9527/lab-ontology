// Review-10 Batch 3 verification suite:
//   #8: Localized has_nested_exists & slot_hints (past 64/32 pass-through stages) + top_per audit
//   #9: Authoritative bidirectional cardinalities (from_card / to_card) in ontoc manifest -> compile_model
//   #10: Dimensionless measure mounting & 3-state measure authorization (no bogus Avg fallback)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const LAB = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const UMBRELLA = path.resolve(LAB, "../..");
const RUNNER_WASM = path.join(LAB, "dist", "capability_runner.wasm");
const HOST_WASM = process.env.TELORA_HOST_WASM || path.join(UMBRELLA, "dist", "telora", "telora-host.wasm");
const COMPILE_MODEL = path.join(LAB, "scripts", "compile_model.mjs");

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

function compileTempModel(ontoSrc) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "onto-r10-b3-"));
  const ontoFile = path.join(dir, "model.onto");
  const outFile = path.join(dir, "generated.telora");
  fs.writeFileSync(ontoFile, ontoSrc);
  try {
    execFileSync(process.execPath, [COMPILE_MODEL, "--input", ontoFile, "--out", outFile], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const text = fs.readFileSync(outFile, "utf8");
    const contractMatch = text.match(/MODEL_CONTRACT: Value = publication::decode_json_val\("contract", ("(?:\\.|[^"\\])*")\)/);
    const knowledgeMatch = text.match(/MODEL_KNOWLEDGE_JSON: String = ("(?:\\.|[^"\\])*")/);
    const manifestMatch = text.match(/\/\/ MANIFEST_JSON:(\{.*\})$/m);
    assert.ok(contractMatch && knowledgeMatch && manifestMatch, "generated module missing contract/knowledge/manifest");
    return {
      contract: JSON.parse(JSON.parse(contractMatch[1])),
      knowledge: JSON.parse(JSON.parse(knowledgeMatch[1])),
      manifest: JSON.parse(manifestMatch[1]),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// =============================================================================
// #8: Localized has_nested_exists (>64 stages), slot_hints (>32 stages), top_per
// =============================================================================
{
  const onto = `
    ontology depot;
    dataset PARENT from "parent_tbl" {
      id: Text from "id";
      policy id(filter, group, sort);
      grp: Text from "grp";
      policy grp(filter, group, sort);
      grain(id);
    }
    dataset CHILD from "child_tbl" {
      id: Text from "id";
      policy id(filter, group, sort);
      parent_id: Text from "parent_id";
      policy parent_id(filter, group, sort);
      seq: Integer from "seq";
      policy seq(filter, group, sort);
      score: Real from "score" metric score_val allow(mean, sum, min, max);
      policy score(filter, group, sort);
      grain(id);
    }
    dataset LEAF from "leaf_tbl" {
      id: Text from "id";
      policy id(filter, group, sort);
      child_id: Text from "child_id";
      policy child_id(filter, group, sort);
      grain(id);
    }
    relation P_OF: CHILD.parent_id -> PARENT.id roles(parent, children);
    relation C_OF: LEAF.child_id -> CHILD.id roles(child, leaves);
  `;

  // 70 pass-through filter stages (exceeds old 64-layer & 32-layer budgets)
  const seventyConjuncts = Array.from({ length: 70 }, (_, i) => `c.id != "x${i}"`).join(" && ");
  const fortyGroupFilters = Array.from({ length: 40 }, (_, i) => `|> filter($.g != "x${i}")`).join("\n          ");

  const res = compileCases(onto, "Sqlite", [
    {
      file: "nested_exists_70.dari",
      source: `
        data lq = query! {
          from(depot::LEAF as l)
          |> project({ child_id: l.child_id })
        };
        data result = query! {
          from(depot::PARENT as p)
          |> filter(exists(p->children as c, exists(c.id, lq.child_id) && ${seventyConjuncts}))
          |> count()
        };
      `,
    },
    {
      file: "nested_edge_exists_alias.dari",
      source: `
        data result = query! {
          from(depot::PARENT as p)
          |> filter(exists(p->children as c, exists(c->leaves)))
          |> count()
        };
      `,
    },
    {
      file: "slot_hint_40.dari",
      source: `
        data result = query! {
          from(depot::CHILD as c)
          |> group_by({ g: c.parent_id })
          |> project({ g: $.g, n: count() })
          ${fortyGroupFilters}
          |> order_by(asc($.g))
          |> top(10)
        };
      `,
    },
    {
      file: "top_per_1_sum.dari",
      source: `
        data result = query! {
          from(depot::CHILD as c)
          |> top_per({ p: c.parent_id }, desc(c.seq), 1, asc(c.id))
          |> group_by({})
          |> project({ s: avg(c.score) })
          |> into_one()
        };
      `,
    },
    {
      file: "top_per_2_sum_reject.dari",
      source: `
        data result = query! {
          from(depot::CHILD as c)
          |> top_per({ p: c.parent_id }, desc(c.seq), 2, asc(c.id))
          |> group_by({})
          |> project({ s: avg(c.score) })
          |> into_one()
        };
      `,
    },
    {
      file: "top_per_nondet_reject.dari",
      source: `
        data result = query! {
          from(depot::CHILD as c)
          |> top_per({ p: c.parent_id }, desc(c.seq), 1)
          |> order_by(asc(c.id))
          |> top(10)
        };
      `,
    },
    {
      file: "top_per_float_part_reject.dari",
      source: `
        data result = query! {
          from(depot::CHILD as c)
          |> project({ id: c.id, seq: c.seq, fpart: c.score + 1.0 })
          |> top_per({ fp: $.fpart }, desc($.seq), 1, asc($.id))
          |> order_by(asc($.id))
          |> top(10)
        };
      `,
    },
  ]);

  // Nested exists past 70 pass-through stages must STILL be rejected!
  const ne = res.get("nested_exists_70.dari");
  assert.equal(Boolean(ne?.batch?.accepted), false, `nested exists past 70 pass-through filters must be rejected, got: ${JSON.stringify(ne)}`);
  const neDiags = getResultQuery(ne, "result")?.diagnostics ?? ne?.issues ?? [];
  assert.ok(
    neDiags.some((d) => String(d.code ?? "").includes("navigation-endpoint") || String(d.message ?? "").includes("nested exists")),
    `expected nested-exists diagnostic, got: ${JSON.stringify(neDiags)}`,
  );

  // Nested FilterEdgeExists must emit distinct _esub_<rel> aliases and execute accurately on SQLite!
  const nee = getResultQuery(res.get("nested_edge_exists_alias.dari"));
  assert.ok(nee?.result?.plan?.sql, `nested_edge_exists_alias failed: ${JSON.stringify(res.get("nested_edge_exists_alias.dari"))}`);
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE parent_tbl (id TEXT, grp TEXT);
    CREATE TABLE child_tbl (id TEXT, parent_id TEXT, seq INTEGER, score REAL);
    CREATE TABLE leaf_tbl (id TEXT, child_id TEXT);
    INSERT INTO parent_tbl VALUES ('p1', 'g'), ('p2', 'g');
    INSERT INTO child_tbl VALUES ('c1', 'p1', 1, 1.0), ('c2', 'p2', 1, 1.0);
    INSERT INTO leaf_tbl VALUES ('l1', 'c1');
  `);
  const neeCnt = Number(Object.values(db.prepare(nee.result.plan.sql).get())[0]);
  assert.equal(neeCnt, 1, `nested edge exists must return 1 (only p1 has child with leaf), got ${neeCnt}\nSQL: ${nee.result.plan.sql}`);

  // Synthetic count slot past 40 pass-through filters must keep Int logical type!
  const sh = getResultQuery(res.get("slot_hint_40.dari"));
  assert.ok(sh?.result?.plan?.columns, `slot_hint_40 failed: ${JSON.stringify(res.get("slot_hint_40.dari"))}`);
  const nCol = sh.result.plan.columns.find((c) => c.name === "n");
  assert.ok(nCol, "column 'n' must exist");
  assert.equal(nCol.logical, "Int", `count slot past 40 pass-through filters must remain Int, got ${JSON.stringify(nCol)}`);

  // top_per limit=1 preserves observations for sum; limit=2 drops observations (sum rejected)
  const tp1 = getResultQuery(res.get("top_per_1_sum.dari"));
  assert.ok(tp1?.result?.plan?.sql, `top_per limit=1 |> sum must succeed, got: ${JSON.stringify(res.get("top_per_1_sum.dari"))}`);

  const tp2 = res.get("top_per_2_sum_reject.dari");
  assert.equal(Boolean(tp2?.batch?.accepted), false, `top_per limit=2 |> sum must be rejected (observations dropped), got: ${JSON.stringify(tp2)}`);

  // top_per non-deterministic tie-break must be rejected
  const tpn = res.get("top_per_nondet_reject.dari");
  assert.equal(Boolean(tpn?.batch?.accepted), false, `top_per without tie-break must be rejected, got: ${JSON.stringify(tpn)}`);

  // top_per on derived Float partition expression must be rejected
  const tpf = res.get("top_per_float_part_reject.dari");
  assert.equal(Boolean(tpf?.batch?.accepted), false, `top_per on derived Float partition must be rejected, got: ${JSON.stringify(tpf)}`);

  console.log("[review10-b3] #8 (has_nested_exists >70, slot_hints >40, top_per) PASSED");
}

// =============================================================================
// #9 & #10: Authoritative bidirectional cardinalities & 3-state dimensionless measures
// =============================================================================
{
  const onto = `
    ontology pubr10;

    dataset A from "tbl_a" {
      id: Text from "id";
      policy id(filter, group, sort);
      b_id: Text from "b_id";
      policy b_id(filter, group, sort);
      dimless: Real from "dimless" metric ratio_idx allow(min, max);
      explicit_sum: Real from "exp_sum" metric total_cnt allow(sum);
      undeclared_m: Real from "raw_m" metric raw_metric;
      grain(id);
    }

    dataset B from "tbl_b" {
      id: Text from "id";
      policy id(filter, group, sort);
      tag: Text from "tag";
      policy tag(filter, group, sort);
      grain(id);
    }

    relation R_O2O: A.id -> B.id roles(b_one, a_one);
    relation R_M2O: A.b_id -> B.id roles(b_many, a_list);
    relation R_O2M: B.id -> A.b_id roles(a_of_b, b_owner);
    relation R_M2M: A.b_id -> B.tag roles(b_m2m, a_m2m);
  `;

  const pub = compileTempModel(onto);
  const relMap = new Map(pub.contract.relations.map((r) => [r.id.split("::").pop(), r]));

  assert.equal(relMap.get("R_O2O")?.fromCardinality, "Optional", `R_O2O fromCard mismatch: ${JSON.stringify(relMap.get("R_O2O"))}`);
  assert.equal(relMap.get("R_O2O")?.toCardinality, "One", `R_O2O toCard mismatch: ${JSON.stringify(relMap.get("R_O2O"))}`);
  assert.equal(relMap.get("R_M2O")?.fromCardinality, "Many0");
  assert.equal(relMap.get("R_M2O")?.toCardinality, "One");
  assert.equal(relMap.get("R_O2M")?.fromCardinality, "Optional", `R_O2M fromCard mismatch: ${JSON.stringify(relMap.get("R_O2M"))}`);
  assert.equal(relMap.get("R_O2M")?.toCardinality, "Many0", `R_O2M toCard mismatch: ${JSON.stringify(relMap.get("R_O2M"))}`);
  assert.equal(relMap.get("R_M2M")?.fromCardinality, "Many0");
  assert.equal(relMap.get("R_M2M")?.toCardinality, "Many0");

  // #10: dimensionless measure & 3-state allow_state without bogus Avg fallback
  const dsA = pub.contract.datasets.find((d) => d.id === "a");
  const mDimless = dsA.members.find((m) => m.symbol === "dimless");
  assert.ok(mDimless?.measure, `dimensionless measure must be mounted even without unit: ${JSON.stringify(mDimless)}`);
  assert.equal(mDimless.measure.quant, null);
  assert.equal(mDimless.measure.allow_state, "explicit");
  assert.deepEqual(mDimless.measure.calculations, ["min", "max"]);

  const kList = pub.knowledge.knowledge?.data?.prepared_entities ?? [];
  const kDsA = Array.isArray(kList) ? kList.find((d) => d.id === "a") : kList.a;
  const kMeasures = kDsA?.measures ?? [];
  const kById = new Map((Array.isArray(kMeasures) ? kMeasures : Object.entries(kMeasures).map(([id, v]) => ({ id, ...v }))).map((m) => [m.id, m]));

  const kDimless = kById.get("dimless");
  assert.ok(kDimless, `knowledge missing dimless measure; topKeys=${Object.keys(pub.knowledge)} keys=${[...kById.keys()]}`);
  assert.equal(kDimless.allow_state, "explicit");
  assert.notEqual(kDimless.aggregate, "Avg", `allow(min, max) must NOT fabricate Avg: ${JSON.stringify(kDimless)}`);

  const kUndec = kById.get("undeclared_m");
  assert.ok(kUndec, `knowledge missing undeclared_m measure`);
  assert.equal(kUndec.allow_state, "undeclared");
  assert.equal(kUndec.aggregate, null, `undeclared measure with empty reductions must NOT fabricate Avg: ${JSON.stringify(kUndec)}`);
  assert.deepEqual(kUndec.allowed_reductions, []);

  console.log("[review10-b3] #9 & #10 (bidirectional cardinalities & 3-state dimensionless measures) PASSED");
}

console.log("[review10-b3] ALL BATCH 3 CHECKS PASSED");
