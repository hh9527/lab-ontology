// End-to-end verification of dist/dari_ic.wasm via @local/dari-model + @local/dari-core + node:sqlite.
// Tests:
//   (a) scan + filter (string + enum literal) + project + order_by + top(5) + Table
//   (b) group_by + count() + into_one() + Kpi [UseValue]
//   (c) connect(allow_none(d->site) as s) + filter(exists(d->alarms as a, ...)) + Table
//   (d) abstract union + narrow(ic::AbstractDevice + ic::IsManaged) + Table
//   (e) viewport fit_to_view() + Table
//   (f) negative soundness: top(1) |> into_one() MUST fail
//   (g) LSP fragment mode via createServiceHandler(compiler)({ method: 'check', source })
//   plus real in-memory/temp-file SQLite execution for (a) and (b).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../../..");
const WASM_PATH = process.argv[2] || path.join(ROOT, "dist", "dari_ic.wasm");

const { createIntegration, createExecution } = await import(
  path.join(ROOT, "vendors/dari/packages/dari-model/src/dari-integration.ts")
);
const { createServiceHandler } = await import(
  path.join(ROOT, "vendors/dari/packages/dari/src/service.ts")
);
const { resolve } = await import(
  path.join(ROOT, "vendors/dari/packages/dari-core/src/index.ts")
);
const { LanguageServer } = await import(
  path.join(ROOT, "vendors/dari/packages/dari/src/lsp/server.ts")
);

function createTestSqliteDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE "V_SITE" (
      "id" TEXT PRIMARY KEY,
      "name" TEXT NOT NULL
    );
    CREATE TABLE "EntNetworkElementView" (
      "id" TEXT PRIMARY KEY,
      "name" TEXT NOT NULL,
      "ipAddress" TEXT,
      "adminState" INTEGER,
      "unifiedStatus" TEXT,
      "siteId" TEXT,
      "deviceType" TEXT
    );
    INSERT INTO "V_SITE" ("id", "name") VALUES ('s1', '北京核心机房'), ('s2', '上海边缘机房');
    INSERT INTO "EntNetworkElementView" ("id", "name", "ipAddress", "adminState", "unifiedStatus", "siteId", "deviceType") VALUES
      ('d1', 'core-sw-01', '10.0.0.1', 1, '0', 's1', 'Switch'),
      ('d2', 'core-sw-02', '10.0.0.2', 0, '1', 's1', 'Switch'),
      ('d3', 'edge-rt-01', '10.0.0.3', 1, '0', 's2', 'Router');
  `);
  db.close();
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "onto-e2e-"));
const dbPath = path.join(tmpDir, "ic.sqlite");
createTestSqliteDb(dbPath);

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`[e2e] ${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

let compiler;
try {
  // Check Uql dialect opens cleanly
  const uqlCompiler = await createIntegration({ model: WASM_PATH, checkOnly: true, dialect: "Uql" });
  await uqlCompiler.close();
  record("openModel(Uql)", true);

  compiler = await createIntegration({ model: WASM_PATH, checkOnly: true, dialect: "Sqlite" });
  record("openModel(Sqlite)", true);

  const handle = createServiceHandler(compiler);

  // (a) Scan + filter (string + enum literal) + project + order_by + top(5) + Table
  const progA = `
    data rows = query! {
      from(ic::NETWORK_DEVICE as d)
        |> filter(starts_with(d.name, "core") && d.unified_status == ic::DeviceStatus::Normal)
        |> project({ id: d.id, name: d.name, ip: d.ip_address })
        |> order_by(asc($.name))
        |> top(5)
    };
    answer tree! {
      Answer [Table(data=rows, spec={ columns: [$.id, $.name, $.ip] })]
    };
  `;
  let artA = null;
  try {
    artA = structuredClone(compiler.compile(progA));
    record("(a) compile scan+filter(enum)+project+order_by+top", true);
  } catch (e) {
    record("(a) compile scan+filter(enum)+project+order_by+top", false, e.message);
  }

  // (b) Aggregation + count() + into_one() + Kpi
  const progB = `
    data total = query! {
      from(ic::NETWORK_DEVICE as d)
        |> group_by({})
        |> project({ n: count() })
        |> into_one()
    };
    answer tree! {
      Answer [Kpi(label="设备总数") [UseValue(ref=total.n)]]
    };
  `;
  let artB = null;
  try {
    artB = structuredClone(compiler.compile(progB));
    record("(b) compile agg+count+into_one+Kpi", true);
  } catch (e) {
    record("(b) compile agg+count+into_one+Kpi", false, e.message);
  }

  // (b2) group_by + count() + Table
  const progB2 = `
    data rows = query! {
      from(ic::NETWORK_DEVICE as d)
        |> group_by({ status: d.unified_status })
        |> project({ status: d.unified_status, cnt: count() })
        |> order_by(desc($.cnt))
        |> top(10)
    };
    answer tree! {
      Answer [Table(data=rows, spec={ columns: [$.status, $.cnt] })]
    };
  `;
  try {
    compiler.compile(progB2);
    record("(b2) compile group_by+count+Table", true);
  } catch (e) {
    record("(b2) compile group_by+count+Table", false, e.message);
  }

  // (c) Relation traversal connect(allow_none(d->site) as s) + filter(exists(d->main_alarms as a, ...))
  const progC = `
    data rows = query! {
      from(ic::NETWORK_DEVICE as d)
        |> connect(allow_none(d->site) as s)
        |> filter(exists(d->main_alarms as a, is_some(a.alarm_sequence_number)))
        |> project({ device: d.name, site: s.site_name })
        |> order_by(asc($.device))
        |> top(5)
    };
    answer tree! {
      Answer [Table(data=rows, spec={ columns: [$.device, $.site] })]
    };
  `;
  try {
    compiler.compile(progC);
    record("(c) compile connect+exists+Table", true);
  } catch (e) {
    record("(c) compile connect+exists+Table", false, e.message);
  }

  // (d) Abstract union + narrow
  const progD = `
    data rows = query! {
      from(ic::ALL_DEVICES as d)
        |> narrow(ic::AbstractDevice + ic::IsManaged)
        |> project({ id: d.id, name: d.name })
        |> order_by(asc($.id))
        |> top(5)
    };
    answer tree! {
      Answer [Table(data=rows, spec={ columns: [$.id, $.name] })]
    };
  `;
  try {
    compiler.compile(progD);
    record("(d) compile from(ALL_DEVICES)+narrow", true);
  } catch (e) {
    record("(d) compile from(ALL_DEVICES)+narrow", false, e.message);
  }

  // (e) Viewport fit_to_view()
  const progE = `
    data rows = query! {
      from(ic::NETWORK_DEVICE as d)
        |> project({ id: d.id, name: d.name })
        |> order_by(asc($.id))
        |> fit_to_view()
    };
    answer tree! {
      Answer [Table(data=rows, spec={ columns: [$.id, $.name] })]
    };
  `;
  try {
    compiler.compile(progE);
    record("(e) compile fit_to_view+Table", true);
  } catch (e) {
    record("(e) compile fit_to_view+Table", false, e.message);
  }

  // (f) Negative soundness: order_by + top(1) |> into_one() MUST fail (lower bound is 0, not 1)
  const progF = `
    data one = query! {
      from(ic::NETWORK_DEVICE as d)
        |> project({ name: d.name })
        |> order_by(asc($.name))
        |> top(1)
        |> into_one()
    };
    answer tree! {
      Answer [UseValue(ref=one.name)]
    };
  `;
  try {
    compiler.compile(progF);
    record("(f) negative soundness top(1)|>into_one rejected", false, "unexpectedly accepted!");
  } catch (e) {
    const ok = /into_one|exact|row|bound/i.test(e.message);
    record("(f) negative soundness top(1)|>into_one rejected", ok, e.message.slice(0, 140));
  }

  // (g) LSP fragment mode via LanguageServer
  try {
    let lspDiags = [];
    const server = new LanguageServer(compiler, (_, msg) => { lspDiags = msg.diagnostics ?? []; });
    const uri = "file:///draft.dari";
    const draft = `data rows = query! { from(ic::NETWORK_DEVICE as d) |> project({ id: d.id, name: d.name }) |> order_by(asc($.id)) |> top(1) };`;
    server.handle("textDocument/didOpen", { textDocument: { uri, text: draft, version: 1 } });
    const doc = server.documents.get(uri);
    const hasRows = Boolean(doc?.summary?.declarations?.has("rows"));
    const draftPartial = `data rows = query! { from(ic::NETWORK_DEVICE as d) |> project({ v: d. }) };`;
    server.handle("textDocument/didOpen", { textDocument: { uri, text: draftPartial, version: 2 } });
    const partialDoc = server.documents.get(uri);
    const hasHints = (partialDoc?.sourceHints?.size ?? 0) > 0;
    record("(g) LSP fragment mode + sourceHints", hasRows && hasHints, `diags=${lspDiags.length} hasRows=${hasRows} sourceHints=${partialDoc?.sourceHints?.size ?? 0}`);
  } catch (e) {
    record("(g) LSP fragment mode + sourceHints", false, e.message);
  }

  await compiler.close();
  compiler = null;

  // Execute (a) and (b) against real SQLite DB
  const context = { epochMillis: Date.parse("2026-12-25T08:00:00Z"), timeZone: "Asia/Shanghai" };
  if (artA) {
    const host = createExecution({ model: WASM_PATH, database: dbPath, dialect: "Sqlite" }, artA, progA);
    try {
      const ans = await resolve(host.program, {}, { model: host.executor, contextContractId: artA.contextContractId, context, interactiveAnswer: true });
      const ok = /core-sw-01/.test(ans.answerHtml) && !/core-sw-02/.test(ans.answerHtml);
      record("exec(a) SQLite rows", ok, ans.answerHtml.slice(0, 200).replace(/\n/g, " "));
    } catch (e) {
      record("exec(a) SQLite rows", false, e.message);
    } finally {
      await host.close();
    }
  }
  if (artB) {
    const host = createExecution({ model: WASM_PATH, database: dbPath, dialect: "Sqlite" }, artB, progB);
    try {
      const ans = await resolve(host.program, {}, { model: host.executor, contextContractId: artB.contextContractId, context, interactiveAnswer: true });
      const ok = /\b3\b/.test(ans.answerHtml);
      record("exec(b) SQLite KPI count=3", ok, ans.answerHtml.slice(0, 200).replace(/\n/g, " "));
    } catch (e) {
      record("exec(b) SQLite KPI count=3", false, e.message);
    } finally {
      await host.close();
    }
  }
} finally {
  if (compiler) await compiler.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n[e2e] Summary: ${results.length - failed.length}/${results.length} PASSED`);
if (failed.length > 0) process.exit(1);
