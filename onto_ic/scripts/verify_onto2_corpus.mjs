// Verify dist/dari_ic.wasm against the full 297-file onto2 corpus:
//   - reference-editions/intent-223 (237 files)
//   - best-practice/narrow (10 files)
//   - dari-cases (50 files vs audit.tsv)
//
// Usage: node onto_ic/scripts/verify_onto2_corpus.mjs [path/to/dari_ic.wasm]

import fs from "node:fs";
import path from "node:path";

const LAB_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const UMBRELLA = path.resolve(LAB_ROOT, "../..");
const WASM_PATH = process.argv[2] ? path.resolve(process.argv[2]) : path.join(UMBRELLA, "dist", "dari_ic.wasm");
const HOST_WASM = process.env.TELORA_HOST_WASM || path.join(UMBRELLA, "dist", "telora", "telora-host.wasm");
const CORPUS = process.env.ONTO2_CORPUS || "/opt/userhome/h00629578/ws2/onto2/test-cases";

const { TeloraWasmGc } = await import(
  path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs")
);

const rt = new TeloraWasmGc(fs.readFileSync(WASM_PATH), fs.readFileSync(HOST_WASM));

function checkSource(src) {
  const res = rt.request("ontology/model", { method: "dari.queries", input: { source: src, dialect: "Sqlite" } });
  if (res.error) return { ok: false, reason: String(res.diagnostics?.[0]?.message ?? res.error) };
  const b = res.ok?.batch;
  const issues = [...(res.ok?.issues ?? []), ...(res.ok?.diagnostics ?? []), ...(b?.queries ?? []).flatMap((q) => q.diagnostics ?? [])];
  const ok = Boolean(b?.accepted) && issues.length === 0;
  return { ok, reason: ok ? "" : (issues[0]?.message ?? "unknown").split("\n")[0].slice(0, 120) };
}

// 1. intent-223 (237 files)
const intentDir = path.join(CORPUS, "reference-editions", "intent-223");
const casesLines = fs.readFileSync(path.join(intentDir, "cases.tsv"), "utf8").trim().split(/\r?\n/);
const header = casesLines[0].split("\t");
const qCol = header.indexOf("question") >= 0 ? header.indexOf("question") : header.indexOf("path") >= 0 ? header.indexOf("path") : 0;
const expCol = header.findIndex((h) => h.includes("expected") || h.includes("status") || h.includes("预期"));

let iPass = 0, iFail = 0, tp = 0, tn = 0, fp = 0, fn = 0;
const iMismatches = [];
const iReasons = new Map();
const intentFiles = fs.globSync(path.join(intentDir, "D[1-6]/*.dari")).sort();
const expMap = new Map();
if (expCol >= 0) {
  for (const line of casesLines.slice(1)) {
    const cols = line.split("\t");
    if (cols[qCol]) expMap.set(cols[qCol], cols[expCol]);
  }
}
for (const f of intentFiles) {
  const rel = path.relative(intentDir, f);
  const qid = path.basename(f, ".dari");
  const res = checkSource(fs.readFileSync(f, "utf8"));
  if (res.ok) iPass++;
  else {
    iFail++;
    const key = res.reason.replace(/:\s*[^\s]+$/, ": <X>").slice(0, 80);
    iReasons.set(key, (iReasons.get(key) ?? 0) + 1);
  }
  const exp = expMap.get(qid) ?? expMap.get(rel);
  if (exp) {
    const wantOk = /proved|pass|ok|放行|accept/i.test(exp);
    if (wantOk && res.ok) tp++;
    else if (!wantOk && !res.ok) tn++;
    else if (!wantOk && res.ok) { fp++; iMismatches.push(`FP ${rel}`); }
    else { fn++; iMismatches.push(`FN ${rel}: ${res.reason}`); }
  }
}
console.log(`[corpus] intent-223: total=${intentFiles.length} pass=${iPass} fail=${iFail}${expCol >= 0 ? ` (TP=${tp} TN=${tn} FP=${fp} FN=${fn})` : ""}`);
if (iReasons.size > 0) {
  console.log("  Top intent-223 failure reasons:");
  for (const [k, v] of [...iReasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
    console.log(`    ${String(v).padStart(3)}  ${k}`);
  }
}
if (iMismatches.length > 0) {
  console.log("  Sample mismatches:", iMismatches.slice(0, 10));
}

// 2. best-practice/narrow (10 files)
const narrowDir = path.join(CORPUS, "best-practice", "narrow");
const narrowFiles = fs.globSync(path.join(narrowDir, "*.dari")).sort();
let nPass = 0;
const nFails = [];
for (const f of narrowFiles) {
  const rel = path.basename(f);
  const res = checkSource(fs.readFileSync(f, "utf8"));
  if (res.ok) nPass++;
  else nFails.push(`${rel}: ${res.reason}`);
}
console.log(`[corpus] best-practice/narrow: ${nPass}/${narrowFiles.length} pass`);
for (const nf of nFails) console.log("  FAIL", nf);

// 3. dari-cases (50 files vs audit.tsv)
const dcDir = path.join(CORPUS, "dari-cases");
const auditLines = fs.readFileSync(path.join(dcDir, "audit.tsv"), "utf8").trim().split(/\r?\n/);
let dcTP = 0, dcTN = 0, dcFP = 0, dcFN = 0, dcUndec = 0;
const dcMismatches = [];
for (const line of auditLines.slice(1)) {
  const cols = line.split("\t");
  const rel = cols[0];
  const exp = cols[1];
  const full = path.join(dcDir, rel);
  if (!fs.existsSync(full)) continue;
  const res = checkSource(fs.readFileSync(full, "utf8"));
  if (exp === "成功" || exp === "放行") {
    if (res.ok) dcTP++;
    else { dcFN++; dcMismatches.push(`FN ${rel}: ${res.reason}`); }
  } else if (exp === "拒绝") {
    if (!res.ok) dcTN++;
    else { dcFP++; dcMismatches.push(`FP ${rel}`); }
  } else {
    dcUndec++;
  }
}
console.log(`[corpus] dari-cases: TP=${dcTP} TN=${dcTN} FP=${dcFP} FN=${dcFN} Undec=${dcUndec}`);
for (const dm of dcMismatches.slice(0, 15)) console.log("  MISMATCH", dm);
