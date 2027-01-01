// Small-scope exhaustive SQL optimizer equivalence oracle runner.
// Differentially executes unoptimized reference SQL vs REAL onto::sql_ast / onto::sql
// optimized SQL across 4 adversarial SQLite in-memory databases.
//
// Usage:
//   node scripts/oracle_sql_optimizer.mjs [--rebuild] [--verbose]

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";

const LAB_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const UMBRELLA = path.resolve(LAB_ROOT, "../..");
const TELORA_BIN = process.env.TELORA_BIN || path.join(UMBRELLA, "vendors", "telora", "target", "release", "telora");
const HOST_WASM = process.env.TELORA_HOST_WASM || path.join(UMBRELLA, "dist", "telora", "telora-host.wasm");
const ORACLE_SRC = path.join(LAB_ROOT, "scripts", "sql_opt_oracle", "lib.telora");
const DIST_DIR = path.join(LAB_ROOT, "dist");
const ORACLE_WASM = path.join(DIST_DIR, "sql_opt_oracle_runner.wasm");

const args = new Set(process.argv.slice(2));
const forceRebuild = args.has("--rebuild");
const verbose = args.has("--verbose");

function newestMtimeMs(dir) {
  let latest = 0;
  if (!fs.existsSync(dir)) return latest;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) latest = Math.max(latest, newestMtimeMs(full));
    else if (ent.name.endsWith(".telora") || ent.name === "telora-crate.json") {
      latest = Math.max(latest, fs.statSync(full).mtimeMs);
    }
  }
  return latest;
}

function needsRebuild() {
  if (forceRebuild || !fs.existsSync(ORACLE_WASM)) return true;
  const t = fs.statSync(ORACLE_WASM).mtimeMs;
  if (fs.statSync(ORACLE_SRC).mtimeMs > t) return true;
  for (const crate of ["sql_ir", "onto"]) {
    if (newestMtimeMs(path.join(LAB_ROOT, crate, "src")) > t) return true;
  }
  return false;
}

