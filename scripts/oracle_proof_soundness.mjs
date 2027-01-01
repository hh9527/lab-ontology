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
    CREATE TABLE t_mnet (id TEXT PRIMARY KEY, grp TEXT, score INTEGER);
    CREATE TABLE t_mpon (id TEXT PRIMARY KEY, grp TEXT, score INTEGER, cls TEXT, tier TEXT);
    CREATE TABLE t_msrc (src_id TEXT PRIMARY KEY, tgt_id TEXT);
  `);
  const insSite = db.prepare("INSERT INTO p_site VALUES (?, ?, ?)");
  const insDev = db.prepare("INSERT INTO p_dev VALUES (?, ?, ?, ?, ?, ?)");
  const insKpi = db.prepare("INSERT INTO p_kpi VALUES (?, ?, ?)");
  const insEdge = db.prepare("INSERT INTO p_edge VALUES (?, ?)");
  const insRaw = db.prepare("INSERT INTO p_raw VALUES (?, ?)");
  const insPower = db.prepare("INSERT INTO p_power VALUES (?, ?, ?, ?, ?)");
  const insMnet = db.prepare("INSERT INTO t_mnet VALUES (?, ?, ?)");
  const insMpon = db.prepare("INSERT INTO t_mpon VALUES (?, ?, ?, ?, ?)");
  const insMsrc = db.prepare("INSERT INTO t_msrc VALUES (?, ?)");
  for (const r of data.sites) insSite.run(...r);
  for (const r of data.devs) insDev.run(...r);
  for (const r of data.kpis) insKpi.run(...r);
  for (const r of data.edges) insEdge.run(...r);
  for (const r of data.raws) insRaw.run(...r);
  for (const r of data.powers) insPower.run(...r);
  for (const r of data.mnets ?? []) insMnet.run(...r);
  for (const r of data.mpons ?? []) insMpon.run(...r);
  for (const r of data.msrcs ?? []) insMsrc.run(...r);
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
    mnets: [
      ["net1", "G1", 100],
      ["net2", "G2", 50],
    ],
    mpons: [
      // Full 3x3 Cartesian grid: cls in {OLT, ONU, NULL} x tier in {CORE, EDGE, NULL}
      ["olt_core",  "G1", 80, "OLT",  "CORE"],
      ["olt_edge",  "G2", 40, "OLT",  "EDGE"],
      ["olt_null",  "G2", 20, "OLT",  null],
      ["onu_core",  "G1", 70, "ONU",  "CORE"],
      ["onu_edge",  "G2", 35, "ONU",  "EDGE"],
      ["onu_null",  "G2", 15, "ONU",  null],
      ["null_core", "G2", 30, null,   "CORE"],
      ["null_edge", "G2", 25, null,   "EDGE"],
      ["null_null", "G2", 10, null,   null],
    ],
    msrcs: [
      ["s1", "olt_core"],
      ["s2", "onu_core"],
      ["s3", "olt_edge"],
      ["s4", "null_core"],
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

function isNullish(v) {
  return v === null || v === undefined;
}

function isAllNull(row, cols) {
  return cols.length > 0 && cols.every((ci) => isNullish(row[`c${ci}`]));
}

function cmpNonNull(a, b) {
  if (typeof a === "number" && typeof b === "number") return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "bigint" && typeof b === "bigint") return a < b ? -1 : a > b ? 1 : 0;
  const sa = String(a), sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function evalCountIfPred(kind, pr, offset) {
  const status = pr[`c${offset + 0}`];
  const grp = pr[`c${offset + 1}`];
  const pSite = pr[`c${offset + 2}`];
  const bSite = pr[`c${offset + 3}`];
  const val = pr[`c${offset + 4}`];
  switch (kind) {
    case 0: return !isNullish(status) && String(status) === "up";
    case 1: return !isNullish(grp) && String(grp) !== "g1";
    case 2: return isNullish(pSite);
    case 3: return !isNullish(bSite);
    case 4: return !isNullish(pSite) && !isNullish(val) && Number(val) >= 10;
    case 5: return isNullish(pSite) || (!isNullish(status) && String(status) === "down");
    case 6: return !isNullish(status) && String(status) !== "up";
    default: throw new Error(`unknown count_if_pred_kind: ${kind}`);
  }
}

function checkNegSentinel(c, counters) {
  const errs = [];
  counters.rejectChecks++;
  if (c.must_reject_failed) {
    errs.push(c.obs_error || "UNSOUND: illegal measure reduction was accepted");
    return errs;
  }
  if (c.expected_err_code && c.actual_err_code !== c.expected_err_code) {
    errs.push(`wrong reject error code: expected=${c.expected_err_code} got=${c.actual_err_code} msg=${c.actual_err_msg}`);
  }
  if (c.expected_err_substr && !(c.actual_err_msg || "").toLowerCase().includes(c.expected_err_substr.toLowerCase())) {
    errs.push(`wrong reject reason: expected substr=${JSON.stringify(c.expected_err_substr)} in msg=${JSON.stringify(c.actual_err_msg)}`);
  }
  return errs;
}

function checkCaseOnDb(c, dbName, db, counters) {
  const errs = [];
  if (c.is_neg_sentinel) {
    return checkNegSentinel(c, counters);
  }
  if (c.obs_error) {
    errs.push(`SQL emission error (${c.seed_expected || "explore"}): ${c.obs_error}`);
    return errs;
  }
  if (c.pre_obs_required && (!c.pre_obs_sql || c.pre_obs_error)) {
    errs.push(`missing required pre_obs_sql: ${c.pre_obs_error || "empty pre_obs_sql"}`);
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
      if (isNullish(obsRows[r][`c${ci}`])) {
        errs.push(`nonnull violation at c${ci} row ${r}`);
        break;
      }
    }
  }
  for (const ci of c.known_null_cols) {
    counters.nullChecks++;
    for (let r = 0; r < obsRows.length; r++) {
      const v = obsRows[r][`c${ci}`];
      if (!isNullish(v)) {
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

  // Functional dependencies (with active-witness counters)
  for (const fd of c.fds) {
    counters.fdChecks++;
    const nonTrivial = fd.rhs.some((ri) => !fd.lhs.includes(ri));
    if (nonTrivial) counters.fdNonTrivialRhs++;
    const map = new Map();
    const lhsAllNullSeen = new Set();
    for (let r = 0; r < obsRows.length; r++) {
      const row = obsRows[r];
      const lk = tupleKey(row, fd.lhs);
      const rk = tupleKey(row, fd.rhs);
      const allNullL = isAllNull(row, fd.lhs);
      if (map.has(lk)) {
        counters.fdRepeatedLhs++;
        if (allNullL) counters.fdAllNullCollision++;
        if (map.get(lk) !== rk) {
          errs.push(`FD violation [${fd.lhs.join(",")}] -> [${fd.rhs.join(",")}]: lhs=${JSON.stringify(lk)} rhs1=${JSON.stringify(map.get(lk))} rhs2=${JSON.stringify(rk)}`);
          break;
        }
      } else {
        map.set(lk, rk);
        if (allNullL) lhsAllNullSeen.add(lk);
      }
    }
  }

  // Total order: tie uniqueness + adjacent-row ASC/DESC & NULLS FIRST/LAST direction check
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

  if (c.order_cols.length > 0 && c.order_dirs && c.order_dirs.length === c.order_cols.length && c.order_dirs.some((d) => d !== 0)) {
    counters.orderDirChecks++;
    for (let r = 1; r < obsRows.length; r++) {
      const prev = obsRows[r - 1];
      const curr = obsRows[r];
      let decided = false;
      for (let i = 0; i < c.order_cols.length; i++) {
        const d = c.order_dirs[i];
        if (d === 0) { decided = true; break; }
        const ci = c.order_cols[i];
        const a = prev[`c${ci}`];
        const b = curr[`c${ci}`];
        const aN = isNullish(a), bN = isNullish(b);
        if (aN && bN) continue;
        const nf = (c.order_nulls_first && c.order_nulls_first[i] === 1);
        let cmp;
        if (aN) cmp = nf ? -1 : 1;
        else if (bN) cmp = nf ? 1 : -1;
        else cmp = d > 0 ? cmpNonNull(a, b) : -cmpNonNull(a, b);
        if (cmp > 0) {
          errs.push(`order direction violation row ${r - 1}->${r} col c${ci} dir=${d} nf=${nf}: ${encodeVal(a)} vs ${encodeVal(b)}`);
          decided = true;
          break;
        }
        if (cmp < 0) {
          decided = true;
          break;
        }
      }
      if (errs.length > 0) break;
    }
  }

  // Extremum symmetry + exact operand check (least/greatest)
  if (c.check_extremum) {
    counters.extChecks++;
    for (let r = 0; r < obsRows.length; r++) {
      const lo = obsRows[r][`c${c.ext_lo_col}`];
      const hi = obsRows[r][`c${c.ext_hi_col}`];
      const loNull = isNullish(lo);
      const hiNull = isNullish(hi);
      if (loNull !== hiNull) {
        errs.push(`extremum NULL asymmetry row ${r}: lo=${encodeVal(lo)} hi=${encodeVal(hi)}`);
        break;
      }
      if (!loNull && lo > hi) {
        errs.push(`extremum order violation row ${r}: lo=${encodeVal(lo)} > hi=${encodeVal(hi)}`);
        break;
      }
      if (c.ext_a_col >= 0 && c.ext_b_col >= 0) {
        const a = obsRows[r][`c${c.ext_a_col}`];
        const b = obsRows[r][`c${c.ext_b_col}`];
        if (isNullish(a) || isNullish(b)) {
          if (!loNull || !hiNull) {
            errs.push(`extremum operand NULL propagation violation row ${r}: a=${encodeVal(a)} b=${encodeVal(b)} lo=${encodeVal(lo)} hi=${encodeVal(hi)}`);
            break;
          }
        } else {
          const expLo = cmpNonNull(a, b) <= 0 ? a : b;
          const expHi = cmpNonNull(a, b) >= 0 ? a : b;
          if (lo !== expLo || hi !== expHi) {
            errs.push(`extremum operand mismatch row ${r}: a=${encodeVal(a)} b=${encodeVal(b)} expected (${encodeVal(expLo)}, ${encodeVal(expHi)}) got (${encodeVal(lo)}, ${encodeVal(hi)})`);
            break;
          }
        }
      }
    }
  }

  // Measure multiplicity (CONTRIB_AT_MOST_ONCE), bijective group-set check, & exact aggregate parity
  if (c.measure_agg_mode > 0 && c.pre_obs_sql) {
    counters.measureChecks++;
    let preRows;
    try {
      preRows = db.prepare(c.pre_obs_sql).all();
    } catch (e) {
      errs.push(`pre_obs SQL error: ${e.message}`);
      return errs;
    }
    const mode = c.measure_agg_mode; // 1=SUM, 2=MEAN, 3=COUNT_DISTINCT, 4=MIN, 5=MAX
    const kLen = c.pre_obs_key_len;
    const gLen = c.pre_obs_grp_len;
    const keyCols = Array.from({ length: kLen }, (_, i) => i);
    const grpCols = Array.from({ length: gLen }, (_, i) => kLen + i);
    const valIdx = kLen + gLen;

    const seenByGrp = new Map();
    const expByGrp = new Map();
    const mkAcc = () => ({ sum: 0, count: 0, min: null, max: null, set: new Set() });

    if (gLen === 0 && preRows.length === 0) {
      expByGrp.set("", mkAcc());
    }

    for (let r = 0; r < preRows.length; r++) {
      const pr = preRows[r];
      const gk = gLen === 0 ? "" : tupleKey(pr, grpCols);
      const ok = tupleKey(pr, keyCols);
      const v = pr[`c${valIdx}`];

      if (!expByGrp.has(gk)) expByGrp.set(gk, mkAcc());
      const acc = expByGrp.get(gk);

      if (mode === 3) {
        if (!isNullish(v)) acc.set.add(encodeVal(v));
      } else if (!isNullish(v)) {
        if (!seenByGrp.has(gk)) seenByGrp.set(gk, new Set());
        const s = seenByGrp.get(gk);
        if (s.has(ok)) {
          errs.push(`CONTRIB_AT_MOST_ONCE violation in group=${JSON.stringify(gk)} dup obs_key=${JSON.stringify(ok)}`);
          break;
        }
        s.add(ok);
        const nv = Number(v);
        acc.sum += nv;
        acc.count += 1;
        if (acc.min === null || nv < acc.min) acc.min = nv;
        if (acc.max === null || nv > acc.max) acc.max = nv;
      }
    }

    if (errs.length === 0 && c.measure_agg_col >= 0) {
      const obsGrpCols = Array.from({ length: gLen }, (_, i) => i);
      const seenObsGrps = new Map();
      for (let r = 0; r < obsRows.length; r++) {
        const orow = obsRows[r];
        const gk = gLen === 0 ? "" : tupleKey(orow, obsGrpCols);
        if (seenObsGrps.has(gk)) {
          errs.push(`duplicate output group violation: group=${JSON.stringify(gk)}`);
          break;
        }
        seenObsGrps.set(gk, orow[`c${c.measure_agg_col}`]);
      }
      if (errs.length === 0) {
        for (const gk of expByGrp.keys()) {
          if (!seenObsGrps.has(gk)) {
            errs.push(`missing output group violation: expected group=${JSON.stringify(gk)} absent from obsRows`);
            break;
          }
        }
      }
      if (errs.length === 0) {
        for (const gk of seenObsGrps.keys()) {
          if (!expByGrp.has(gk)) {
            errs.push(`extra output group violation: unexpected group=${JSON.stringify(gk)} in obsRows`);
            break;
          }
        }
      }
      if (errs.length === 0) {
        for (const [gk, acc] of expByGrp.entries()) {
          const gotRaw = seenObsGrps.get(gk);
          if (mode === 1) {
            if (acc.count === 0) {
              if (!isNullish(gotRaw)) { errs.push(`SUM parity violation group=${JSON.stringify(gk)}: expected NULL got ${encodeVal(gotRaw)}`); break; }
            } else if (isNullish(gotRaw) || Number(gotRaw) !== acc.sum) {
              errs.push(`SUM parity violation group=${JSON.stringify(gk)}: expected ${acc.sum} got ${encodeVal(gotRaw)}`); break;
            }
          } else if (mode === 2) {
            if (acc.count === 0) {
              if (!isNullish(gotRaw)) { errs.push(`MEAN parity violation group=${JSON.stringify(gk)}: expected NULL got ${encodeVal(gotRaw)}`); break; }
            } else if (isNullish(gotRaw) || Math.abs(Number(gotRaw) - acc.sum / acc.count) > 1e-9) {
              errs.push(`MEAN parity violation group=${JSON.stringify(gk)}: expected ${acc.sum / acc.count} got ${encodeVal(gotRaw)}`); break;
            }
          } else if (mode === 3) {
            const expCount = acc.set.size;
            if (isNullish(gotRaw) || Number(gotRaw) !== expCount) {
              errs.push(`count_distinct parity violation group=${JSON.stringify(gk)}: expected ${expCount} got ${encodeVal(gotRaw)}`); break;
            }
          } else if (mode === 4) {
            if (acc.count === 0) {
              if (!isNullish(gotRaw)) { errs.push(`MIN parity violation group=${JSON.stringify(gk)}: expected NULL got ${encodeVal(gotRaw)}`); break; }
            } else if (isNullish(gotRaw) || Number(gotRaw) !== acc.min) {
              errs.push(`MIN parity violation group=${JSON.stringify(gk)}: expected ${acc.min} got ${encodeVal(gotRaw)}`); break;
            }
          } else if (mode === 5) {
            if (acc.count === 0) {
              if (!isNullish(gotRaw)) { errs.push(`MAX parity violation group=${JSON.stringify(gk)}: expected NULL got ${encodeVal(gotRaw)}`); break; }
            } else if (isNullish(gotRaw) || Number(gotRaw) !== acc.max) {
              errs.push(`MAX parity violation group=${JSON.stringify(gk)}: expected ${acc.max} got ${encodeVal(gotRaw)}`); break;
            }
          }
        }
      }
    }
  }

  // Exact count_if & count_all parity with bijective group-set check
  if (c.count_if_col >= 0 && c.count_total_col >= 0) {
    counters.countIfChecks++;
    if (c.count_if_pred_kind >= 0 && c.pre_obs_sql) {
      let preRows;
      try {
        preRows = db.prepare(c.pre_obs_sql).all();
      } catch (e) {
        errs.push(`count_if pre_obs SQL error: ${e.message}`);
        return errs;
      }
      const gLen = c.pre_obs_grp_len;
      const grpCols = Array.from({ length: gLen }, (_, i) => i);
      const expByGrp = new Map();
      if (gLen === 0 && preRows.length === 0) {
        expByGrp.set("", { all: 0, matched: 0 });
      }
      for (let r = 0; r < preRows.length; r++) {
        const pr = preRows[r];
        const gk = gLen === 0 ? "" : tupleKey(pr, grpCols);
        if (!expByGrp.has(gk)) expByGrp.set(gk, { all: 0, matched: 0 });
        const acc = expByGrp.get(gk);
        acc.all += 1;
        if (evalCountIfPred(c.count_if_pred_kind, pr, gLen)) acc.matched += 1;
      }
      const obsGrpCols = Array.from({ length: gLen }, (_, i) => i);
      const seenObsGrps = new Map();
      for (let r = 0; r < obsRows.length; r++) {
        const orow = obsRows[r];
        const gk = gLen === 0 ? "" : tupleKey(orow, obsGrpCols);
        if (seenObsGrps.has(gk)) {
          errs.push(`count_if duplicate output group violation: group=${JSON.stringify(gk)}`);
          break;
        }
        seenObsGrps.set(gk, { nif: orow[`c${c.count_if_col}`], ntot: orow[`c${c.count_total_col}`] });
      }
      if (errs.length === 0) {
        for (const gk of expByGrp.keys()) {
          if (!seenObsGrps.has(gk)) { errs.push(`count_if missing output group: ${JSON.stringify(gk)}`); break; }
        }
      }
      if (errs.length === 0) {
        for (const gk of seenObsGrps.keys()) {
          if (!expByGrp.has(gk)) { errs.push(`count_if extra output group: ${JSON.stringify(gk)}`); break; }
        }
      }
      if (errs.length === 0) {
        for (const [gk, acc] of expByGrp.entries()) {
          const got = seenObsGrps.get(gk);
          if (isNullish(got.nif) || isNullish(got.ntot)) {
            errs.push(`count_if NULL violation group=${JSON.stringify(gk)}: n_if=${encodeVal(got.nif)} n_all=${encodeVal(got.ntot)}`);
            break;
          }
          if (Number(got.ntot) !== acc.all || Number(got.nif) !== acc.matched) {
            errs.push(`count_if parity violation group=${JSON.stringify(gk)}: expected (${acc.matched}/${acc.all}) got (${got.nif}/${got.ntot})`);
            break;
          }
        }
      }
    } else {
      for (let r = 0; r < obsRows.length; r++) {
        const nif = obsRows[r][`c${c.count_if_col}`];
        const ntot = obsRows[r][`c${c.count_total_col}`];
        if (isNullish(nif) || isNullish(ntot)) {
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
  }

  return errs;
}

function runIndependentGoldenChecks(casesByFamily) {
  const errs = [];
  const goldenDb = makeDb("golden_hand", {
    sites: [["S1", "Alpha", "east"], ["S2", "Beta", "west"]],
    devs: [["d1", "S1", null, "g1", 10, "up"], ["d2", "S2", null, "g2", 20, "down"]],
    kpis: [],
    edges: [["d1", "S1"], ["d1", "S2"], ["d2", "S2"]],
    raws: [],
    powers: [["d1", 1, 100, 50, 100], ["d2", 1, 300, 60, 300]],
  });
  const byId = new Map();
  for (const cs of Object.values(casesByFamily)) {
    for (const c of cs) byId.set(c.id, c);
  }
  const recover = byId.get("measure/recover/L=F/sum_ts");
  if (!recover || !recover.sql_obs) errs.push("golden: missing measure/recover/L=F/sum_ts");
  else {
    const rows = goldenDb.db.prepare(recover.sql_obs).all();
    if (rows.length !== 1 || Number(rows[0][`c${recover.measure_agg_col}`]) !== 400) {
      errs.push(`golden: measure/recover/L=F/sum_ts expected [{c${recover.measure_agg_col}:400}], got ${JSON.stringify(rows)}`);
    }
  }
  const meanG = byId.get("measure/base/mean_watts_global");
  if (!meanG || !meanG.sql_obs) errs.push("golden: missing measure/base/mean_watts_global");
  else {
    const rows = goldenDb.db.prepare(meanG.sql_obs).all();
    if (rows.length !== 1 || Math.abs(Number(rows[0][`c${meanG.measure_agg_col}`]) - 200) > 1e-9) {
      errs.push(`golden: measure/base/mean_watts_global expected 200, got ${JSON.stringify(rows)}`);
    }
  }
  // All-NULL group B + valid group A (100)
  const nullGrpDb = makeDb("golden_null_grp", {
    sites: [],
    devs: [["dA", null, null, "A", 1, "up"], ["dB", null, null, "B", 1, "up"]],
    kpis: [],
    edges: [],
    raws: [],
    powers: [["dA", 1, 100, 10, 100], ["dB", 1, null, 20, null]],
  });
  const sumGrpTs = byId.get("measure/n1_dev/L=F/sum_grp_ts");
  if (!sumGrpTs || !sumGrpTs.sql_obs) errs.push("golden: missing measure/n1_dev/L=F/sum_grp_ts");
  else {
    const rows = nullGrpDb.db.prepare(sumGrpTs.sql_obs).all();
    const got = new Map(rows.map((r) => [r.c0, r[`c${sumGrpTs.measure_agg_col}`]]));
    if (got.size !== 2 || Number(got.get("A")) !== 100 || !got.has("B") || !isNullish(got.get("B"))) {
      errs.push(`golden: all-NULL group B expected {A:100, B:null}, got ${JSON.stringify(rows)}`);
    }
  }
  // Empty table invariants: global SUM -> 1 row (NULL), global count_if -> 1 row (0/0), grouped SUM -> 0 rows
  const emptyDb = DBS[0].db;
  const sumGlobal = byId.get("measure/base/sum_watts_global_ts1");
  if (sumGlobal && sumGlobal.sql_obs) {
    const rows = emptyDb.prepare(sumGlobal.sql_obs).all();
    if (rows.length !== 1 || !isNullish(rows[0][`c${sumGlobal.measure_agg_col}`])) {
      errs.push(`golden: empty global SUM expected 1 row NULL, got ${JSON.stringify(rows)}`);
    }
  } else errs.push("golden: missing measure/base/sum_watts_global_ts1");
  const cifGlobal = byId.get("count_if/s=0/g=0/p=0");
  if (cifGlobal && cifGlobal.sql_obs) {
    const rows = emptyDb.prepare(cifGlobal.sql_obs).all();
    if (rows.length !== 1 || Number(rows[0][`c${cifGlobal.count_total_col}`]) !== 0 || Number(rows[0][`c${cifGlobal.count_if_col}`]) !== 0) {
      errs.push(`golden: empty global count_if expected 1 row (0/0), got ${JSON.stringify(rows)}`);
    }
  } else errs.push("golden: missing count_if/s=0/g=0/p=0");
  const sumGrouped = byId.get("measure/base/sum_watts_by_ts");
  if (sumGrouped && sumGrouped.sql_obs) {
    const rows = emptyDb.prepare(sumGrouped.sql_obs).all();
    if (rows.length !== 0) errs.push(`golden: empty grouped SUM expected 0 rows, got ${JSON.stringify(rows)}`);
  } else errs.push("golden: missing measure/base/sum_watts_by_ts");

  // Multi-level member_barrier exact partition, ancestor predicate conjunction,
  // 3x3 Cartesian grid, direct scan == is_member == narrow, A\B, LEFT JOIN, and 3VL NULL assertions.
  // Expected sets are computed independently from raw rows (never calling set_algebra).
  const mbCases = casesByFamily.member_barrier ?? [];
  const mbById = new Map(mbCases.map((c) => [c.id, c]));
  const advDb = DBS.find((d) => d.name === "nulls_and_ties")?.db;
  if (advDb && mbCases.length > 0) {
    const netRows = advDb.prepare("SELECT id, grp, score FROM t_mnet").all();
    const ponRows = advDb.prepare("SELECT id, grp, score, cls, tier FROM t_mpon").all();
    const srcRows = advDb.prepare("SELECT src_id, tgt_id FROM t_msrc").all();
    const allRows = [
      ...netRows.map((r) => ({ id: r.id, grp: r.grp, arm: "net", cls: null, tier: null })),
      ...ponRows.map((r) => ({ id: r.id, grp: r.grp, arm: "pon", cls: r.cls, tier: r.tier })),
    ];
    const idsOf = (predFn) => allRows.filter(predFn).map((r) => String(r.id)).sort();
    const isNet = (r) => r.arm === "net";
    const isPon = (r) => r.arm === "pon";
    const isOlt = (r) => r.arm === "pon" && r.cls === "OLT";
    const isCore = (r) => r.arm === "pon" && r.cls === "OLT" && r.tier === "CORE";
    const isOnu = (r) => r.arm === "pon" && r.cls === "ONU";
    const isManaged = (r) => isNet(r) || isOlt(r) || isOnu(r);
    const allIds = idsOf(() => true);

    const getIds = (id) => {
      const c = mbById.get(id);
      if (!c || !c.sql_obs) { errs.push(`golden: missing ${id}`); return null; }
      return advDb.prepare(c.sql_obs).all().map((r) => String(r.c0)).sort();
    };
    const expectIds = (id, expected) => {
      const got = getIds(id);
      if (!got) return;
      if (JSON.stringify(got) !== JSON.stringify(expected)) {
        errs.push(`golden: ${id} expected=${JSON.stringify(expected)} got=${JSON.stringify(got)}`);
      }
    };
    expectIds("mb/pos/is_net", idsOf(isNet));
    expectIds("mb/pos/not_net", idsOf((r) => !isNet(r)));
    expectIds("mb/pos/is_pon", idsOf(isPon));
    expectIds("mb/pos/not_pon", idsOf((r) => !isPon(r)));
    expectIds("mb/pos/is_olt", idsOf(isOlt));
    expectIds("mb/pos/not_olt", idsOf((r) => !isOlt(r)));
    expectIds("mb/pos/is_core", idsOf(isCore));
    expectIds("mb/pos/not_core", idsOf((r) => !isCore(r)));
    expectIds("mb/pos/is_onu", idsOf(isOnu));
    expectIds("mb/pos/not_onu", idsOf((r) => !isOnu(r)));
    expectIds("mb/pos/olt_then_core", idsOf((r) => isOlt(r) && isCore(r)));
    expectIds("mb/pos/core_then_olt", idsOf((r) => isCore(r) && isOlt(r)));
    expectIds("mb/pos/olt_then_not_core", idsOf((r) => isOlt(r) && !isCore(r)));
    expectIds("mb/pos/not_core_then_olt", idsOf((r) => !isCore(r) && isOlt(r)));
    expectIds("mb/pos/olt_not_core_then_olt", idsOf((r) => isOlt(r) && !isCore(r)));
    expectIds("mb/pos/olt_not_core_then_core_empty", []);
    expectIds("mb/pos/narrow_olt_then_core", idsOf(isCore));
    expectIds("mb/pos/narrow_core_then_olt", idsOf(isCore));
    expectIds("mb/pos/narrow_managed_then_is_core", idsOf((r) => isManaged(r) && isCore(r)));
    expectIds("mb/pos/not_core_then_narrow_managed", idsOf((r) => !isCore(r) && isManaged(r)));
    expectIds("mb/pos/contradiction_empty", []);
    expectIds("mb/pos/noop_distinct_then_is_core", idsOf(isCore));
    expectIds("mb/pos/pre_top_per_is_core", idsOf(isCore));
    expectIds("mb/pos/pre_slice_is_core", idsOf(isCore));
    // Direct scan == is_member == narrow cross-entry equivalence
    expectIds("mb/pos/direct_scan_core", idsOf(isCore));
    expectIds("mb/pos/direct_scan_olt", idsOf(isOlt));
    // LEFT JOIN to CORE_OLT preserves unmatched source rows (s2=onu_core, s3=olt_edge, s4=null_core) with NULL right col
    const ljC = mbById.get("mb/pos/left_join_core");
    if (ljC && ljC.sql_obs) {
      const coreSet = new Set(idsOf(isCore));
      const expectedLj = srcRows.map((s) => [s.src_id, coreSet.has(s.tgt_id) ? s.tgt_id : null]).sort();
      const gotLj = advDb.prepare(ljC.sql_obs).all().map((r) => [r.c0, r.c1]).sort();
      if (JSON.stringify(gotLj) !== JSON.stringify(expectedLj)) {
        errs.push(`golden: mb/pos/left_join_core expected=${JSON.stringify(expectedLj)} got=${JSON.stringify(gotLj)}`);
      }
    } else errs.push("golden: missing mb/pos/left_join_core");
    // Disjointness + union recovery for CORE_OLT
    const posCore = getIds("mb/pos/is_core") ?? [];
    const negCore = getIds("mb/pos/not_core") ?? [];
    if (posCore.some((x) => negCore.includes(x))) errs.push("golden: CORE_OLT pos/neg overlap");
    if (JSON.stringify([...posCore, ...negCore].sort()) !== JSON.stringify(allIds)) errs.push("golden: CORE_OLT union did not recover all rows");
    // pre_gc_not_core: independent group counts over !isCore
    const gcC = mbById.get("mb/pos/pre_gc_not_core");
    if (gcC && gcC.sql_obs) {
      const grpCounts = new Map();
      for (const r of allRows.filter((x) => !isCore(x))) {
        grpCounts.set(r.grp, (grpCounts.get(r.grp) ?? 0) + 1);
      }
      const expectedGc = [...grpCounts.entries()].sort();
      const gcRows = advDb.prepare(gcC.sql_obs).all().map((r) => [r.c0, Number(r.c1)]).sort();
      if (JSON.stringify(gcRows) !== JSON.stringify(expectedGc)) {
        errs.push(`golden: mb/pos/pre_gc_not_core expected ${JSON.stringify(expectedGc)} got ${JSON.stringify(gcRows)}`);
      }
    } else errs.push("golden: missing mb/pos/pre_gc_not_core");
    // narrow_opt_partial_subset: must preserve ALL rows (incl. non-trait PON rows) and return NULL alarm_ref for non-managed rows
    const noC = mbById.get("mb/pos/narrow_opt_partial_subset");
    if (noC && noC.sql_obs) {
      const expectedOpt = allRows.map((r) => [r.id, isManaged(r) ? r.id : null]).sort();
      const gotOpt = advDb.prepare(noC.sql_obs).all().map((r) => [r.c0, r.c1]).sort();
      if (JSON.stringify(gotOpt) !== JSON.stringify(expectedOpt)) {
        errs.push(`golden: mb/pos/narrow_opt_partial_subset expected=${JSON.stringify(expectedOpt)} got=${JSON.stringify(gotOpt)}`);
      }
    } else errs.push("golden: missing mb/pos/narrow_opt_partial_subset");
  }
  return errs;
}

const EXPECTED_COVERAGE = {
  fd_join_ref: {
    minTotal: 104,
    requiredIds: [
      "assoc/r=0/L=F/none",
      "resolve/disj=T/L=T/f_alpha",
      "null_pad_fd/coal_ps/L=T",
    ],
    prefixes: {
      "assoc/r=0/": 16,
      "assoc/r=1/": 10,
      "resolve/disj=F/": 16,
      "resolve/disj=T/": 16,
      "priority/L=F/": 8,
      "priority/L=T/": 8,
      "via/v=0/": 16,
      "via/v=1/": 12,
      "null_pad_fd/coal_ps/": 2,
    },
  },
  scalar_chain: {
    minTotal: 25,
    requiredIds: [
      "scalar/single/least_pb",
      "scalar/chain2/none",
      "scalar/chain_cw/ord",
    ],
    prefixes: {
      "scalar/single/": 12,
      "scalar/chain2/": 4,
      "scalar/chain3/": 5,
      "scalar/chain_cw/": 4,
    },
  },
  bounds_order: {
    minTotal: 44,
    requiredIds: [
      "bounds/ds=1/none",
      "bounds/ds=2/gc_grp",
      "bounds/ds=4/top_per",
    ],
    prefixes: {
      "bounds/ds=1/": 16,
      "bounds/ds=2/": 15,
      "bounds/ds=4/": 13,
    },
  },
  measure_fanout: {
    minTotal: 149,
    requiredIds: [
      "measure/base/sum_watts_by_ts",
      "measure/recover/L=F/sum_ts",
      "measure/recover/L=T/sum_ts",
      "p0_via_fanned/plain/sum_ts",
      "p0_via_fanned/neg/fanned_sum_ts",
      "p0_via_fanned/recover_distinct/sum_ts",
      "p0_via_fanned/recover_fixed_site/sum_ts",
    ],
    prefixes: {
      "measure/base/": 8,
      "measure/neg/": 17,
      "measure/n1_dev/": 6,
      "measure/via_n1/": 4,
      "measure/recover/": 2,
      "measure/padded_left/": 2,
      "count_if/s=0/": 21,
      "count_if/s=1/": 21,
      "count_if/s=2/": 21,
      "count_if/s=3/": 21,
      "cd/s=0/": 2,
      "cd/s=1/": 2,
      "cd/s=2/": 2,
      "cd/s=3/": 2,
      "cd/s=4/": 3,
      "cd/s=5/": 3,
      "via_1n/fwd/": 4,
      "via_1n/rev/": 4,
      "p0_via_fanned/plain/": 1,
      "p0_via_fanned/neg/": 1,
      "p0_via_fanned/recover_distinct/": 1,
      "p0_via_fanned/recover_fixed_site/": 1,
    },
  },
  member_barrier: {
    minTotal: 42,
    requiredIds: [
      "mb/pos/is_core",
      "mb/pos/not_core",
      "mb/pos/direct_scan_core",
      "mb/pos/direct_scan_olt",
      "mb/pos/left_join_core",
      "mb/pos/olt_then_core",
      "mb/pos/core_then_olt",
      "mb/pos/olt_not_core_then_olt",
      "mb/pos/olt_not_core_then_core_empty",
      "mb/pos/narrow_olt_then_core",
      "mb/pos/narrow_core_then_olt",
      "mb/pos/narrow_opt_partial_subset",
      "mb/neg/top_per_then_is_member",
      "mb/neg/wide_per_then_is_member",
      "mb/neg/slice_then_is_member",
      "mb/neg/distinct_then_is_member",
      "mb/neg/group_count_then_narrow",
      "mb/neg/slice_then_narrow_opt",
      "mb/neg/distinct_then_narrow_opt",
      "mb/neg/group_count_then_narrow_opt",
    ],
    prefixes: {
      "mb/pos/": 29,
      "mb/neg/": 13,
    },
  },
  repr_wire: {
    minTotal: 19,
    requiredIds: [
      "repr/scan_all",
      "repr/groupby_cls_must_canon",
      "repr/distinct_without_pk",
      "repr/order_by_ord_h",
      "repr/order_by_h_only",
      "repr/join_pk_fd_groupby",
      "repr/project_scalars_only_has_cls",
      "repr_vp/explicit_tie_h",
      "repr_vp/explicit_tie_h_only",
      "repr_vp/auto_tie_h",
      "repr_vp/auto_tie_h_only",
      "repr_vp/paged_ties_h",
      "repr_vp/left_unique_disp",
      "repr_vp/left_fanout_disp",
    ],
    prefixes: {
      "repr/": 12,
      "repr_vp/": 7,
    },
  },
  join_cert: {
    minTotal: 11,
    requiredIds: [
      "jcert/p_to_s_fwd_1n",
      "jcert/s_to_p_rev_n1",
      "jcert/swapped_rev_1n",
      "jcert/self_fwd_1n",
      "jcert/self_rev_n1",
      "jcert/ref_only_key",
      "jcert/comp_partial_key",
      "jcert/chain_on_dep",
      "jcert/resolve_empty_left",
      "jcert/resolve_empty_inner",
      "jcert/resolve_empty_inner_ambig",
    ],
    prefixes: {
      "jcert/": 11,
    },
  },
};

function checkCoverageDegradation(casesByFamily) {
  const errs = [];
  for (const [fam, spec] of Object.entries(EXPECTED_COVERAGE)) {
    const cases = casesByFamily[fam] ?? [];
    if (cases.length < spec.minTotal) {
      errs.push(`coverage degradation: family=${fam} expected>=${spec.minTotal} got=${cases.length} (dropped ${spec.minTotal - cases.length})`);
    }
    const seenIds = new Set();
    for (const c of cases) {
      if (seenIds.has(c.id)) {
        errs.push(`duplicate case id in family=${fam}: ${c.id}`);
      }
      seenIds.add(c.id);
    }
    for (const [pfx, minCount] of Object.entries(spec.prefixes)) {
      const got = cases.filter((c) => c.id.startsWith(pfx)).length;
      if (got < minCount) {
        errs.push(`coverage degradation: family=${fam} prefix=${pfx} expected>=${minCount} got=${got} (dropped ${minCount - got})`);
      }
    }
    for (const reqId of spec.requiredIds ?? []) {
      if (!seenIds.has(reqId)) {
        errs.push(`missing required anchor id: family=${fam} id=${reqId}`);
      }
    }
  }
  return errs;
}

function buildBaselineCoverageCases() {
  const out = {};
  for (const [fam, spec] of Object.entries(EXPECTED_COVERAGE)) {
    const reqByPfx = {};
    for (const id of spec.requiredIds ?? []) {
      const pfx = Object.keys(spec.prefixes).find((p) => id.startsWith(p));
      if (pfx) {
        reqByPfx[pfx] = reqByPfx[pfx] ?? [];
        reqByPfx[pfx].push(id);
      }
    }
    const cases = [];
    for (const [pfx, n] of Object.entries(spec.prefixes)) {
      const reqs = reqByPfx[pfx] ?? [];
      for (const id of reqs) cases.push({ id });
      for (let i = reqs.length; i < n; i++) cases.push({ id: `${pfx}case_${i}` });
    }
    out[fam] = cases;
  }
  return out;
}

function runVerifierSelfTest() {
  const mkCounters = () => ({ fdChecks: 0, fdRepeatedLhs: 0, fdAllNullCollision: 0, fdNonTrivialRhs: 0, ukChecks: 0, nullChecks: 0, boundChecks: 0, orderChecks: 0, orderDirChecks: 0, extChecks: 0, measureChecks: 0, rejectChecks: 0, countIfChecks: 0 });
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE t (k TEXT, g TEXT, v INTEGER); INSERT INTO t VALUES ('k1','A',100),('k2','B',NULL);`);
  const results = [];
  const expectFail = (name, fn) => {
    const e = fn();
    if (e.length === 0) results.push({ name, ok: false, msg: "FAULT NOT CAUGHT (returned 0 errors)" });
    else results.push({ name, ok: true, msg: e[0] });
  };
  // 1. Positive accept seed returning Err
  expectFail("positive_seed_failed", () => checkCaseOnDb({
    id: "measure/double/sum_then_sum",
    seed_expected: "accept",
    is_neg_sentinel: false,
    obs_error: "expected accept seed failed: boom",
  }, "selftest", db, mkCounters()));
  // 2. Negative seed rejecting with wrong error code
  expectFail("wrong_reject_error_code", () => checkCaseOnDb({
    id: "measure/neg/fanout_edge/L=F/sum_ts",
    seed_expected: "reject",
    is_neg_sentinel: true,
    must_reject_failed: false,
    expected_err_code: "query-reduction",
    expected_err_substr: "at most one",
    actual_err_code: "unknown-field",
    actual_err_msg: "field not found",
  }, "selftest", db, mkCounters()));
  // 3. Valid SUM case with cleared pre_obs_sql
  expectFail("missing_pre_obs_sql", () => checkCaseOnDb({
    id: "measure/base/sum_watts_by_ts",
    seed_expected: "accept",
    is_neg_sentinel: false,
    obs_error: "",
    pre_obs_required: true,
    pre_obs_sql: "",
    pre_obs_error: "",
    sql_raw: "SELECT g, SUM(v) FROM t GROUP BY g",
    sql_obs: "SELECT g AS c0, SUM(v) AS c1 FROM t GROUP BY g",
    measure_agg_mode: 1,
    measure_agg_col: 1,
  }, "selftest", db, mkCounters()));
  // 4a. Missing all-NULL group B
  const baseSum = {
    id: "selftest/sum",
    seed_expected: "accept",
    is_neg_sentinel: false,
    obs_error: "",
    num_cols: 2,
    fds: [], unique_keys: [], nonnull_cols: [], known_null_cols: [],
    has_bound_upper: false, bound_upper: 0, into_one_ok: false, into_opt_ok: false,
    ordered_total: false, order_cols: [], order_dirs: [], order_nulls_first: [],
    has_row_key: false, check_extremum: false, ext_lo_col: -1, ext_hi_col: -1, ext_a_col: -1, ext_b_col: -1,
    pre_obs_required: true,
    pre_obs_sql: "SELECT k AS c0, g AS c1, v AS c2 FROM t",
    pre_obs_error: "",
    pre_obs_key_len: 1, pre_obs_grp_len: 1,
    measure_agg_mode: 1, measure_agg_col: 1,
    count_if_col: -1, count_total_col: -1, count_if_pred_kind: -1,
  };
  expectFail("missing_all_null_group_B", () => checkCaseOnDb({
    ...baseSum,
    sql_raw: "SELECT g AS c0, SUM(v) AS c1 FROM t WHERE g = 'A' GROUP BY g",
    sql_obs: "SELECT g AS c0, SUM(v) AS c1 FROM t WHERE g = 'A' GROUP BY g",
  }, "selftest", db, mkCounters()));
  // 4b. Extra spurious group C
  expectFail("extra_group_C", () => checkCaseOnDb({
    ...baseSum,
    sql_raw: "SELECT g AS c0, SUM(v) AS c1 FROM t GROUP BY g UNION ALL SELECT 'C' AS c0, NULL AS c1",
    sql_obs: "SELECT g AS c0, SUM(v) AS c1 FROM t GROUP BY g UNION ALL SELECT 'C' AS c0, NULL AS c1",
  }, "selftest", db, mkCounters()));
  // 4c. Duplicate output group A
  expectFail("duplicate_group_A", () => checkCaseOnDb({
    ...baseSum,
    sql_raw: "SELECT g AS c0, SUM(v) AS c1 FROM t GROUP BY g UNION ALL SELECT 'A' AS c0, 100 AS c1",
    sql_obs: "SELECT g AS c0, SUM(v) AS c1 FROM t GROUP BY g UNION ALL SELECT 'A' AS c0, 100 AS c1",
  }, "selftest", db, mkCounters()));
  // 5 (7th injection): pre-join failure drops a batch of 10 downstream cases before registration
  expectFail("pre_join_batch_disappeared", () => {
    const baseline = buildBaselineCoverageCases();
    const baseErrs = checkCoverageDegradation(baseline);
    if (baseErrs.length > 0) {
      return []; // baseline itself broken -> fail self-test loudly
    }
    const dropped = {
      ...baseline,
      measure_fanout: baseline.measure_fanout.filter(
        (c) => !c.id.startsWith("measure/n1_dev/") && !c.id.startsWith("measure/via_n1/")
      ),
    };
    return checkCoverageDegradation(dropped);
  });
  // 6 (8th injection): swap a required anchor ID for a same-prefix synthetic ID (counts stay identical!)
  expectFail("equal_count_id_swap", () => {
    const baseline = buildBaselineCoverageCases();
    const swapped = {
      ...baseline,
      measure_fanout: baseline.measure_fanout.map((c) =>
        c.id === "p0_via_fanned/recover_distinct/sum_ts"
          ? { id: "p0_via_fanned/recover_distinct/unrelated_filler" }
          : c
      ),
    };
    return checkCoverageDegradation(swapped);
  });

  // 7 (9th injection): drop a member_barrier anchor ID
  expectFail("member_barrier_anchor_missing", () => {
    const baseline = buildBaselineCoverageCases();
    const swapped = {
      ...baseline,
      member_barrier: baseline.member_barrier.map((c) =>
        c.id === "mb/neg/top_per_then_is_member"
          ? { id: "mb/neg/unrelated_filler" }
          : c
      ),
    };
    return checkCoverageDegradation(swapped);
  });
  const expectFailMatch = (name, substr, fn) => {
    const e = fn();
    const hit = e.find((msg) => msg.includes(substr));
    if (!hit) results.push({ name, ok: false, msg: `FAULT NOT CAUGHT WITH '${substr}' (got: ${JSON.stringify(e.slice(0, 2))})` });
    else results.push({ name, ok: true, msg: hit });
  };
  // 8 (10th injection): missing ancestor predicate (only tier='CORE') leaks onu_core & null_core
  expectFailMatch("mb_missing_ancestor_pred", "mb/pos/direct_scan_core expected=", () => {
    const fakeCases = {
      member_barrier: [
        { id: "mb/pos/direct_scan_core", sql_obs: "SELECT id AS c0 FROM t_mpon WHERE tier = 'CORE'" },
      ],
    };
    return runIndependentGoldenChecks(fakeCases);
  });
  // 9 (11th injection): bare NOT(cls='OLT' AND tier='CORE') drops NULL classification rows
  expectFailMatch("mb_bare_not_drops_null", "mb/pos/not_core expected=", () => {
    const fakeCases = {
      member_barrier: [
        {
          id: "mb/pos/not_core",
          sql_obs: "SELECT id AS c0 FROM t_mnet UNION ALL SELECT id AS c0 FROM t_mpon WHERE NOT (cls = 'OLT' AND tier = 'CORE')",
        },
      ],
    };
    return runIndependentGoldenChecks(fakeCases);
  });
  // 10 (12th injection): pushing member filter before top_per instead of rejecting
  expectFail("mb_pushdown_before_top_per", () => checkNegSentinel({
    id: "mb/neg/top_per_then_is_member",
    seed_expected: "reject",
    is_neg_sentinel: true,
    must_reject_failed: true,
    expected_err_substr: "barrier",
    actual_err_msg: "",
  }, mkCounters()));
  // 11 (13th injection): ID-only intersection returns empty for PON_OLT & CORE_OLT
  expectFailMatch("mb_id_only_intersection", "mb/pos/olt_then_core expected=", () => {
    const fakeCases = {
      member_barrier: [
        { id: "mb/pos/olt_then_core", sql_obs: "SELECT NULL AS c0 WHERE 0" },
      ],
    };
    return runIndependentGoldenChecks(fakeCases);
  });
  // 12 (14th injection): illegal RawWire under GROUP BY cls splits NULL and dirty wire
  expectFailMatch("repr_groupby_without_pk", "repr row mismatch", () => {
    const rdb = makeReprDb();
    const errs = checkReprWireCase(rdb, {
      id: "inj/groupby_cls",
      sql_canon: `SELECT cls, COUNT(*) AS n FROM (SELECT CASE _b.cls_raw WHEN 'sw1' THEN 'Switch' WHEN 'sw2' THEN 'Switch' ELSE NULL END AS cls FROM t_ra _b) GROUP BY cls`,
      sql_raw: `SELECT cls_raw AS cls, COUNT(*) AS n FROM t_ra GROUP BY cls_raw`,
      wire_decodes: [{ col_name: "cls", wire_kind: "String", entries: [["sw1", "Switch"], ["sw2", "Switch"]], fallback: null }],
      ordered: false,
      expected_deferred: false,
    });
    rdb.close();
    return errs;
  });
  // 13 (15th injection): illegal RawWire under SELECT DISTINCT cls emits duplicate decoded rows
  expectFailMatch("repr_distinct_without_pk", "repr row mismatch", () => {
    const rdb = makeReprDb();
    const errs = checkReprWireCase(rdb, {
      id: "inj/distinct_cls",
      sql_canon: `SELECT DISTINCT CASE _b.cls_raw WHEN 'sw1' THEN 'Switch' WHEN 'sw2' THEN 'Switch' ELSE NULL END AS cls FROM t_ra _b`,
      sql_raw: `SELECT DISTINCT cls_raw AS cls FROM t_ra`,
      wire_decodes: [{ col_name: "cls", wire_kind: "String", entries: [["sw1", "Switch"], ["sw2", "Switch"]], fallback: null }],
      ordered: false,
      expected_deferred: false,
    });
    rdb.close();
    return errs;
  });
  // 14 (16th injection): repr_wire anchor missing caught by coverage gate
  expectFailMatch("repr_wire_anchor_missing", "missing required anchor id: family=repr_wire id=repr_vp/explicit_tie_h", () => {
    const cases = buildBaselineCoverageCases();
    cases.repr_wire = cases.repr_wire.filter((c) => c.id !== "repr_vp/explicit_tie_h");
    return checkCoverageDegradation(cases);
  });
  // 15 (17th injection): viewport tie-breaker kept raw changes dirty-99 sort order vs canonical NULLS FIRST
  expectFailMatch("repr_vp_tie_order_mismatch", "repr row mismatch", () => {
    const rdb = makeReprDb();
    const errs = checkReprWireCase(rdb, {
      id: "inj/vp_tie_order_h",
      sql_canon: `SELECT id, CASE h WHEN 1 THEN 1 WHEN 2 THEN 2 ELSE NULL END AS h FROM t_ra ORDER BY CASE h WHEN 1 THEN 1 WHEN 2 THEN 2 ELSE NULL END ASC, id ASC LIMIT :__dari_viewport_limit OFFSET :__dari_viewport_offset`,
      sql_raw: `SELECT id, h FROM t_ra ORDER BY h ASC, id ASC LIMIT :__dari_viewport_limit OFFSET :__dari_viewport_offset`,
      total_canon: "",
      total_raw: "",
      wire_decodes: [{ col_name: "h", wire_kind: "Int", entries: [["1", "1"], ["2", "2"]], fallback: null }],
      ordered: true,
      expected_deferred: false,
    });
    rdb.close();
    return errs;
  });
  // 16 (18th injection): issuer falsely marks a 2-match 1:N edge as LeftUnique
  expectFailMatch("join_cert_issuer_fanout_m2", "direction=fwd left_id=1", () => {
    const jdb = makeJoinCertDb();
    const errs = checkJoinCertCase(jdb, {
      id: "inj/p_to_s_fwd_1n",
      direction: "fwd",
      rel_name: "P_TO_S",
      is_left: true,
      issued_left_unique: true,
      sql_ref: "SELECT id FROM jc_p",
      sql_opt: "SELECT id FROM jc_p",
      count_ref: "SELECT COUNT(*) FROM jc_p",
      count_opt: "SELECT COUNT(*) FROM jc_p",
      sum_ref: "", sum_opt: "",
      match_count_sql: "SELECT l.id AS left_id, COUNT(r.id) AS m, COALESCE(GROUP_CONCAT(r.id, ','), '') AS right_ids FROM jc_p l LEFT JOIN jc_p r ON l.id = r.parent_id AND r.kind = 'child' GROUP BY l.id",
      ordered: false,
    }, { issued: 0, conservativeKept: 0, pruned: 0 });
    jdb.close();
    return errs;
  });
  // 17 (19th injection): INNER resolve empty-pick elided right join returns unmatched row 9
  expectFailMatch("resolve_ref_inner_empty_elide", "join_cert row mismatch", () => {
    const jdb = makeJoinCertDb();
    const errs = checkJoinCertCase(jdb, {
      id: "inj/resolve_empty_inner",
      direction: "fwd",
      rel_name: "RESOLVE_EMPTY",
      is_left: false,
      issued_left_unique: false,
      sql_ref: "SELECT l.id FROM jc_l l INNER JOIN jc_r r ON l.fk1 = r.id",
      sql_opt: "SELECT id FROM jc_l",
      count_ref: "", count_opt: "", sum_ref: "", sum_opt: "",
      match_count_sql: "SELECT l.id AS left_id, COUNT(r.id) AS m, COALESCE(GROUP_CONCAT(r.id, ','), '') AS right_ids FROM jc_l l LEFT JOIN jc_r r ON l.fk1 = r.id GROUP BY l.id",
      ordered: false,
    }, { issued: 0, conservativeKept: 0, pruned: 0 });
    jdb.close();
    return errs;
  });
  // 18 (20th injection): viewport total_raw drops 1:N fanout LEFT JOIN -> wrong total count
  expectFailMatch("repr_vp_total_fanout_mismatch", "total count mismatch", () => {
    const rdb = makeReprDb();
    const errs = checkReprWireCase(rdb, {
      id: "inj/vp_total_fanout",
      sql_canon: `SELECT l.id FROM t_ra l LEFT JOIN t_rlink r ON l.id = r.dev_id ORDER BY l.id ASC LIMIT :__dari_viewport_limit OFFSET :__dari_viewport_offset`,
      sql_raw: `SELECT l.id FROM t_ra l LEFT JOIN t_rlink r ON l.id = r.dev_id ORDER BY l.id ASC LIMIT :__dari_viewport_limit OFFSET :__dari_viewport_offset`,
      total_canon: `SELECT COUNT(*) AS total FROM (SELECT l.id FROM t_ra l LEFT JOIN t_rlink r ON l.id = r.dev_id)`,
      total_raw: `SELECT COUNT(*) AS total FROM t_ra`,
      wire_decodes: [],
      ordered: true,
      expected_deferred: false,
    });
    rdb.close();
    return errs;
  });

  // 19 (21st injection): optional trait narrow leaks non-trait subset value instead of NULL
  expectFailMatch("mb_narrow_opt_leaks_non_trait", "mb/pos/narrow_opt_partial_subset expected=", () => {
    const fakeCases = {
      member_barrier: [
        { id: "mb/pos/narrow_opt_partial_subset", sql_obs: "SELECT id AS c0, id AS c1 FROM t_mnet UNION ALL SELECT id AS c0, id AS c1 FROM t_mpon" },
      ],
    };
    return runIndependentGoldenChecks(fakeCases);
  });

  console.log("\nProof Oracle Verifier Fault-Injection Self-Test");
  let failed = 0;
  for (const r of results) {
    console.log(`  [${r.ok ? "PASS" : "FAIL"}] ${r.name}: ${r.msg}`);
    if (!r.ok) failed++;
  }
  if (failed > 0) process.exit(1);
  console.log(`[proof-oracle] ALL ${results.length}/${results.length} FAULT INJECTIONS CAUGHT!`);
  process.exit(0);
}

function makeReprDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE t_ra (id TEXT PRIMARY KEY, cls_raw TEXT, h INTEGER);
    CREATE TABLE t_rb (id TEXT PRIMARY KEY, cls_raw TEXT);
    CREATE TABLE t_rlink (lid TEXT PRIMARY KEY, dev_id TEXT NOT NULL);
    CREATE TABLE t_rc (k_h INTEGER NOT NULL, id TEXT NOT NULL, grp TEXT NOT NULL, cls_raw TEXT, PRIMARY KEY (k_h, id));
    CREATE TABLE t_rd (k_h INTEGER NOT NULL, id TEXT NOT NULL, grp TEXT NOT NULL, PRIMARY KEY (k_h, id));
    INSERT INTO t_ra VALUES
      ('a1', 'sw1', 1),
      ('a2', 'sw2', 2),
      ('a3', 'rt1', 99),
      ('a4', 'unk', NULL),
      ('a5', 'weird_dirty', 1),
      ('a6', NULL, 2);
    INSERT INTO t_rb VALUES
      ('b1', 'raw_ignored');
    INSERT INTO t_rlink VALUES
      ('l1', 'a1'), ('l2', 'a1'), ('l3', 'a5'), ('l4', 'a6'), ('l5', 'b1'), ('l6', 'b1');
    INSERT INTO t_rc VALUES
      (1, 'c1', 'g1', 'sw1'),
      (2, 'c2', 'g1', 'sw2'),
      (99, 'c3', 'g1', 'rt1'),
      (1, 'c4', 'g1', 'weird_dirty');
    INSERT INTO t_rd VALUES
      (99, 'd1', 'g1');
  `);
  return db;
}

function applyWireDecodesToRows(rows, wireDecodes) {
  if (!wireDecodes || wireDecodes.length === 0) return rows;
  const maps = wireDecodes.map((wd) => {
    const isInt = wd.wire_kind === "Int";
    const m = new Map(wd.entries.map(([w, t]) => [isInt ? Number(w) : w, isInt ? Number(t) : t]));
    const fb = wd.fallback === null ? null : (isInt ? Number(wd.fallback) : wd.fallback);
    return { col: wd.col_name, isInt, m, fb };
  });
  return rows.map((row) => {
    const out = { ...row };
    for (const { col, isInt, m, fb } of maps) {
      if (!(col in out)) continue;
      const v = out[col];
      if (v === null) { out[col] = null; continue; }
      const valid = isInt ? Number.isSafeInteger(v) : typeof v === "string";
      out[col] = valid && m.has(v) ? m.get(v) : fb;
    }
    return out;
  });
}

function encReprRows(rows, ordered) {
  const enc = rows.map((r) => JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]])));
  return ordered ? enc : enc.sort();
}

const REPR_VP_WINDOWS = [
  [1, 0], [1, 1], [2, 0], [2, 2], [2, 4], [2, 99],
];

function makeJoinCertDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE jc_p (id TEXT PRIMARY KEY, parent_id TEXT, kind TEXT NOT NULL, val INTEGER NOT NULL, d1_k TEXT);
    CREATE TABLE jc_ref (rid TEXT PRIMARY KEY);
    CREATE TABLE jc_comp (k1 TEXT NOT NULL, k2 TEXT NOT NULL, PRIMARY KEY (k1, k2));
    CREATE TABLE jc_d1 (pk TEXT PRIMARY KEY, pname TEXT);
    CREATE TABLE jc_d2 (pk TEXT PRIMARY KEY, pname TEXT);
    CREATE TABLE jc_l (id TEXT PRIMARY KEY, fk1 TEXT, fk2 TEXT);
    CREATE TABLE jc_r (id TEXT PRIMARY KEY, pname TEXT);
    INSERT INTO jc_p VALUES
      ('1', NULL, 'parent', 10, 'd1a'),
      ('2', '1',  'child',  20, 'd1a'),
      ('3', '1',  'child',  30, 'd1b'),
      ('4', '2',  'child',  40, NULL),
      ('5', NULL, 'parent', 50, 'missing');
    INSERT INTO jc_ref VALUES ('1'), ('10');
    INSERT INTO jc_comp VALUES ('1', 'a'), ('1', 'b'), ('2', 'a');
    INSERT INTO jc_d1 VALUES ('d1a', 'd2a'), ('d1b', 'missing2');
    INSERT INTO jc_d2 VALUES ('d2a', 'FinalA');
    INSERT INTO jc_l VALUES ('l1', 'r1', NULL), ('l2', 'r9', NULL), ('l3', 'r1', 'r2');
    INSERT INTO jc_r VALUES ('r1', 'R1'), ('r2', 'R2');
  `);
  return db;
}

