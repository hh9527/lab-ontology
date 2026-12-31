// End-to-end verification of `dist/ontology_ic_onto.wasm` against REAL @local/dari-model
// and dsh-plugin-dari knowledge discovery tools (contract, knowledge, RetrievalIndex,
// closed references, concepts, infoContracts, routes, search, resolve_navigation).
//
// Usage: node scripts/verify_knowledge_and_contract.mjs [path/to/ontology_ic_onto.wasm]

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const UMBRELLA = path.resolve(ROOT, "../../..");
const DEFAULT_WASM = path.join(UMBRELLA, "dist", "ontology_ic_onto.wasm");
const WASM_PATH = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_WASM;
const HOST_WASM = process.env.TELORA_HOST_WASM || path.join(UMBRELLA, "dist", "telora", "telora-host.wasm");

const dariModel = await import(path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "index.ts"));
const { TeloraWasmGc } = await import(path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs"));

const {
  fetchWasmGcKnowledge,
  buildRetrievalIndex,
  resolveFact,
  datasetCatalog,
  typeCatalog,
  relationCatalog,
  unitCatalog,
  discoverConcepts,
  readPoints,
  infoContracts,
  routesByDatasetSymbol,
  searchPoints,
  renderVocabularyHints,
  renderWholeVocabulary,
} = dariModel;

const wasmBytes = fs.readFileSync(WASM_PATH);
const hostBytes = fs.readFileSync(HOST_WASM);
const sha = createHash("sha256").update(wasmBytes).digest("hex");
console.log(`[verify] WASM: ${WASM_PATH} (${wasmBytes.length} B = ${(wasmBytes.length / 1024 / 1024).toFixed(2)} MiB)`);

// 1. fetchWasmGcKnowledge
const tFetch = performance.now();
const payload = await fetchWasmGcKnowledge(WASM_PATH);
const fetchMs = (performance.now() - tFetch).toFixed(1);
assert.ok(payload && payload.knowledge && payload.contractModel, "fetchWasmGcKnowledge must return knowledge and contractModel");
const cm = payload.contractModel;
assert.ok(Object.keys(cm.datasets).length > 30, `expected >30 contract datasets, got ${Object.keys(cm.datasets).length}`);
assert.ok(Object.keys(cm.relations ?? {}).length > 50, `expected >50 contract relations, got ${Object.keys(cm.relations ?? {}).length}`);
assert.ok(Object.keys(cm.types ?? {}).length > 30, `expected >30 contract types, got ${Object.keys(cm.types ?? {}).length}`);
console.log(
  `[verify] fetchWasmGcKnowledge OK (${fetchMs}ms): datasets=${Object.keys(cm.datasets).length}, relations=${Object.keys(cm.relations ?? {}).length}, types=${Object.keys(cm.types ?? {}).length}, unions=${cm.abstractDatasetUnions?.size ?? 0}, subsets=${cm.virtualSubDatasets?.size ?? 0}`
);

// 2. buildRetrievalIndex
const tIdx = performance.now();
const index = await buildRetrievalIndex(
  {
    publishedKnowledge: payload.knowledge,
    polymorphicReferences: payload.polymorphic_references,
    abstractDatasetUnions: payload.abstract_dataset_unions,
    virtualSubDatasets: payload.virtual_subdatasets,
    relationPaths: payload.relation_paths,
    contractModel: payload.contractModel,
    settings: { domain: "ic", model: WASM_PATH, requestTimeoutMs: 30000 },
    runner: null,
  },
  sha,
  (msg) => console.log(msg)
);
const idxMs = (performance.now() - tIdx).toFixed(1);
assert.ok(index.keys.size > 100, `expected >100 knowledge facts, got ${index.keys.size}`);
console.log(
  `[verify] buildRetrievalIndex OK (${idxMs}ms): facts=${index.keys.size}, terms=${index.terms.length}, links=${index.links.length}`
);

// 3. Closed-reference integrity check (matching dsh-plugin-dari/scripts/knowledge-snapshot.ts)
assert.ok(!Object.hasOwn(index.knowledge, "guide"), "knowledge must not carry guide");
for (const item of index.knowledge.items) {
  const fact = resolveFact(index.knowledge, item.key);
  assert.ok(fact, `unresolved item fact: ${item.key}`);
  assert.ok(!Object.hasOwn(fact, "description"), `fact must not leak description: ${item.key}`);
  for (const [role, value] of Object.entries(fact)) {
    if (
      ["datasets", "types", "relations", "fields", "dimensions", "measures", "values", "time_roles", "business_links"].includes(role) &&
      Array.isArray(value)
    ) {
      for (const ref of value) {
        assert.ok(resolveFact(index.knowledge, String(ref)), `unresolved ${role} ref ${ref} from ${item.key}`);
      }
    }
    if (["related", "traversable", "referenced_by"].includes(role) && value && typeof value === "object") {
      for (const refs of Object.values(value)) {
        if (Array.isArray(refs)) {
          for (const ref of refs) {
            assert.ok(resolveFact(index.knowledge, String(ref)), `unresolved ${role} ref ${ref} from ${item.key}`);
          }
        }
      }
    }
  }
}
console.log(`[verify] Closed-reference integrity OK (${index.knowledge.items.length} items checked)`);

// 4. Real dsh-plugin-dari knowledge discovery calls (exact guided-tools.ts signatures)
const graph = index.knowledge;
const dsIds = Object.keys(graph.datasets);
const tyIds = Object.keys(graph.types);
const relIds = Object.keys(graph.relations);
const { semanticId, encodePart } = dariModel;
const catalogPoints = [
  ...dsIds.map((dataset) => ({ id: semanticId("datasets/" + encodePart(dataset)), kind: "Dataset", dataset })),
  ...tyIds.map((t) => {
    const key = semanticId("types/" + encodePart(t));
    const canonical = index.canonicalTypeIds?.get(key);
    return { id: key, kind: "Type", type: canonical ? "types/" + encodePart(canonical) : key };
  }),
  ...relIds.map((relation) => ({ id: semanticId("relations/" + encodePart(relation)), kind: "Relation", relation })),
];
const contracts = infoContracts(index.contractModel, catalogPoints);
const dsCat = datasetCatalog(graph, "ic", contracts);
const tyCat = typeCatalog(graph, "ic", contracts);
const relCat = relationCatalog(graph, "ic", contracts);
const unitCat = unitCatalog("ic");
assert.ok(dsCat && dsCat.includes("NETWORK_DEVICE"), "datasetCatalog must list NETWORK_DEVICE");
assert.ok(tyCat && tyCat.length > 1000, `typeCatalog expected >1000B listing enum types, got ${tyCat?.length}`);
assert.ok(relCat && relCat.length > 0, "relationCatalog must be non-empty");
assert.ok(unitCat && unitCat.includes("Watts"), "unitCatalog must list Watts");

const concepts = discoverConcepts(graph, {
  queries: [
    { entity: "NETWORK_DEVICE", member: ["ip_address"] },
    { entity: "CURRENT_ALARM" },
    { entity: "SITE" },
    { entity: "PHYSICAL_LINK" },
    { entity: "网络设备" },
    { entity: "告警" },
    { entity: "站点" },
  ],
});
assert.ok(concepts && Array.isArray(concepts.queries) && concepts.queries.length === 7, "discoverConcepts must return 7 query results");
for (const q of concepts.queries) {
  const hits = (q.datasets?.length ?? 0) + (q.results?.length ?? 0);
  if (["NETWORK_DEVICE", "CURRENT_ALARM", "SITE", "PHYSICAL_LINK"].includes(q.query.entity)) {
    assert.ok(hits > 0, `discoverConcepts expected direct hits for ${q.query.entity}, got ${JSON.stringify(q).slice(0, 400)}`);
  }
}
console.log(`[verify] discoverConcepts hits: ${concepts.queries.map((q) => `${q.query.entity}=ds:${q.datasets.length}/res:${q.results.length}/near:${q.nearCandidates?.length ?? 0}`).join(", ")}`);

const sampleIds = ["datasets/network_device", "datasets/site", "datasets/current_alarm"].map(semanticId);
const pts = readPoints(graph, { ids: sampleIds });
assert.ok(pts && Array.isArray(pts.items) && pts.items.length === 3, `readPoints must return 3 core datasets, got ${pts?.items?.length}`);
const icInfo = infoContracts(index.contractModel, pts.items);
assert.ok(icInfo && Object.keys(icInfo).length >= 3, "infoContracts must return contract metadata for 3 datasets");

const route1 = await routesByDatasetSymbol(graph, { from: "ic::NETWORK_DEVICE", to: "ic::SITE" }, async (p) => infoContracts(index.contractModel, p), index.contractModel);
assert.ok(route1 && (route1.data?.paths?.length ?? 0) > 0, `routesByDatasetSymbol NETWORK_DEVICE -> SITE must return routes, got ${JSON.stringify(route1).slice(0, 400)}`);
const route2 = await routesByDatasetSymbol(graph, { from: "ic::CURRENT_ALARM", to: "ic::SITE" }, async (p) => infoContracts(index.contractModel, p), index.contractModel);
assert.ok(route2 && (route2.data?.paths?.length ?? 0) > 0, `routesByDatasetSymbol CURRENT_ALARM -> SITE must return routes, got ${JSON.stringify(route2).slice(0, 400)}`);

const searchRes = searchPoints(graph, { q: ["site"], scope: ["datasets"] });
assert.ok(searchRes, "searchPoints must succeed");

const vocabHints = renderVocabularyHints(index);
const wholeVocab = renderWholeVocabulary(index);
assert.ok(typeof vocabHints === "string" && typeof wholeVocab === "string" && wholeVocab.length > 50, "vocab renderers must succeed");

const r1Count = route1.data?.paths?.length ?? 0;
const r2Count = route2.data?.paths?.length ?? 0;
console.log(
  `[verify] Knowledge discovery OK:\n` +
  `  datasetCatalog=${dsCat.length}B typeCatalog=${tyCat.length}B relationCatalog=${relCat.length}B unitCatalog=${unitCat.length}B\n` +
  `  routes(NETWORK_DEVICE->SITE)=${r1Count} routes(CURRENT_ALARM->SITE)=${r2Count}`
);

// 5. Direct WasmGC resolve_navigation RPC
const runtime = new TeloraWasmGc(wasmBytes, hostBytes);
const navResp = runtime.request("ontology/model", {
  method: "resolve_navigation",
  input: { anchors: ["network_device"], role: "site" },
});
assert.ok(navResp && !navResp.error, `resolve_navigation error: ${JSON.stringify(navResp?.diagnostics ?? navResp)}`);
assert.ok(Array.isArray(navResp.ok) && navResp.ok.length >= 1, `expected >=1 nav edge for network_device.site, got ${JSON.stringify(navResp.ok)}`);
assert.equal(navResp.ok[0].peer, "site");
assert.equal(navResp.ok[0].forward, true);

console.log(
  `[verify] ALL CHECKS PASSED!\n` +
  `  WASM size: ${wasmBytes.length} B (${(wasmBytes.length / 1024 / 1024).toFixed(2)} MiB)\n` +
  `  fetchWasmGcKnowledge: ${fetchMs}ms | buildRetrievalIndex: ${idxMs}ms\n` +
  `  datasets=${Object.keys(cm.datasets).length} facts=${index.keys.size} terms=${index.terms.length}\n` +
  `  unions=${cm.abstractDatasetUnions?.size ?? 0} subsets=${cm.virtualSubDatasets?.size ?? 0} poly_refs=${payload.polymorphic_references?.length ?? 0} rel_paths=${payload.relation_paths?.length ?? 0}\n` +
  `  resolve_navigation(network_device.site): ${JSON.stringify(navResp.ok)}`
);
