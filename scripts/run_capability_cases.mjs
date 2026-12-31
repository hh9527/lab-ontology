// Capability test runner for vendors/lab-ontology/test-cases/ (14 groups, 85 cases).
// Compiles each group's depot.onto via ontoc, checks all .dari cases via daric,
// and compares proof accept/reject + diagnostic spans + SQL/bindings against expected.json.
//
// Usage:
//   node scripts/run_capability_cases.mjs [--groups 01,06,07] [--dialect Sqlite|Postgres|Uql]
//     [--rebuild] [--verbose] [--json]

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const LAB_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const UMBRELLA = path.resolve(LAB_ROOT, "../..");
const TELORA_BIN = process.env.TELORA_BIN || path.join(UMBRELLA, "vendors", "telora", "target", "release", "telora");
const HOST_WASM_PATH = process.env.TELORA_HOST_WASM || path.join(UMBRELLA, "dist", "telora", "telora-host.wasm");
const TEST_CASES_DIR = path.join(LAB_ROOT, "test-cases");
const DIST_DIR = path.join(LAB_ROOT, "dist");
const RUNNER_WASM = path.join(DIST_DIR, "capability_runner.wasm");

function parseArgs(argv) {
  const opts = {
    groups: null,
    dialect: "Sqlite",
    rebuild: false,
    verbose: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--group" || a === "--groups") {
      const val = argv[++i] ?? "";
      opts.groups = val.split(",").map((s) => s.trim()).filter(Boolean);
    } else if (a === "--dialect") {
      opts.dialect = argv[++i] ?? "Sqlite";
    } else if (a === "--rebuild") {
      opts.rebuild = true;
    } else if (a === "--verbose") {
      opts.verbose = true;
    } else if (a === "--json") {
      opts.json = true;
    } else if (a === "--help" || a === "-h") {
      console.log("Usage: node scripts/run_capability_cases.mjs [--groups 01,06,07] [--dialect Sqlite|Postgres|Uql] [--rebuild] [--verbose] [--json]");
      process.exit(0);
    } else {
      console.error(`[cap-runner] Unknown arg: ${a}`);
      process.exit(1);
    }
  }
  return opts;
}

function newestMtimeMs(dir) {
  let latest = 0;
  if (!fs.existsSync(dir)) return latest;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      latest = Math.max(latest, newestMtimeMs(full));
    } else if (entry.name.endsWith(".telora") || entry.name === "telora-crate.json") {
      latest = Math.max(latest, fs.statSync(full).mtimeMs);
    }
  }
  return latest;
}

function needsRebuild(force) {
  if (force || !fs.existsSync(RUNNER_WASM)) return true;
  const wasmMtime = fs.statSync(RUNNER_WASM).mtimeMs;
  for (const crate of ["sql_ir", "onto", "ontoc", "daric"]) {
    if (newestMtimeMs(path.join(LAB_ROOT, crate, "src")) > wasmMtime) return true;
    const manifest = path.join(LAB_ROOT, crate, "telora-crate.json");
    if (fs.existsSync(manifest) && fs.statSync(manifest).mtimeMs > wasmMtime) return true;
  }
  return false;
}