function checkJoinCertCase(db, c, jcStats) {
  const errs = [];
  if (!c.sql_ref || !c.sql_opt || c.sql_ref.startsWith("ERR:") || c.sql_opt.startsWith("ERR:")) {
    return [`join_cert SQL error: ref=${c.sql_ref} opt=${c.sql_opt}`];
  }
  if (c.issued_left_unique) jcStats.issued++;
  else if (c.is_left) jcStats.conservativeKept++;
  if (c.sql_ref.includes("LEFT JOIN") && !c.sql_opt.includes("LEFT JOIN")) jcStats.pruned++;

  // Independent issuer soundness check via raw match_count_sql (no SUT logic)
  if (c.issued_left_unique && c.match_count_sql) {
    const mcRows = db.prepare(c.match_count_sql).all();
    for (const r of mcRows) {
      if (Number(r.m) > 1) {
        errs.push(`unsound LeftUnique issued: direction=${c.direction} left_id=${r.left_id} m=${r.m} right_ids=[${r.right_ids}]`);
        break;
      }
    }
  }

  // Pruner equivalence check (rows, COUNT, SUM)
  const rRef = encReprRows(db.prepare(c.sql_ref).all(), c.ordered);
  const rOpt = encReprRows(db.prepare(c.sql_opt).all(), c.ordered);
  if (JSON.stringify(rRef) !== JSON.stringify(rOpt)) {
    errs.push(`join_cert row mismatch: ref=${JSON.stringify(rRef)} opt=${JSON.stringify(rOpt)}`);
  }
  if (c.count_ref && c.count_opt && !c.count_ref.startsWith("ERR:") && !c.count_opt.startsWith("ERR:")) {
    const cRef = Number(Object.values(db.prepare(c.count_ref).get())[0]);
    const cOpt = Number(Object.values(db.prepare(c.count_opt).get())[0]);
    if (cRef !== cOpt) errs.push(`join_cert COUNT mismatch: ref=${cRef} opt=${cOpt}`);
  }
  if (c.sum_ref && c.sum_opt && !c.sum_ref.startsWith("ERR:") && !c.sum_opt.startsWith("ERR:")) {
    const sRef = Object.values(db.prepare(c.sum_ref).get())[0];
    const sOpt = Object.values(db.prepare(c.sum_opt).get())[0];
    if (sRef !== sOpt) errs.push(`join_cert SUM mismatch: ref=${sRef} opt=${sOpt}`);
  }
  return errs;
}

