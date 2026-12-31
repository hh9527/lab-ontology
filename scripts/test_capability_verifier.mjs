import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeRunVerdict, evaluateCaseOutcome } from "./run_capability_cases.mjs";

const src = "data result = query! { from(depot::WH as w) |> filter(w.bad == 1) };";
const badStart = src.indexOf("w.bad");
const badEnd = badStart + "w.bad".length;
const otherStart = src.indexOf("from(");
const otherEnd = otherStart + "from(".length;

// Fault 1: deleting a negative case's result must NEVER pass as OK-REJECT
const missing = evaluateCaseOutcome(
  { file: "reject-missing.dari", proof: "reject", obligation: "neg" },
  undefined,
  src,
);
assert.equal(missing.status, "FAIL-MISSING-RESULT");

// Duplicate result entry must fail as FAIL-INTERNAL-ERROR
const dup = evaluateCaseOutcome(
  { file: "dup.dari", proof: "reject", obligation: "neg" },
  {},
  src,
  { duplicate: true },
);
assert.equal(dup.status, "FAIL-INTERNAL-ERROR");

// Empty object result with no Error diagnostic must fail as FAIL-MISSING-DIAG
const emptyNoDiag = evaluateCaseOutcome(
  { file: "reject-empty.dari", proof: "reject", obligation: "neg" },
  { issues: [], diagnostics: [], batch: { accepted: false, queries: [] } },
  src,
);
assert.equal(emptyNoDiag.status, "FAIL-MISSING-DIAG");

// Fault 2: replacing a semantic reject with an unrelated syntax error must fail as FAIL-WRONG-REASON
const wrongReason = evaluateCaseOutcome(
  { file: "reject-sem.dari", proof: "reject", obligation: "sem", expect_code: "query-reduction" },
  {
    issues: [{ severity: "Error", code: "syntax", message: "unexpected token", start_byte: badStart, end_byte: badEnd }],
    batch: { accepted: false, queries: [] },
  },
  src,
);
assert.equal(wrongReason.status, "FAIL-WRONG-REASON");

// Fault 3: moving diagnostic span away from e.at must report span_match=false and fail under strict_span
const movedSpan = evaluateCaseOutcome(
  { file: "reject-span.dari", proof: "reject", obligation: "sem", at: "w.bad", strict_span: true, expect_code: "query-filter" },
  {
    issues: [{ severity: "Error", code: "query-filter", message: "bad filter", start_byte: otherStart, end_byte: otherEnd }],
    batch: { accepted: false, queries: [] },
  },
  src,
);
assert.equal(movedSpan.span_match, false);
assert.equal(movedSpan.status, "FAIL-SPAN-MISMATCH");

// Fault 4: reversing Pivot SQL sort direction must fail as FAIL-SQL-MISMATCH
const reversedPivot = evaluateCaseOutcome(
  { file: "ok-pivot.dari", proof: "accept", obligation: "pivot", expect_sql: /ORDER BY .*DESC/ },
  {
    issues: [],
    batch: {
      accepted: true,
      queries: [{ name: "result", diagnostics: [], result: { plan: { sql: "SELECT k FROM t ORDER BY score ASC", bindings: [] } } }],
    },
  },
  src,
);
assert.equal(reversedPivot.status, "FAIL-SQL-MISMATCH");

// Fault 5: swapping binding order must fail as FAIL-BINDING-MISMATCH
const swappedBindings = evaluateCaseOutcome(
  { file: "ok-bind.dari", proof: "accept", obligation: "bindings", expect_bindings: ["first", "second"] },
  {
    issues: [],
    batch: {
      accepted: true,
      queries: [{ name: "result", diagnostics: [], result: { plan: { sql: "SELECT * FROM t WHERE a = ? AND b = ?", bindings: ["second", "first"] } } }],
    },
  },
  src,
);
assert.equal(swappedBindings.status, "FAIL-BINDING-MISMATCH");

