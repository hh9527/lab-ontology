import assert from "node:assert/strict";
import { evaluateCaseOutcome } from "./run_capability_cases.mjs";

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

console.log("[cap-verifier] ALL 5 FAULT-INJECTION + 2 POSITIVE CONTROLS PASSED");