function checkReprWireCase(db, c) {
  const errs = [];
  if (!c.sql_canon || !c.sql_raw || c.sql_canon.startsWith("ERR:") || c.sql_raw.startsWith("ERR:")) {
    return [`repr SQL error: canon=${c.sql_canon} raw=${c.sql_raw}`];
  }
  if (c.expected_deferred && (!c.wire_decodes || c.wire_decodes.length === 0)) {
    errs.push(`expected wire_decodes.length > 0 for ${c.id}`);
  }
  if (!c.expected_deferred && c.wire_decodes && c.wire_decodes.length > 0) {
    errs.push(`expected canonical (0 wire_decodes) for ${c.id}, got ${JSON.stringify(c.wire_decodes)}`);
  }
  const hasVpTotal = Boolean(c.total_canon || c.total_raw);
  if (!hasVpTotal) {
    const sqlCanon = c.sql_canon
      .replaceAll(":__dari_viewport_limit", "100")
      .replaceAll(":__dari_viewport_offset", "0");
    const sqlRaw = c.sql_raw
      .replaceAll(":__dari_viewport_limit", "100")
      .replaceAll(":__dari_viewport_offset", "0");
    const rCanon = db.prepare(sqlCanon).all();
    const rRaw = applyWireDecodesToRows(db.prepare(sqlRaw).all(), c.wire_decodes);
    const ec = encReprRows(rCanon, c.ordered);
    const er = encReprRows(rRaw, c.ordered);
    if (JSON.stringify(ec) !== JSON.stringify(er)) {
      errs.push(`repr row mismatch: canon=${JSON.stringify(ec)} raw=${JSON.stringify(er)}`);
    }
    return errs;
  }

  // Viewport multi-window pagination + total_sql verification (Review-22 §5)
  const fullCanon = encReprRows(
    db.prepare(c.sql_canon.replaceAll(":__dari_viewport_limit", "100").replaceAll(":__dari_viewport_offset", "0")).all(),
    true
  );
  const tCanon = Number(Object.values(db.prepare(c.total_canon).get())[0]);
  const tRaw = Number(Object.values(db.prepare(c.total_raw).get())[0]);
  if (tCanon !== fullCanon.length) {
    errs.push(`total_canon mismatch: total=${tCanon} full_rows=${fullCanon.length}`);
  }
  if (tRaw !== tCanon) {
    errs.push(`total count mismatch: total_canon=${tCanon} total_raw=${tRaw}`);
  }
  for (const [lim, off] of REPR_VP_WINDOWS) {
    const sc = c.sql_canon.replaceAll(":__dari_viewport_limit", String(lim)).replaceAll(":__dari_viewport_offset", String(off));
    const sr = c.sql_raw.replaceAll(":__dari_viewport_limit", String(lim)).replaceAll(":__dari_viewport_offset", String(off));
    const ec = encReprRows(db.prepare(sc).all(), true);
    const er = encReprRows(applyWireDecodesToRows(db.prepare(sr).all(), c.wire_decodes), true);
    if (JSON.stringify(ec) !== JSON.stringify(er)) {
      errs.push(`repr row mismatch @ win(${lim},${off}): canon=${JSON.stringify(ec)} raw=${JSON.stringify(er)}`);
      break;
    }
  }
  // Stitch non-overlapping limit=2 pages and assert exact equality with unpaged full result
  const stitched = [];
  for (let off = 0; off < 20; off += 2) {
    const sr = c.sql_raw.replaceAll(":__dari_viewport_limit", "2").replaceAll(":__dari_viewport_offset", String(off));
    const page = encReprRows(applyWireDecodesToRows(db.prepare(sr).all(), c.wire_decodes), true);
    if (page.length === 0) break;
    stitched.push(...page);
  }
  if (JSON.stringify(stitched) !== JSON.stringify(fullCanon)) {
    errs.push(`stitched pages mismatch: stitched=${JSON.stringify(stitched)} full=${JSON.stringify(fullCanon)}`);
  }
  return errs;
}

