// Small-scope exhaustive proof-vs-SQLite soundness oracle runner.
// Executes REAL onto::proof::RelFeatures claims (FDs, unique_keys, nullable_slots,
// known_null_slots, bounds.upper, into_one/into_opt, ordered_total, extremum symmetry)
// against 4 adversarial SQLite in-memory databases satisfying the base schema invariants.
//
// Usage:
//   node scripts/oracle_proof_soundness.mjs [--rebuild] [--verbose]

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";

const LAB_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const UMBRELLA = path.resolve(LAB_ROOT, "../..");
const TELORA_BIN = process.env.TELORA_BIN || path.join(UMBRELLA, "vendors", "telora", "target", "release", "telora");
const HOST_WASM = process.env.TELORA_HOST_WASM || path.join(UMBRELLA, "dist", "telora", "telora-host.wasm");
const ORACLE_SRC = path.join(LAB_ROOT, "scripts", "proof_oracle", "lib.telora");
const DIST_DIR = path.join(LAB_ROOT, "dist");
const ORACLE_WASM = path.join(DIST_DIR, "proof_oracle_runner.wasm");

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
  const stage = fs.mkdtempSync(path.join(DIST_DIR, ".proof-oracle-"));
  const t0 = performance.now();
  try {
    for (const crate of ["sql_ir", "onto"]) {
      fs.cpSync(path.join(LAB_ROOT, crate), path.join(stage, crate), { recursive: true });
      fs.rmSync(path.join(stage, crate, ".telora-cache"), { recursive: true, force: true });
    }
    const oDir = path.join(stage, "proof_oracle");
    fs.mkdirSync(path.join(oDir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(oDir, "telora-crate.json"),
      JSON.stringify({ name: "proof_oracle", dependencies: ["sql_ir", "onto"] }, null, 2)
    );
    fs.copyFileSync(ORACLE_SRC, path.join(oDir, "src", "lib.telora"));
    fs.writeFileSync(
      path.join(stage, "telora-config.json"),
      JSON.stringify(
        {
          version: 1,
          members: ["sql_ir", "onto", "proof_oracle"],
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
    const stagedWasm = path.join(stage, "proof_oracle_runner.wasm");
    execFileSync(TELORA_BIN, ["-C", oDir, "build", "proof_oracle", "-o", stagedWasm], { stdio: "pipe" });
    fs.renameSync(stagedWasm, ORACLE_WASM);
    const sz = fs.statSync(ORACLE_WASM).size;
    console.error(`[proof-oracle] Built ${ORACLE_WASM} (${(sz / 1024 / 1024).toFixed(2)} MiB) in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  } catch (err) {
    if (err.stdout) process.stderr.write(err.stdout);
    if (err.stderr) process.stderr.write(err.stderr);
    throw err;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function makeDb(name, data) {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE p_site (site_id TEXT PRIMARY KEY, site_name TEXT, region TEXT);
    CREATE TABLE p_dev (dev_id TEXT PRIMARY KEY, p_site TEXT, b_site TEXT, grp TEXT, val INTEGER, status TEXT);
    CREATE TABLE p_kpi (dev_id TEXT NOT NULL, ts INTEGER NOT NULL, val INTEGER, PRIMARY KEY (dev_id, ts));
    CREATE TABLE p_edge (dev_id TEXT NOT NULL, site_id TEXT NOT NULL, PRIMARY KEY (dev_id, site_id));
    CREATE TABLE p_raw (k TEXT, v INTEGER);
    CREATE TABLE p_power (dev_id TEXT NOT NULL, ts INTEGER NOT NULL, watts INTEGER, cpu_pct INTEGER, avg_watts INTEGER, PRIMARY KEY (dev_id, ts));
  `);
  const insSite = db.prepare("INSERT INTO p_site VALUES (?, ?, ?)");
  const insDev = db.prepare("INSERT INTO p_dev VALUES (?, ?, ?, ?, ?, ?)");
  const insKpi = db.prepare("INSERT INTO p_kpi VALUES (?, ?, ?)");
  const insEdge = db.prepare("INSERT INTO p_edge VALUES (?, ?)");
  const insRaw = db.prepare("INSERT INTO p_raw VALUES (?, ?)");
  const insPower = db.prepare("INSERT INTO p_power VALUES (?, ?, ?, ?, ?)");
  for (const r of data.sites) insSite.run(...r);
  for (const r of data.devs) insDev.run(...r);
  for (const r of data.kpis) insKpi.run(...r);
  for (const r of data.edges) insEdge.run(...r);
  for (const r of data.raws) insRaw.run(...r);
  for (const r of data.powers) insPower.run(...r);
  return { name, db };
}

const DBS = [
  makeDb("empty", { sites: [], devs: [], kpis: [], edges: [], raws: [], powers: [] }),
  makeDb("single_row", {
    sites: [["S1", "Alpha", "east"]],
    devs: [["d1", "S1", null, "g1", 10, "up"]],
    kpis: [["d1", 1, 10]],
    edges: [["d1", "S1"]],
    raws: [["x", 1]],
    powers: [["d1", 1, 100, 50, 80]],
  }),
  makeDb("nulls_and_ties", {
    sites: [
      ["S1", "Alpha", "east"],
      ["S2", "Beta", null],
      ["S3", null, "east"],
    ],
    devs: [
      ["d1", "S1", null, "g1", 10, "up"],
      ["d2", null, "S2", "g1", null, "up"],
      ["d3", null, null, null, 10, null],
      ["d4", "S_MISS", "S_MISS2", "g2", 0, "down"],
      ["d5", "S1", "S1", "g2", 20, "maint"],
    ],
    kpis: [
      ["d1", 1, 10],
      ["d1", 2, 20],
      ["d3", 1, null],
      ["d5", 1, 10],
      ["d5", 2, 10],
    ],
    edges: [
      ["d1", "S1"],
      ["d1", "S2"],
      ["d2", "S2"],
    ],
    raws: [
      ["x", 1],
      ["x", 1],
      [null, null],
      [null, 2],
    ],
    powers: [
      ["d1", 1, 100, 40, 90],
      ["d1", 2, 150, 60, 120],
      ["d2", 1, 200, null, 180],
      ["d3", 1, null, 30, null],
      ["d5", 1, 50, 80, 50],
    ],
  }),
  makeDb("ambiguous_disj_and_dups", {
    sites: [
      ["S1", "SameName", "r1"],
      ["S2", "SameName", "r1"],
    ],
    devs: [
      ["d1", "S1", "S2", "a", 5, "up"],
      ["d2", "S2", "S1", "a", 5, "up"],
      ["d3", "S1", null, "b", null, "down"],
      ["d4", null, "S2", null, 5, "down"],
    ],
    kpis: [
      ["d1", 1, 10],
      ["d1", 2, 10],
      ["d2", 1, null],
    ],
    edges: [
      ["d1", "S1"],
      ["d1", "S2"],
      ["d2", "S1"],
      ["d2", "S2"],
    ],
    raws: [
      ["a", 5],
      ["a", 5],
      ["a", 6],
    ],
    powers: [
      ["d1", 1, 100, 50, 100],
      ["d1", 2, 100, 50, 100],
      ["d2", 1, 300, 75, 250],
      ["d3", 1, null, 20, null],
    ],
  }),
];

function encodeVal(v) {
  if (v === null || v === undefined) return "N";
  if (typeof v === "bigint") return `B:${v}`;
  if (typeof v === "number") return `I:${Object.is(v, -0) ? 0 : v}`;
  return `S:${JSON.stringify(String(v))}`;
}

function tupleKey(row, cols) {
  return cols.map((ci) => encodeVal(row[`c${ci}`])).join("\x1f");
}

function checkCaseOnDb(c, dbName, db, counters) {
  const errs = [];
  if (c.is_neg_sentinel) {
    counters.rejectChecks++;
    if (c.must_reject_failed) {
      errs.push(c.obs_error || "UNSOUND: illegal measure reduction was accepted");
    }
    return errs;
  }
  if (c.obs_error) {
    errs.push(`SQL emission error: ${c.obs_error}`);
    return errs;
  }
  let rawRows, obsRows;
  try {
    rawRows = db.prepare(c.sql_raw).all();
  } catch (e) {
    errs.push(`raw SQL error: ${e.message}`);
    return errs;
  }
  try {
    obsRows = db.prepare(c.sql_obs).all();
  } catch (e) {
    errs.push(`obs SQL error: ${e.message}`);
    return errs;
  }
  if (rawRows.length !== obsRows.length) {
    errs.push(`row count mismatch raw=${rawRows.length} vs obs=${obsRows.length}`);
    return errs;
  }

  // Bounds & cardinality
  if (c.has_bound_upper) {
    counters.boundChecks++;
    if (rawRows.length > c.bound_upper) {
      errs.push(`bound violation: rows=${rawRows.length} > upper=${c.bound_upper}`);
    }
  }
  if (c.into_one_ok) {
    counters.boundChecks++;
    if (rawRows.length !== 1) {
      errs.push(`into_one violation: rows=${rawRows.length} != 1`);
    }
  }
  if (c.into_opt_ok) {
    counters.boundChecks++;
    if (rawRows.length > 1) {
      errs.push(`into_opt violation: rows=${rawRows.length} > 1`);
    }
  }

  // Nullability
  for (const ci of c.nonnull_cols) {
    counters.nullChecks++;
    for (let r = 0; r < obsRows.length; r++) {
      const v = obsRows[r][`c${ci}`];
      if (v === null || v === undefined) {
        errs.push(`nonnull violation at c${ci} row ${r}`);
        break;
      }
    }
  }
  for (const ci of c.known_null_cols) {
    counters.nullChecks++;
    for (let r = 0; r < obsRows.length; r++) {
      const v = obsRows[r][`c${ci}`];
      if (v !== null && v !== undefined) {
        errs.push(`known_null violation at c${ci} row ${r}: got ${encodeVal(v)}`);
        break;
      }
    }
  }

  // Unique keys
  for (const uk of c.unique_keys) {
    counters.ukChecks++;
    const seen = new Set();
    for (let r = 0; r < obsRows.length; r++) {
      const k = tupleKey(obsRows[r], uk);
      if (seen.has(k)) {
        errs.push(`unique_key violation on cols [${uk.join(",")}] dup=${JSON.stringify(k)}`);
        break;
      }
      seen.add(k);
    }
  }

  // Functional dependencies
  for (const fd of c.fds) {
    counters.fdChecks++;
    const map = new Map();
    for (let r = 0; r < obsRows.length; r++) {
      const lk = tupleKey(obsRows[r], fd.lhs);
      const rk = tupleKey(obsRows[r], fd.rhs);
      if (map.has(lk)) {
        if (map.get(lk) !== rk) {
          errs.push(`FD violation [${fd.lhs.join(",")}] -> [${fd.rhs.join(",")}]: lhs=${JSON.stringify(lk)} rhs1=${JSON.stringify(map.get(lk))} rhs2=${JSON.stringify(rk)}`);
          break;
        }
      } else {
        map.set(lk, rk);
      }
    }
  }

  // Total order: if row has a real key, eff_order_cols (order_slots + order_tie_slots)
  // must have zero ties; on grainless relations, any tied rows must agree on ALL visible columns.
  if (c.ordered_total && c.order_cols.length > 0) {
    counters.orderChecks++;
    if (c.has_row_key) {
      const seen = new Set();
      for (let r = 0; r < obsRows.length; r++) {
        const k = tupleKey(obsRows[r], c.order_cols);
        if (seen.has(k)) {
          errs.push(`ordered_total violation (tie on keyed relation) cols [${c.order_cols.join(",")}] tie=${JSON.stringify(k)}`);
          break;
        }
        seen.add(k);
      }
    } else {
      const allCols = Array.from({ length: c.num_cols }, (_, i) => i);
      const map = new Map();
      for (let r = 0; r < obsRows.length; r++) {
        const lk = tupleKey(obsRows[r], c.order_cols);
        const full = tupleKey(obsRows[r], allCols);
        if (map.has(lk) && map.get(lk) !== full) {
          errs.push(`ordered_total violation (visible cols differ on tie) cols [${c.order_cols.join(",")}]`);
          break;
        }
        map.set(lk, full);
      }
    }
  }

  // Extremum symmetry (least/greatest)
  if (c.check_extremum) {
    counters.extChecks++;
    for (let r = 0; r < obsRows.length; r++) {
      const lo = obsRows[r][`c${c.ext_lo_col}`];
      const hi = obsRows[r][`c${c.ext_hi_col}`];
      const loNull = lo === null || lo === undefined;
      const hiNull = hi === null || hi === undefined;
      if (loNull !== hiNull) {
        errs.push(`extremum NULL asymmetry row ${r}: lo=${encodeVal(lo)} hi=${encodeVal(hi)}`);
        break;
      }
      if (!loNull && lo > hi) {
        errs.push(`extremum order violation row ${r}: lo=${encodeVal(lo)} > hi=${encodeVal(hi)}`);
        break;
      }
    }
  }

  // Measure multiplicity (CONTRIB_AT_MOST_ONCE), exact deduplicated SUM parity, & count_distinct parity
  if (c.pre_obs_sql && c.measure_agg_mode > 0) {
    counters.measureChecks++;
    let preRows;
    try {
      preRows = db.prepare(c.pre_obs_sql).all();
    } catch (e) {
      errs.push(`pre_obs SQL error: ${e.message}`);
      return errs;
    }
    const kLen = c.pre_obs_key_len;
    const gLen = c.pre_obs_grp_len;
    const keyCols = Array.from({ length: kLen }, (_, i) => i);
    const grpCols = Array.from({ length: gLen }, (_, i) => kLen + i);
    const valIdx = kLen + gLen;

    const seenByGrp = new Map();
    const dedupSumByGrp = new Map();
    const distinctByGrp = new Map();

    if (gLen === 0 && c.measure_agg_mode === 3) {
      distinctByGrp.set("", new Set());
    }
    if (gLen === 0 && c.measure_agg_mode === 1) {
      dedupSumByGrp.set("", { sum: 0, any: false });
    }

    for (let r = 0; r < preRows.length; r++) {
      const pr = preRows[r];
      const gk = gLen === 0 ? "" : tupleKey(pr, grpCols);
      const ok = tupleKey(pr, keyCols);
      const v = pr[`c${valIdx}`];

      if (c.measure_agg_mode === 3) {
        if (!distinctByGrp.has(gk)) distinctByGrp.set(gk, new Set());
        if (v !== null && v !== undefined) distinctByGrp.get(gk).add(encodeVal(v));
      } else {
        if (v !== null && v !== undefined) {
          if (!seenByGrp.has(gk)) seenByGrp.set(gk, new Set());
          const s = seenByGrp.get(gk);
          if (s.has(ok)) {
            errs.push(`CONTRIB_AT_MOST_ONCE violation in group=${JSON.stringify(gk)} dup obs_key=${JSON.stringify(ok)}`);
            break;
          }
          s.add(ok);
          if (c.measure_agg_mode === 1) {
            if (!dedupSumByGrp.has(gk)) dedupSumByGrp.set(gk, { sum: 0, any: false });
            const acc = dedupSumByGrp.get(gk);
            acc.sum += Number(v);
            acc.any = true;
          }
        } else if (c.measure_agg_mode === 1 && !dedupSumByGrp.has(gk)) {
          dedupSumByGrp.set(gk, { sum: 0, any: false });
        }
      }
    }

    if (errs.length === 0 && (c.measure_agg_mode === 1 || c.measure_agg_mode === 3) && c.measure_agg_col >= 0) {
      const obsGrpCols = Array.from({ length: gLen }, (_, i) => i);
      for (let r = 0; r < obsRows.length; r++) {
        const orow = obsRows[r];
        const gk = gLen === 0 ? "" : tupleKey(orow, obsGrpCols);
        const gotRaw = orow[`c${c.measure_agg_col}`];
        if (c.measure_agg_mode === 1) {
          const exp = dedupSumByGrp.get(gk);
          if (!exp || !exp.any) {
            if (gotRaw !== null && gotRaw !== undefined) {
              errs.push(`SUM parity violation group=${JSON.stringify(gk)}: expected NULL got ${encodeVal(gotRaw)}`);
              break;
            }
          } else if (gotRaw === null || gotRaw === undefined || Number(gotRaw) !== exp.sum) {
            errs.push(`SUM parity violation group=${JSON.stringify(gk)}: expected ${exp.sum} got ${encodeVal(gotRaw)}`);
            break;
          }
        } else {
          const expSet = distinctByGrp.get(gk);
          const expCount = expSet ? expSet.size : 0;
          if (gotRaw === null || gotRaw === undefined || Number(gotRaw) !== expCount) {
            errs.push(`count_distinct parity violation group=${JSON.stringify(gk)}: expected ${expCount} got ${encodeVal(gotRaw)}`);
            break;
          }
        }
      }
    }
  }

  // count_if bounds: 0 <= count_if <= count_total, never NULL
  if (c.count_if_col >= 0 && c.count_total_col >= 0) {
    counters.countIfChecks++;
    for (let r = 0; r < obsRows.length; r++) {
      const nif = obsRows[r][`c${c.count_if_col}`];
      const ntot = obsRows[r][`c${c.count_total_col}`];
      if (nif === null || nif === undefined || ntot === null || ntot === undefined) {
        errs.push(`count_if NULL violation row ${r}: n_if=${encodeVal(nif)} n_all=${encodeVal(ntot)}`);
        break;
      }
      const a = Number(nif), b = Number(ntot);
      if (a < 0 || a > b) {
        errs.push(`count_if bound violation row ${r}: n_if=${a} n_all=${b}`);
        break;
      }
    }
  }

  return errs;
}

if (needsRebuild()) buildOracleWasm();

const { TeloraWasmGc } = await import(
  path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs")
);
const rt = new TeloraWasmGc(fs.readFileSync(ORACLE_WASM), fs.readFileSync(HOST_WASM));

const FAMILIES = ["fd_join_ref", "scalar_chain", "bounds_order", "measure_fanout"];
const counters = { fdChecks: 0, ukChecks: 0, nullChecks: 0, boundChecks: 0, orderChecks: 0, extChecks: 0, measureChecks: 0, rejectChecks: 0, countIfChecks: 0 };
const summary = [];
const allFailures = [];
let totalCases = 0, totalRuns = 0, totalPassed = 0, totalFailed = 0;

for (const fam of FAMILIES) {
  const t0 = performance.now();
  const resp = rt.request("oracle/proof", { method: fam, input: {} });
  if (resp.error) {
    console.error(`[proof-oracle] Family ${fam} WASM error:`, JSON.stringify(resp.diagnostics));
    allFailures.push({ fam, id: "<wasm>", db: "-", err: JSON.stringify(resp.diagnostics) });
    summary.push({ fam, cases: 0, runs: 0, passed: 0, failed: 1, ms: performance.now() - t0 });
    totalFailed++;
    continue;
  }
  const cases = resp.ok.cases ?? [];
  let runs = 0, passed = 0, failed = 0;
  for (const c of cases) {
    for (const { name: dbName, db } of DBS) {
      runs++;
      const errs = checkCaseOnDb(c, dbName, db, counters);
      if (errs.length > 0) {
        failed++;
        allFailures.push({ fam, id: c.id, db: dbName, sqlRaw: c.sql_raw, sqlObs: c.sql_obs, err: errs.join("; ") });
      } else {
        passed++;
        if (verbose && dbName === "nulls_and_ties") {
          console.log(`  [OK] ${c.id} (fds=${c.fds.length}, uks=${c.unique_keys.length}, nn=${c.nonnull_cols.length})`);
        }
      }
    }
  }
  const ms = performance.now() - t0;
  summary.push({ fam, cases: cases.length, runs, passed, failed, ms });
  totalCases += cases.length;
  totalRuns += runs;
  totalPassed += passed;
  totalFailed += failed;
}

console.log("\nProof-vs-SQLite Soundness Oracle");
console.log("Family        Cases  SQLiteRuns  Passed  Failed   Time");
console.log("--------------------------------------------------------");
for (const s of summary) {
  console.log(
    `${s.fam.padEnd(13)} ${String(s.cases).padStart(5)}  ${String(s.runs).padStart(10)}  ${String(s.passed).padStart(6)}  ${String(s.failed).padStart(6)}  ${s.ms.toFixed(0).padStart(4)}ms`
  );
}
console.log("--------------------------------------------------------");
console.log(
  `${"TOTAL".padEnd(13)} ${String(totalCases).padStart(5)}  ${String(totalRuns).padStart(10)}  ${String(totalPassed).padStart(6)}  ${String(totalFailed).padStart(6)}`
);
console.log(`Checks exercised: fd=${counters.fdChecks} uk=${counters.ukChecks} null=${counters.nullChecks} bound=${counters.boundChecks} order=${counters.orderChecks} extremum=${counters.extChecks} measure=${counters.measureChecks} reject=${counters.rejectChecks} count_if=${counters.countIfChecks}`);

const nonVacuous =
  summary.every((s) => s.cases > 0) &&
  counters.fdChecks > 0 &&
  counters.ukChecks > 0 &&
  counters.nullChecks > 0 &&
  counters.boundChecks > 0 &&
  counters.orderChecks > 0 &&
  counters.extChecks > 0 &&
  counters.measureChecks > 0 &&
  counters.rejectChecks > 0 &&
  counters.countIfChecks > 0;

if (allFailures.length > 0) {
  console.log(`\n=== FAILURES (${allFailures.length}) ===`);
  for (const f of allFailures.slice(0, 25)) {
    console.log(`\n[${f.fam}] ${f.id} @ db=${f.db}`);
    console.log(`  ${f.err}`);
    if (f.sqlRaw) console.log(`  RAW: ${f.sqlRaw}`);
    if (f.sqlObs) console.log(`  OBS: ${f.sqlObs}`);
  }
  if (allFailures.length > 25) console.log(`\n... and ${allFailures.length - 25} more failure(s)`);
}

if (!nonVacuous) {
  console.error("\n[proof-oracle] FAIL: vacuous oracle (one or more families/check counters were 0)");
  process.exit(1);
}
if (totalFailed > 0) {
  process.exit(1);
}
console.log("\n[proof-oracle] ALL PROOF SOUNDNESS CHECKS PASSED (non-vacuous)!");