const CAP_RUNNER_LIB = `use std::array as array;
use std::codec as codec;
use std::string as string;
use std::transform_service as service;
use std::value::{ Value };
use onto::callback as callback;
use onto::publication as publication;
use onto::table as table;
use onto::typed_query::{ Dialect };
use ontoc::{ compile_onto };
use daric::{ queries };
use daric::surface_query as q;

type CaseInput = struct {
    file: String,
    source: String,
};

type RunGroupInput = struct {
    namespace: String,
    onto_source: String,
    dialect: Dialect,
    cases: Array(CaseInput),
};

type Request = struct {
    method: String,
    input: Value,
};

def lookup_pred_sql: Fn(Array((String, Int, String)), Int, Int, Int) -> Option(String) =
    fn(preds, idx, n, cb_id) {
        if idx >= n {
            None
        } else {
            let p = preds[idx];
            if p.1 == cb_id {
                Some(p.2)
            } else {
                lookup_pred_sql(preds, idx + 1, n, cb_id)
            }
        }
    };

def lookup_codec_entry: Fn(table::StaticModel, Int, Int, String, String) -> Result(String, String) =
    fn(model, idx, end_idx, dom_name, logical) {
        if idx >= end_idx {
            Err("unknown enum value")
        } else {
            let k = table::str_at(model, table::int_at(model.enum_entries, idx * 2, -1));
            if k == logical || k == \`\\{dom_name}\\{logical}\` {
                Ok(table::str_at(model, table::int_at(model.enum_entries, idx * 2 + 1, -1)))
            } else {
                lookup_codec_entry(model, idx + 1, end_idx, dom_name, logical)
            }
        }
    };

def lookup_codec_map: Fn(table::StaticModel, Int, Int, Int, String) -> Result(String, String) =
    fn(model, mi, em_count, cb_id, logical) {
        if mi >= em_count {
            Err("unknown codec callback id")
        } else {
            let base = mi * table::ENUM_MAP_STRIDE;
            if table::int_at(model.enum_maps, base + 3, -1) == cb_id {
                let dom_name = table::str_at(model, table::int_at(model.enum_maps, base, -1));
                let e_start = table::int_at(model.enum_maps, base + 1, 0);
                let e_len = table::int_at(model.enum_maps, base + 2, 0);
                lookup_codec_entry(model, e_start, e_start + e_len, dom_name, logical)
            } else {
                lookup_codec_map(model, mi + 1, em_count, cb_id, logical)
            }
        }
    };

type CapRunner = struct { _tag: Int };

impl service::TransformService for CapRunner {
    def init = fn(_ctx) { { _tag: 0 }.ty!(Self) };
    def transform = fn(_self, input) {
        let req_wrap = codec::decode@[Request](input).unwrap!();
        if req_wrap.method == "run_group" {
            let req = codec::decode@[RunGroupInput](req_wrap.input).unwrap!();
            match compile_onto(req.onto_source) {
                Err(e) => Value::Object({
                    ok: Value::False,
                    onto_error: Value::String(e),
                    results: Value::Array([]),
                }),
                Ok(lo) => {
                    let model = lo.model;
                    let preds = lo.predicates;
                    let callbacks: callback::CallbackTable = {
                        predicate_sql: fn(cb_id, args) {
                            let left_a = match array::get(args, 0) {
                                Some(a) => a,
                                None => "t0",
                            };
                            let right_a = match array::get(args, 1) {
                                Some(b) => b,
                                None => left_a,
                            };
                            match lookup_pred_sql(preds, 0, array::length(preds), cb_id) {
                                Some(tmpl) => {
                                    let s1 = string::replace(tmpl, "$alias", left_a);
                                    let s2 = string::replace(s1, "$left", left_a);
                                    Ok(string::replace(s2, "$right", right_a))
                                },
                                None => Err("unknown predicate callback id"),
                            }
                        },
                        codec_encode: fn(cb_id, logical) {
                            lookup_codec_map(model, 0, table::enum_map_count(model), cb_id, logical)
                        },
                        custom_guard: fn(_cb_id, _args) { Ok(True) },
                    };
                    let published = publication::build_published_model_static({
                        namespace: req.namespace,
                        default_max_rows: 400,
                        model,
                        callbacks,
                        scalar_types: [],
                        type_symbols: [],
                        contract_id: "capability-test",
                        contract: Value::Object({}),
                        knowledge_json: "{}",
                        union_fields_json: "{}",
                        nav_edges: [],
                    });
                    let results = array::map(req.cases, fn(c) {
                        let analysis = queries(published, { source: c.source, dialect: req.dialect }, False);
                        let batch = match analysis.batch {
                            Some(b) => q::wire_batch(b, "evidence"),
                            None => codec::encode(None.ty!(Option(Value))),
                        };
                        Value::Object({
                            file: Value::String(c.file),
                            batch,
                            issues: codec::encode(analysis.issues),
                            diagnostics: codec::encode(analysis.diagnostics),
                        })
                    });
                    Value::Object({
                        ok: Value::True,
                        onto_error: codec::encode(None.ty!(Option(String))),
                        results: Value::Array(results),
                    })
                },
            }
        } else {
            fail!("unknown cap runner method", req_wrap.method)
        }
    };
};

@service::ServiceCollection
pub type MainService = struct {
    @service::ServiceCollection::slot("cap/run")
    runner: CapRunner,
};
`;