function buildOracleWasm() {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const stage = fs.mkdtempSync(path.join(DIST_DIR, ".sql-opt-oracle-"));
  const t0 = performance.now();
  try {
    for (const crate of ["sql_ir", "onto"]) {
      fs.cpSync(path.join(LAB_ROOT, crate), path.join(stage, crate), { recursive: true });
      fs.rmSync(path.join(stage, crate, ".telora-cache"), { recursive: true, force: true });
    }
    const oDir = path.join(stage, "sql_opt_oracle");
    fs.mkdirSync(path.join(oDir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(oDir, "telora-crate.json"),
      JSON.stringify({ name: "sql_opt_oracle", dependencies: ["sql_ir", "onto"] }, null, 2)
    );
    fs.copyFileSync(ORACLE_SRC, path.join(oDir, "src", "lib.telora"));
    fs.writeFileSync(
      path.join(stage, "telora-config.json"),
      JSON.stringify(
        {
          version: 1,
          members: ["sql_ir", "onto", "sql_opt_oracle"],
          runtime: {
            buildtimeFuel: 20000000,
            buildtimeMemoryLimit: 256,
            initializationFuel: 20000000,
            requestFuel: 20000000,
            memoryLimit: 256,
          },
        },
        null,
        2
      )
    );
    execFileSync(TELORA_BIN, ["-C", stage, "lock"], { stdio: "pipe" });
    const stagedWasm = path.join(stage, "sql_opt_oracle_runner.wasm");
    execFileSync(TELORA_BIN, ["-C", oDir, "build", "sql_opt_oracle", "-o", stagedWasm], { stdio: "pipe" });
    fs.renameSync(stagedWasm, ORACLE_WASM);
    const sz = fs.statSync(ORACLE_WASM).size;
    console.error(`[oracle] Built ${ORACLE_WASM} (${(sz / 1024 / 1024).toFixed(2)} MiB) in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  } catch (err) {
    if (err.stdout) process.stderr.write(err.stdout);
    if (err.stderr) process.stderr.write(err.stderr);
    throw err;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function makeDb(name, rowsA, rowsB, dimRows = [], parentRows = [], fanRows = []) {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE t_a (city TEXT, seq INTEGER, grp TEXT, val INTEGER);
    CREATE TABLE t_b (city TEXT, seq INTEGER, grp TEXT, val INTEGER);
    CREATE TABLE t_ref (k TEXT, x INTEGER);
    CREATE TABLE t_dim (k TEXT PRIMARY KEY, label TEXT, p_k TEXT);
    CREATE TABLE t_parent (pk TEXT PRIMARY KEY, pname TEXT);
    CREATE TABLE t_fan (k TEXT, tag TEXT);
  `);
  const insA = db.prepare("INSERT INTO t_a VALUES (?, ?, ?, ?)");
  const insB = db.prepare("INSERT INTO t_b VALUES (?, ?, ?, ?)");
  const insD = db.prepare("INSERT INTO t_dim VALUES (?, ?, ?)");
  const insP = db.prepare("INSERT INTO t_parent VALUES (?, ?)");
  const insF = db.prepare("INSERT INTO t_fan VALUES (?, ?)");
  for (const r of rowsA) insA.run(...r);
  for (const r of rowsB) insB.run(...r);
  for (const r of dimRows) insD.run(...r);
  for (const r of parentRows) insP.run(...r);
  for (const r of fanRows) insF.run(...r);
  return { name, db };
}

const DEFAULT_DIMS = [
  ["bj", "Beijing", "north"],
  ["sh", "Shanghai", "east"],
  ["gz", "Guangzhou", null],
];
const DEFAULT_PARENTS = [
  ["north", "NorthRegion"],
  ["east", "EastRegion"],
];
const DEFAULT_FANS = [
  ["bj", "f1"],
  ["bj", "f2"],
  ["sh", "f3"],
];

const DBS = [
  makeDb("empty", [], []),
  makeDb(
    "dups_and_nulls",
    [
      ["bj", 1, "bj", 10],
      ["bj", 1, "bj", 10],
      ["bj", 2, "sh", null],
      ["sh", 1, null, 20],
      ["sh", 2, "sh", 0],
      [null, 1, null, 10],
      [null, 2, "bj", null],
      ["", 3, "", 30],
    ],
    [
      ["bj", 1, "bj", 10],
      ["bj", 3, "bj", 20],
      ["gz", 1, null, null],
      [null, 1, null, 10],
      ["sh", 2, "sh", 5],
    ],
    DEFAULT_DIMS,
    DEFAULT_PARENTS,
    DEFAULT_FANS
  ),
  makeDb(
    "single_null",
    [[null, null, null, null]],
    [[null, null, null, null]],
    DEFAULT_DIMS,
    DEFAULT_PARENTS,
    DEFAULT_FANS
  ),
  makeDb(
    "all_equal_city",
    [
      ["bj", 1, "a", 10],
      ["bj", 2, "b", 20],
      ["bj", 3, "c", 0],
    ],
    [
      ["bj", 1, "a", 10],
      ["bj", 4, "d", 40],
    ],
    DEFAULT_DIMS,
    DEFAULT_PARENTS,
    DEFAULT_FANS
  ),
];

function encodeVal(v) {
  if (v === null || v === undefined) return "N";
  if (typeof v === "bigint") return `B:${v}`;
  if (typeof v === "number") return `I:${Object.is(v, -0) ? 0 : v}`;
  return `S:${JSON.stringify(String(v))}`;
}

function encodeRows(rows, ordered) {
  const encoded = rows.map((row) => Object.values(row).map(encodeVal).join("|"));
  if (!ordered) encoded.sort();
  return encoded;
}

function sameList(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

if (needsRebuild()) buildOracleWasm();

const { TeloraWasmGc } = await import(
  path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs")
);
const rt = new TeloraWasmGc(fs.readFileSync(ORACLE_WASM), fs.readFileSync(HOST_WASM));

const FAMILIES = ["prune", "fold", "rewrite", "dedup", "plan_linear", "plan_dag", "viewport", "scalar_chain", "case_union", "left_join_prune"];
const VIEWPORT_WINDOWS = [
  { label: "w2_0", lim: "2", off: "0" },
  { label: "w10_1", lim: "10", off: "1" },
];

const summary = [];
const allFailures = [];
let totalCases = 0;
let totalFired = 0;
let totalRuns = 0;
let totalPassed = 0;
let totalFailed = 0;

for (const fam of FAMILIES) {
  const t0 = performance.now();
  const resp = rt.request("oracle/sql", { method: fam, input: {} });
  if (resp.error) {
    console.error(`[oracle] Family ${fam} WASM error:`, JSON.stringify(resp.diagnostics));
    allFailures.push({ fam, id: "<wasm>", db: "-", err: JSON.stringify(resp.diagnostics) });
    summary.push({ fam, cases: 0, fired: 0, runs: 0, passed: 0, failed: 1, ms: performance.now() - t0 });
    totalFailed++;
    continue;
  }
  const cases = resp.ok.cases ?? [];
  let fired = 0, runs = 0, passed = 0, failed = 0;

  for (const c of cases) {
    if (c.fired) fired++;
    const binds = c.str_params && c.str_params.length > 0 ? c.str_params : c.params ?? [];
    const windows = fam === "viewport" && c.id.startsWith("viewport/page/")
      ? VIEWPORT_WINDOWS
      : [{ label: "", lim: "100", off: "0" }];

    for (const w of windows) {
      const sqlRef = c.sql_ref
        .replaceAll(":__dari_viewport_limit", w.lim)
        .replaceAll(":__dari_viewport_offset", w.off);
      const sqlOpt = c.sql_opt
        .replaceAll(":__dari_viewport_limit", w.lim)
        .replaceAll(":__dari_viewport_offset", w.off);
      for (const { name: dbName, db } of DBS) {
        runs++;
        let refErr = null, optErr = null;
        let refRows = null, optRows = null;
        try {
          refRows = db.prepare(sqlRef).all(...binds);
        } catch (e) {
          refErr = e.message;
        }
        try {
          optRows = db.prepare(sqlOpt).all(...binds);
        } catch (e) {
          optErr = e.message;
        }
        const tag = w.label ? `${c.id}[${w.label}]` : c.id;
        if (refErr || optErr) {
          failed++;
          allFailures.push({
            fam,
            id: tag,
            db: dbName,
            sqlRef,
            sqlOpt,
            err: `SQL error (refErr=${refErr}, optErr=${optErr}, binds=${JSON.stringify(binds)})`,
          });
          continue;
        }
        const er = encodeRows(refRows, c.ordered);
        const eo = encodeRows(optRows, c.ordered);
        if (!sameList(er, eo)) {
          failed++;
          allFailures.push({
            fam,
            id: tag,
            db: dbName,
            sqlRef,
            sqlOpt,
            err: `Row mismatch (ordered=${c.ordered}, binds=${JSON.stringify(binds)})\n      ref(${er.length}): ${JSON.stringify(er.slice(0, 8))}\n      opt(${eo.length}): ${JSON.stringify(eo.slice(0, 8))}`,
          });
        } else {
          passed++;
          if (verbose && c.fired && dbName === "dups_and_nulls") {
            console.log(`  [OK-FIRED] ${tag}\n    ref: ${sqlRef}\n    opt: ${sqlOpt}`);
          }
        }
      }
    }
  }
  const ms = performance.now() - t0;
  summary.push({ fam, cases: cases.length, fired, runs, passed, failed, ms });
  totalCases += cases.length;
  totalFired += fired;
  totalRuns += runs;
  totalPassed += passed;
  totalFailed += failed;
}

console.log("\nSQL Optimizer Exhaustive Equivalence Oracle");
console.log("Family       Cases  Fired  SQLiteRuns  Passed  Failed   Time");
console.log("--------------------------------------------------------------");
for (const s of summary) {
  console.log(
    `${s.fam.padEnd(12)} ${String(s.cases).padStart(5)}  ${String(s.fired).padStart(5)}  ${String(s.runs).padStart(10)}  ${String(s.passed).padStart(6)}  ${String(s.failed).padStart(6)}  ${s.ms.toFixed(0).padStart(4)}ms`
  );
}
console.log("--------------------------------------------------------------");
console.log(
  `${"TOTAL".padEnd(12)} ${String(totalCases).padStart(5)}  ${String(totalFired).padStart(5)}  ${String(totalRuns).padStart(10)}  ${String(totalPassed).padStart(6)}  ${String(totalFailed).padStart(6)}`
);

const unfired = summary.filter((s) => s.fired === 0);
if (allFailures.length > 0) {
  console.log(`\n=== FAILURES (${allFailures.length}) ===`);
  for (const f of allFailures.slice(0, 20)) {
    console.log(`\n[${f.fam}] ${f.id} @ db=${f.db}`);
    console.log(`  ${f.err}`);
    if (f.sqlRef) console.log(`  REF: ${f.sqlRef}`);
    if (f.sqlOpt) console.log(`  OPT: ${f.sqlOpt}`);
  }
  if (allFailures.length > 20) console.log(`\n... and ${allFailures.length - 20} more failure(s)`);
}
if (unfired.length > 0) {
  console.log(`\n=== UNFIRED FAMILIES (fired == 0): ${unfired.map((u) => u.fam).join(", ")} ===`);
}

if (totalFailed > 0 || unfired.length > 0) {
  process.exit(1);
}
console.log("\n[oracle] ALL EXHAUSTIVE EQUIVALENCE CHECKS PASSED (every family fired > 0)!");