if (args.has("--self-test")) {
  runVerifierSelfTest();
}

if (needsRebuild()) buildOracleWasm();

const { TeloraWasmGc } = await import(
  path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs")
);
const rt = new TeloraWasmGc(fs.readFileSync(ORACLE_WASM), fs.readFileSync(HOST_WASM));

const FAMILIES = ["fd_join_ref", "scalar_chain", "bounds_order", "measure_fanout", "member_barrier"];
const counters = {
  fdChecks: 0, fdRepeatedLhs: 0, fdAllNullCollision: 0, fdNonTrivialRhs: 0,
  ukChecks: 0, nullChecks: 0, boundChecks: 0, orderChecks: 0, orderDirChecks: 0,
  extChecks: 0, measureChecks: 0, rejectChecks: 0, countIfChecks: 0, reprWireChecks: 0,
};
const summary = [];
const allFailures = [];
const casesByFamily = {};
let totalCases = 0, totalRuns = 0, totalPassed = 0, totalFailed = 0, totalDroppedFdLhs = 0;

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
  casesByFamily[fam] = cases;
  let runs = 0, passed = 0, failed = 0;
  for (const c of cases) {
    totalDroppedFdLhs += c.dropped_fd_lhs_hidden || 0;
    if (c.is_neg_sentinel) {
      // Negative sentinels are static proof rejections: check ONCE (not 4x across DBs)
      runs++;
      const errs = checkNegSentinel(c, counters);
      if (errs.length > 0) {
        failed++;
        allFailures.push({ fam, id: c.id, db: "<static>", sqlRaw: "", sqlObs: "", err: errs.join("; ") });
      } else {
        passed++;
        if (verbose) console.log(`  [OK-REJ] ${c.id} (code=${c.actual_err_code})`);
      }
      continue;
    }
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

// 6th family: repr_wire (canonical CASE vs proof-driven RawWire + JS wire_decode on adversarial dirty/NULL/1:N DB)
{
  const t0 = performance.now();
  const rdb = makeReprDb();
  const resp = rt.request("oracle/proof", { method: "repr_wire", input: {} });
  let runs = 0, passed = 0, failed = 0;
  if (resp.error) {
    failed = 1;
    allFailures.push({ fam: "repr_wire", id: "<wasm>", db: "repr_dirty", err: JSON.stringify(resp.diagnostics) });
    summary.push({ fam: "repr_wire", cases: 0, runs: 0, passed: 0, failed: 1, ms: performance.now() - t0 });
  } else {
    const rcases = resp.ok.cases ?? [];
    casesByFamily["repr_wire"] = rcases;
    for (const c of rcases) {
      runs++;
      counters.reprWireChecks++;
      const errs = checkReprWireCase(rdb, c);
      if (errs.length > 0) {
        failed++;
        allFailures.push({ fam: "repr_wire", id: c.id, db: "repr_dirty", sqlRaw: c.sql_raw, sqlObs: c.sql_canon, err: errs.join("; ") });
      } else {
        passed++;
      }
    }
    summary.push({ fam: "repr_wire", cases: rcases.length, runs, passed, failed, ms: performance.now() - t0 });
    totalCases += rcases.length;
  }
  rdb.close();
  totalRuns += runs;
  totalPassed += passed;
  totalFailed += failed;
}

// 7th family: join_cert (independent verification of real issuer + pruner equivalence)
const jcStats = { issued: 0, conservativeKept: 0, pruned: 0 };
{
  const t0 = performance.now();
  const jdb = makeJoinCertDb();
  const resp = rt.request("oracle/proof", { method: "join_cert", input: {} });
  let runs = 0, passed = 0, failed = 0;
  if (resp.error) {
    failed = 1;
    allFailures.push({ fam: "join_cert", id: "<wasm>", db: "join_cert", err: JSON.stringify(resp.diagnostics) });
    summary.push({ fam: "join_cert", cases: 0, runs: 0, passed: 0, failed: 1, ms: performance.now() - t0 });
  } else {
    const jcases = resp.ok.cases ?? [];
    casesByFamily["join_cert"] = jcases;
    for (const c of jcases) {
      runs++;
      const errs = checkJoinCertCase(jdb, c, jcStats);
      if (errs.length > 0) {
        failed++;
        allFailures.push({ fam: "join_cert", id: c.id, db: "join_cert", sqlRaw: c.sql_opt, sqlObs: c.sql_ref, err: errs.join("; ") });
      } else {
        passed++;
      }
    }
    summary.push({ fam: "join_cert", cases: jcases.length, runs, passed, failed, ms: performance.now() - t0 });
    totalCases += jcases.length;
  }
  jdb.close();
  totalRuns += runs;
  totalPassed += passed;
  totalFailed += failed;
}

const coverageErrs = checkCoverageDegradation(casesByFamily);
for (const ce of coverageErrs) {
  totalFailed++;
  allFailures.push({ fam: "coverage", id: "<manifest>", db: "<coverage>", sqlRaw: "", sqlObs: "", err: ce });
}

const goldenErrs = runIndependentGoldenChecks(casesByFamily);
for (const ge of goldenErrs) {
  totalFailed++;
  allFailures.push({ fam: "golden", id: "<hand>", db: "<golden>", sqlRaw: "", sqlObs: "", err: ge });
}

console.log("\nProof-vs-SQLite Soundness Oracle");
console.log("Family        Cases      Runs  Passed  Failed   Time");
console.log("--------------------------------------------------------");
for (const s of summary) {
  console.log(
    `${s.fam.padEnd(13)} ${String(s.cases).padStart(5)}  ${String(s.runs).padStart(8)}  ${String(s.passed).padStart(6)}  ${String(s.failed).padStart(6)}  ${s.ms.toFixed(0).padStart(4)}ms`
  );
}
console.log("--------------------------------------------------------");
console.log(
  `${"TOTAL".padEnd(13)} ${String(totalCases).padStart(5)}  ${String(totalRuns).padStart(8)}  ${String(totalPassed).padStart(6)}  ${String(totalFailed).padStart(6)}`
);
console.log(
  `Checks exercised: fd=${counters.fdChecks} (rep=${counters.fdRepeatedLhs} nullCol=${counters.fdAllNullCollision} nonTriv=${counters.fdNonTrivialRhs} dropLhs=${totalDroppedFdLhs}) ` +
  `uk=${counters.ukChecks} null=${counters.nullChecks} bound=${counters.boundChecks} order=${counters.orderChecks} orderDir=${counters.orderDirChecks} ` +
  `extremum=${counters.extChecks} measure=${counters.measureChecks} reject=${counters.rejectChecks} count_if=${counters.countIfChecks} repr_wire=${counters.reprWireChecks} join_cert(issued=${jcStats.issued},kept=${jcStats.conservativeKept},pruned=${jcStats.pruned}) coverage=${coverageErrs.length === 0 ? "PASS" : "FAIL"} golden=${goldenErrs.length === 0 ? "PASS" : "FAIL"}`
);

const nonVacuous =
  summary.every((s) => s.cases > 0) &&
  counters.fdChecks > 0 &&
  counters.fdRepeatedLhs > 0 &&
  counters.fdAllNullCollision > 0 &&
  counters.fdNonTrivialRhs > 0 &&
  counters.ukChecks > 0 &&
  counters.nullChecks > 0 &&
  counters.boundChecks > 0 &&
  counters.orderChecks > 0 &&
  counters.orderDirChecks > 0 &&
  counters.extChecks > 0 &&
  counters.measureChecks > 0 &&
  counters.rejectChecks > 0 &&
  counters.countIfChecks > 0 &&
  counters.reprWireChecks > 0;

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