function buildRunnerWasm() {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const stage = fs.mkdtempSync(path.join(DIST_DIR, ".cap-runner-"));
  const t0 = performance.now();
  try {
    for (const crate of ["sql_ir", "onto", "ontoc", "daric"]) {
      fs.cpSync(path.join(LAB_ROOT, crate), path.join(stage, crate), { recursive: true });
      fs.rmSync(path.join(stage, crate, ".telora-cache"), { recursive: true, force: true });
    }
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
    const stagedWasm = path.join(stage, "capability_runner.wasm");
    execFileSync(TELORA_BIN, ["-C", runnerDir, "build", "cap_runner", "-o", stagedWasm], { stdio: "pipe" });
    fs.renameSync(stagedWasm, RUNNER_WASM);
    const size = fs.statSync(RUNNER_WASM).size;
    console.error(`[cap-runner] Built ${RUNNER_WASM} (${(size / 1024 / 1024).toFixed(2)} MiB) in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  } catch (err) {
    if (err.stdout) process.stderr.write(err.stdout);
    if (err.stderr) process.stderr.write(err.stderr);
    throw err;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function extractNamespace(ontoSource) {
  const m = ontoSource.match(/^\s*ontology\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/m);
  return m ? m[1] : "depot";
}

function byteSlice(source, start, end) {
  if (typeof start !== "number" || typeof end !== "number" || start < 0 || end < start) return "";
  return Buffer.from(source, "utf8").subarray(start, end).toString("utf8");
}

function primaryDiagnostic(res, source) {
  const issues = (res.issues ?? []).filter((i) => !i.severity || i.severity === "Error");
  const qDiags = (res.batch?.queries ?? []).flatMap((q) => q.diagnostics ?? []);
  const runtimeDiags = res.diagnostics ?? [];
  const all = [...qDiags, ...issues, ...runtimeDiags];
  if (all.length === 0) return null;
  const d = all[0];
  const start = d.start_byte ?? d.range?.start?.character;
  const end = d.end_byte ?? d.range?.end?.character;
  const snippet = typeof d.start_byte === "number" && typeof d.end_byte === "number"
    ? byteSlice(source, d.start_byte, d.end_byte)
    : "";
  return {
    code: d.code ?? d.phase ?? "",
    message: (d.message ?? String(d)).split("\n")[0],
    start_byte: d.start_byte ?? null,
    end_byte: d.end_byte ?? null,
    snippet,
    all: all.map((x) => ({
      code: x.code ?? "",
      message: (x.message ?? String(x)).split("\n")[0],
      start_byte: x.start_byte ?? null,
      end_byte: x.end_byte ?? null,
      snippet: typeof x.start_byte === "number" && typeof x.end_byte === "number"
        ? byteSlice(source, x.start_byte, x.end_byte)
        : "",
    })),
  };
}

function main() {
  return run();
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  if (needsRebuild(opts.rebuild)) {
    buildRunnerWasm();
  }
  const { TeloraWasmGc } = await import(path.join(UMBRELLA, "vendors", "dari", "packages", "dari-model", "src", "telora-wasm-gc.mjs"));
  const rt = new TeloraWasmGc(fs.readFileSync(RUNNER_WASM), fs.readFileSync(HOST_WASM_PATH));

  const allGroups = fs
    .readdirSync(TEST_CASES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(TEST_CASES_DIR, d.name, "expected.json")))
    .map((d) => d.name)
    .sort();
  const groups = opts.groups
    ? allGroups.filter((g) => opts.groups.some((p) => g === p || g.startsWith(p)))
    : allGroups;

  if (groups.length === 0) {
    console.error("[cap-runner] No matching groups found.");
    process.exit(1);
  }

  const groupReports = [];
  const totals = {
    total: 0,
    ok_accept: 0,
    ok_reject: 0,
    ok_reject_span_match: 0,
    false_reject: 0,
    false_accept: 0,
    blocked_onto: 0,
  };

  for (const g of groups) {
    const gDir = path.join(TEST_CASES_DIR, g);
    const ontoSource = fs.readFileSync(path.join(gDir, "depot.onto"), "utf8");
    const namespace = extractNamespace(ontoSource);
    const expectedList = JSON.parse(fs.readFileSync(path.join(gDir, "expected.json"), "utf8"));
    const cases = expectedList.map((e) => ({
      file: e.file,
      source: fs.readFileSync(path.join(gDir, e.file), "utf8"),
    }));
    const sourceByFile = new Map(cases.map((c) => [c.file, c.source]));

    const resp = rt.request("cap/run", {
      method: "run_group",
      input: {
        namespace,
        onto_source: ontoSource,
        dialect: opts.dialect,
        cases,
      },
    });
    const payload = resp.ok ?? resp;
    const gReport = {
      group: g,
      onto_ok: Boolean(payload?.ok),
      onto_error: payload?.onto_error ?? null,
      counts: { total: expectedList.length, ok_accept: 0, ok_reject: 0, false_reject: 0, false_accept: 0, blocked_onto: 0 },
      cases: [],
    };

    if (!payload?.ok) {
      gReport.counts.blocked_onto = expectedList.length;
      totals.total += expectedList.length;
      totals.blocked_onto += expectedList.length;
      for (const e of expectedList) {
        gReport.cases.push({
          file: e.file,
          status: "BLOCKED-ONTO",
          expected: e.proof,
          obligation: e.obligation,
          error: payload?.onto_error ?? "ontoc failed",
        });
      }
      groupReports.push(gReport);
      continue;
    }

    const resByFile = new Map((payload.results ?? []).map((r) => [r.file, r]));
    for (const e of expectedList) {
      const r = resByFile.get(e.file) ?? {};
      const source = sourceByFile.get(e.file) ?? "";
      const errorIssues = (r.issues ?? []).filter((i) => !i.severity || i.severity === "Error");
      const queryEntries = r.batch?.queries ?? [];
      const resultEntry = queryEntries.find((q) => q.name === "result") ?? queryEntries[0] ?? null;
      const plan = resultEntry?.result?.plan ?? null;
      const sql = plan?.sql ?? null;
      const totalSql = plan?.total_sql ?? null;
      const bindings = plan?.bindings ?? null;
      const parameters = resultEntry?.result?.parameters ?? [];
      const hasSql = typeof sql === "string" && sql.length > 0;
      const actualAccept = Boolean(r.batch?.accepted) && errorIssues.length === 0 && hasSql;
      const diag = primaryDiagnostic(r, source);

      let status;
      let spanMatch = null;
      if (e.proof === "accept") {
        status = actualAccept ? "OK-ACCEPT" : "FAIL-FALSE-REJECT";
      } else {
        if (actualAccept) {
          status = "FAIL-FALSE-ACCEPT";
        } else {
          status = "OK-REJECT";
          if (e.at && diag) {
            spanMatch = diag.all.some((d) => d.snippet && (d.snippet.includes(e.at) || e.at.includes(d.snippet)));
            if (spanMatch) totals.ok_reject_span_match++;
          }
        }
      }

      totals.total++;
      if (status === "OK-ACCEPT") { gReport.counts.ok_accept++; totals.ok_accept++; }
      else if (status === "OK-REJECT") { gReport.counts.ok_reject++; totals.ok_reject++; }
      else if (status === "FAIL-FALSE-REJECT") { gReport.counts.false_reject++; totals.false_reject++; }
      else if (status === "FAIL-FALSE-ACCEPT") { gReport.counts.false_accept++; totals.false_accept++; }

      gReport.cases.push({
        file: e.file,
        status,
        expected: e.proof,
        obligation: e.obligation,
        at: e.at ?? null,
        reason: e.reason ?? null,
        span_match: spanMatch,
        sql,
        total_sql: totalSql,
        bindings,
        parameters,
        diag,
      });
    }
    groupReports.push(gReport);
  }

  if (opts.json) {
    console.log(JSON.stringify({ dialect: opts.dialect, totals, groups: groupReports }, null, 2));
    return;
  }

  console.log(`Capability Suite (${opts.dialect}) — ${groups.length} group(s), ${totals.total} case(s)`);
  console.log("Group            Total  OK-Acc  OK-Rej  F-Rej  F-Acc  Blocked");
  console.log("---------------------------------------------------------------");
  for (const gr of groupReports) {
    const c = gr.counts;
    const pad = (n, w) => String(n).padStart(w, " ");
    console.log(
      `${gr.group.padEnd(16, " ")} ${pad(c.total, 5)}  ${pad(c.ok_accept, 6)}  ${pad(c.ok_reject, 6)}  ${pad(c.false_reject, 5)}  ${pad(c.false_accept, 5)}  ${pad(c.blocked_onto, 7)}`
    );
  }
  console.log("---------------------------------------------------------------");
  const okAll = totals.ok_accept + totals.ok_reject;
  console.log(
    `TOTAL            ${String(totals.total).padStart(5, " ")}  ${String(totals.ok_accept).padStart(6, " ")}  ${String(totals.ok_reject).padStart(6, " ")}  ${String(totals.false_reject).padStart(5, " ")}  ${String(totals.false_accept).padStart(5, " ")}  ${String(totals.blocked_onto).padStart(7, " ")}  (${okAll}/${totals.total} matched, reject span hits=${totals.ok_reject_span_match}/${totals.ok_reject})`
  );

  const blockedGroups = groupReports.filter((g) => !g.onto_ok);
  if (blockedGroups.length > 0) {
    console.log("\n=== Blocked Groups (depot.onto compile error) ===");
    for (const bg of blockedGroups) {
      console.log(`  ${bg.group}: ${bg.onto_error}`);
    }
  }

  const mismatches = [];
  for (const gr of groupReports) {
    for (const c of gr.cases) {
      if (c.status === "FAIL-FALSE-REJECT" || c.status === "FAIL-FALSE-ACCEPT") {
        mismatches.push({ group: gr.group, ...c });
      }
    }
  }
  if (mismatches.length > 0) {
    console.log(`\n=== Mismatches (${mismatches.length}) ===`);
    for (const m of mismatches) {
      if (m.status === "FAIL-FALSE-REJECT") {
        const d = m.diag;
        console.log(`  [F-REJ] ${m.group}/${m.file} (${m.obligation})`);
        console.log(`          diag: [${d?.code ?? ""}] ${d?.message ?? "no sql/rejected"} ${d?.snippet ? `at "${d.snippet}"` : ""}`);
      } else {
        console.log(`  [F-ACC] ${m.group}/${m.file} (${m.obligation})`);
        console.log(`          expected reject at "${m.at ?? ""}": ${m.reason ?? ""}`);
        console.log(`          SQL: ${m.sql}`);
        if (m.bindings && m.bindings.length > 0) console.log(`          bindings: ${JSON.stringify(m.bindings)}`);
      }
    }
  }

  if (opts.verbose) {
    console.log("\n=== Verbose Details ===");
    for (const gr of groupReports) {
      if (!gr.onto_ok) continue;
      console.log(`\n--- ${gr.group} ---`);
      for (const c of gr.cases) {
        console.log(`  [${c.status}] ${c.file} (${c.obligation})`);
        if (c.sql) console.log(`    SQL: ${c.sql}`);
        if (c.total_sql) console.log(`    TOTAL_SQL: ${c.total_sql}`);
        if (c.bindings && c.bindings.length > 0) console.log(`    bindings: ${JSON.stringify(c.bindings)}`);
        if (c.parameters && c.parameters.length > 0) console.log(`    params: ${JSON.stringify(c.parameters)}`);
        if (c.diag) {
          console.log(`    diag: [${c.diag.code}] ${c.diag.message}${c.diag.snippet ? ` @ "${c.diag.snippet}"` : ""}`);
          if (c.at) console.log(`    expected at: "${c.at}" (span_match=${c.span_match})`);
        }
      }
    }
  }

  if (totals.false_reject > 0 || totals.false_accept > 0 || totals.blocked_onto > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