// Positive controls: valid reject & valid accept must pass
const okReject = evaluateCaseOutcome(
  { file: "reject-ok.dari", proof: "reject", obligation: "sem", at: "w.bad", strict_span: true, expect_code: "query-filter" },
  {
    issues: [{ severity: "Error", code: "query-filter", message: "bad filter", start_byte: badStart, end_byte: badEnd }],
    batch: { accepted: false, queries: [] },
  },
  src,
);
assert.equal(okReject.status, "OK-REJECT");
assert.equal(okReject.span_match, true);

const okAccept = evaluateCaseOutcome(
  { file: "ok.dari", proof: "accept", obligation: "pivot", expect_sql: /ORDER BY .*DESC/, expect_bindings: ["first", "second"] },
  {
    issues: [],
    batch: {
      accepted: true,
      queries: [{ name: "result", diagnostics: [], result: { plan: { sql: "SELECT k FROM t ORDER BY score DESC", bindings: ["first", "second"] } } }],
    },
  },
  src,
);
assert.equal(okAccept.status, "OK-ACCEPT");

// Fault 6: two half-broken diagnostics must NOT combine into OK-REJECT
const splitCodeSpan = evaluateCaseOutcome(
  { file: "reject-split.dari", proof: "reject", obligation: "sem", at: "w.bad", strict_span: true, expect_code: "query-filter" },
  {
    issues: [
      { severity: "Error", code: "query-filter", message: "right code wrong span", start_byte: otherStart, end_byte: otherEnd },
      { severity: "Error", code: "syntax", message: "wrong code right span", start_byte: badStart, end_byte: badEnd },
    ],
    batch: { accepted: false, queries: [] },
  },
  src,
);
assert.equal(splitCodeSpan.status, "FAIL-SPAN-MISMATCH");

// Fault 7: runtime Error diagnostic with batch.accepted=true must NOT pass as OK-ACCEPT
const runtimeDiagAccept = evaluateCaseOutcome(
  { file: "accept-rt-diag.dari", proof: "accept", obligation: "rt" },
  {
    issues: [],
    diagnostics: [{ severity: "Error", code: "runtime-error", message: "boom" }],
    batch: {
      accepted: true,
      queries: [{ name: "result", diagnostics: [], result: { plan: { sql: "SELECT 1", bindings: [] } } }],
    },
  },
  src,
);
assert.equal(runtimeDiagAccept.status, "FAIL-FALSE-REJECT");

// Fault 8: lengthAudit-only failure must flip computeRunVerdict to exitCode=1
const zeroTotals = {
  total: 1, ok_accept: 1, ok_reject: 0, ok_reject_span_match: 0,
  false_reject: 0, false_accept: 0, blocked_query: 0, blocked_onto: 0,
  missing_result: 0, missing_diag: 0, wrong_reason: 0, span_mismatch: 0,
  sql_mismatch: 0, binding_mismatch: 0, internal_error: 0,
};
const lenFail = computeRunVerdict(zeroTotals, { total: 10, passed: 9, results: [] });
assert.equal(lenFail.ok, false);
assert.equal(lenFail.exitCode, 1);
assert.equal(lenFail.hasLengthFail, true);
assert.equal(computeRunVerdict(zeroTotals, { total: 10, passed: 10, results: [] }).exitCode, 0);

// Fault 9: CLI --json mode must propagate failure exit code (05-trait has 1 known optional-Trait failure)
const runnerPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "run_capability_cases.mjs");
const cli = spawnSync(process.execPath, [runnerPath, "--groups", "05-trait", "--json"], { encoding: "utf8" });
assert.equal(cli.status, 1, `expected exit code 1 under --json, got ${cli.status}: ${cli.stderr}`);
const parsed = JSON.parse(cli.stdout);
assert.equal(parsed.verdict?.exitCode, 1);
assert.equal(parsed.verdict?.ok, false);

console.log("[cap-verifier] ALL 9 FAULT-INJECTION + 2 POSITIVE CONTROLS PASSED");
