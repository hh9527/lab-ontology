// Emit certified public `.onto` view (suitable for Agent prompts and `info` slicing).
// Uses an mtime-cached WasmGC build (`dist/ontoc_cli.wasm`) via TeloraWasmGc.
//
// Usage:
//   node scripts/emit_public_onto.mjs --input <model.onto> [--out <pub.onto>]
//     [--max-enum-terms <n>] [--preview-enum-terms <n>] [--full-enums] [--with-labels] [--rebuild]

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const UMBRELLA = path.resolve(ROOT, "../..");
const DEFAULT_TELORA = path.resolve(ROOT, "../telora/target/release/telora");
const TELORA_BIN = process.env.TELORA_BIN || DEFAULT_TELORA;
const HOST_WASM_PATH = process.env.TELORA_HOST_WASM || path.join(UMBRELLA, "dist", "telora", "telora-host.wasm");
const DIST_DIR = path.join(ROOT, "dist");
const ONTOC_WASM = path.join(DIST_DIR, "ontoc_cli.wasm");

function parseArgs(argv) {
  const opts = {
    input: null,
    out: null,
    maxEnumTerms: 12,
    previewEnumTerms: 6,
    includeLabels: false,
    rebuild: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--input") opts.input = path.resolve(argv[++i]);
    else if (a === "--out") opts.out = path.resolve(argv[++i]);
    else if (a === "--max-enum-terms") opts.maxEnumTerms = Number(argv[++i]);
    else if (a === "--preview-enum-terms") opts.previewEnumTerms = Number(argv[++i]);
    else if (a === "--full-enums") opts.maxEnumTerms = 0;
    else if (a === "--with-labels") opts.includeLabels = true;
    else if (a === "--rebuild") opts.rebuild = true;
    else {
      console.error(`[emit_public_onto] Unknown argument: ${a}`);
      process.exit(1);
    }
  }
  if (!opts.input) {
    console.error("[emit_public_onto] Usage: node scripts/emit_public_onto.mjs --input <model.onto> [--out <pub.onto>] [--max-enum-terms <n>] [--preview-enum-terms <n>] [--full-enums] [--with-labels] [--rebuild]");
    process.exit(1);
  }
  return opts;
}

function newestMtimeMs(dir) {
  let max = 0;
  if (!fs.existsSync(dir)) return max;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const m = newestMtimeMs(full);
      if (m > max) max = m;
    } else if (entry.name.endsWith(".telora") || entry.name === "telora-crate.json") {
      const m = fs.statSync(full).mtimeMs;
      if (m > max) max = m;
    }
  }
  return max;
}

function needsRebuild(force) {
  if (force || !fs.existsSync(ONTOC_WASM)) return true;
  const wasmMtime = fs.statSync(ONTOC_WASM).mtimeMs;
  for (const crate of ["sql_ir", "onto", "ontoc"]) {
    if (newestMtimeMs(path.join(ROOT, crate, "src")) > wasmMtime) return true;
    const manifest = path.join(ROOT, crate, "telora-crate.json");
    if (fs.existsSync(manifest) && fs.statSync(manifest).mtimeMs > wasmMtime) return true;
  }
  return false;
}

function buildOntocWasm() {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const tmpWasm = path.join(DIST_DIR, `.ontoc_cli.${process.pid}.wasm`);
  const t0 = performance.now();
  try {
    execFileSync(
      TELORA_BIN,
      ["-C", path.join(ROOT, "ontoc"), "build", "ontoc/cli", "--request-fuel", "2000000", "--with-memory-limit", "256", "-o", tmpWasm],
      { stdio: "pipe" }
    );
    fs.renameSync(tmpWasm, ONTOC_WASM);
    const size = fs.statSync(ONTOC_WASM).size;
    console.error(`[emit_public_onto] Built ${ONTOC_WASM} (${(size / 1024 / 1024).toFixed(2)} MiB) in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  } catch (err) {
    if (fs.existsSync(tmpWasm)) fs.rmSync(tmpWasm, { force: true });
    if (err.stdout) process.stderr.write(err.stdout);
    if (err.stderr) process.stderr.write(err.stderr);
    throw err;
  }
}

const OPTS = parseArgs(process.argv.slice(2));
const ontoSrc = fs.readFileSync(OPTS.input, "utf8");
const sourceName = path.basename(OPTS.input);

if (needsRebuild(OPTS.rebuild)) {
  buildOntocWasm();
}

const { TeloraWasmGc } = await import(path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs"));
const rt = new TeloraWasmGc(fs.readFileSync(ONTOC_WASM), fs.readFileSync(HOST_WASM_PATH));

const tRun = performance.now();
const resp = rt.request("compile", {
  source_name: sourceName,
  target: "public_onto",
  source: ontoSrc,
  max_enum_terms: OPTS.maxEnumTerms,
  preview_enum_terms: OPTS.previewEnumTerms,
  include_labels: OPTS.includeLabels,
});
const elapsedMs = (performance.now() - tRun).toFixed(1);
const reply = resp.ok ?? resp;
if (!reply || reply.ok !== true || typeof reply.public_onto !== "string") {
  console.error("[emit_public_onto] ontoc WasmGC failed:", JSON.stringify(resp).slice(0, 1000));
  process.exit(1);
}

const pub = reply.public_onto;
if (OPTS.out) {
  fs.writeFileSync(OPTS.out, pub, "utf8");
} else {
  process.stdout.write(pub);
}

const lines = pub.split("\n").length - (pub.endsWith("\n") ? 1 : 0);
const bytes = Buffer.byteLength(pub, "utf8");
const approxTokens = Math.ceil(bytes / 4);
const traits = (pub.match(/^trait /gm) || []).length;
const datasets = (pub.match(/^dataset /gm) || []).length;
const domains = (pub.match(/^domain /gm) || []).length;
const terms = (pub.match(/^term /gm) || []).length;
console.error(
  `[emit_public_onto] ${sourceName}: ${elapsedMs}ms, lines=${lines}, bytes=${bytes}, ~tokens=${approxTokens}, traits=${traits}, datasets=${datasets}, terms=${terms}, domains=${domains}`
);
