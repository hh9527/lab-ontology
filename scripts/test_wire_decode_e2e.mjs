// End-to-end test for Step 1 (UNION ALL CASE filter pushdown / compaction)
// and Step 2 (JS-side column-level wire_decode through sealArtifact -> openArtifact
// -> real node:sqlite execution -> dari-core resolve/decodeRemoteRow).
//
// Usage:
//   node vendors/lab-ontology/scripts/test_wire_decode_e2e.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const LAB_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const ROOT = path.resolve(LAB_ROOT, "../..");
const MODEL_WASM = path.join(ROOT, "dist", "dari_ic.wasm");

const { createIntegration, createExecution } = await import(
  path.join(ROOT, "vendors/dari/packages/dari-model/src/dari-integration.ts")
);
const { resolve } = await import(
  path.join(ROOT, "vendors/dari/packages/dari-core/src/runtime.ts")
);

function makeSqliteExecutor(db) {
  return {
    async read(query, totalQuery) {
      const sql = query.sql
        .replaceAll(":__dari_viewport_limit", "100")
        .replaceAll(":__dari_viewport_offset", "0");
      const rows = db.prepare(sql).all(...(query.bindings ?? []));
      let total;
      if (totalQuery) {
        const tsql = totalQuery.sql
          .replaceAll(":__dari_viewport_limit", "100")
          .replaceAll(":__dari_viewport_offset", "0");
        const trow = db.prepare(tsql).get(...(totalQuery.bindings ?? []));
        total = Number(Object.values(trow ?? { total: 0 })[0]);
      }
      return { rows, ...(total !== undefined ? { total } : {}) };
    },
    async close() {},
  };
}

function buildTestDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE "EntNetworkElementView" (
      "id" TEXT, "name" TEXT, "ipAddress" TEXT, "unifiedStatus" TEXT,
      "manufacturer" TEXT, "classification" TEXT
    );
    CREATE TABLE "EntPonElement" (
      "id" TEXT, "name" TEXT, "ipAddress" TEXT, "unifiedStatus" TEXT,
      "manufacturer" TEXT, "classification" TEXT
    );
    CREATE TABLE "EntCollaborationElement" (
      "id" TEXT, "name" TEXT, "ipAddress" TEXT, "unifiedStatus" TEXT,
      "classification" TEXT
    );
    CREATE TABLE "PhysicalServerView" (
      "id" TEXT, "name" TEXT, "ipAddress" TEXT, "unifiedStatus" TEXT,
      "manufacturer" TEXT, "classification" TEXT
    );
    CREATE TABLE "HuaweiStorageDevice" (
      "id" TEXT, "name" TEXT, "ipAddress" TEXT, "unifiedStatus" TEXT,
      "manufacturer" TEXT, "subClassName" TEXT
    );
    CREATE TABLE "EntDeviceFan" (
      "id" TEXT, "name" TEXT, "unifiedHealthStatus" INTEGER
    );
    CREATE TABLE "EnterprisePhysicalLink" (
      "id" TEXT, "aNeResId" TEXT, "zNeResId" TEXT
    );
    CREATE TABLE "EnterpriseSlot" (
      "id" TEXT, "name" TEXT, "functionType" TEXT, "unifiedHealthStatus" INTEGER, "refParentNE" TEXT
    );
    CREATE TABLE "PhysicalServerFan" (
      "id" TEXT, "name" TEXT, "unifiedHealthStatus" INTEGER, "parentResId" TEXT
    );
    CREATE TABLE "SYS_Fan" (
      "id" TEXT, "name" TEXT, "unifiedHealthStatus" INTEGER, "parentResId" TEXT
    );
    CREATE TABLE "V_SITE" (
      "SITE_ID" TEXT, "NAME" TEXT
    );
  `);
  // Valid wires, NULL, and dirty unmapped wire strings across union arms
  db.prepare(`INSERT INTO "EntNetworkElementView" VALUES (?, ?, ?, ?, ?, ?)`).run(
    "n1", "SW-1", "10.0.0.1", "0", "Huawei", "ne.category.switch"
  );
  db.prepare(`INSERT INTO "EntNetworkElementView" VALUES (?, ?, ?, ?, ?, ?)`).run(
    "n2", "SW-2", "10.0.0.2", "0", "Huawei", "LSW"
  );
  db.prepare(`INSERT INTO "EntNetworkElementView" VALUES (?, ?, ?, ?, ?, ?)`).run(
    "n3", "NULL-CLS", "10.0.0.3", "0", "Huawei", null
  );
  db.prepare(`INSERT INTO "EntNetworkElementView" VALUES (?, ?, ?, ?, ?, ?)`).run(
    "n4", "DIRTY-CLS", "10.0.0.4", "0", "Huawei", "weird_unmapped_wire"
  );
  db.prepare(`INSERT INTO "EntPonElement" VALUES (?, ?, ?, ?, ?, ?)`).run(
    "p1", "OLT-1", "10.0.1.1", "0", "Huawei", "ne.category.olt"
  );
  db.prepare(`INSERT INTO "EntCollaborationElement" VALUES (?, ?, ?, ?, ?)`).run(
    "c1", "COL-1", "10.0.2.1", "0", "Collaboration"
  );
  db.prepare(`INSERT INTO "PhysicalServerView" VALUES (?, ?, ?, ?, ?, ?)`).run(
    "s1", "SRV-1", "10.0.3.1", "0", "Huawei", "ne.category.server.rack"
  );
  db.prepare(`INSERT INTO "HuaweiStorageDevice" VALUES (?, ?, ?, ?, ?, ?)`).run(
    "t1", "STO-1", "10.0.4.1", "0", "Huawei", "EnterpriseStorage"
  );
  db.prepare(`INSERT INTO "EntDeviceFan" VALUES (?, ?, ?)`).run("f1", "FAN-OK", 1);
  db.prepare(`INSERT INTO "EntDeviceFan" VALUES (?, ?, ?)`).run("f2", "FAN-NULL", null);
  db.prepare(`INSERT INTO "EntDeviceFan" VALUES (?, ?, ?)`).run("f3", "FAN-DIRTY", 999);
  // Physical links for D1-019-style symmetric via-join + group_by(n)
  db.prepare(`INSERT INTO "EnterprisePhysicalLink" VALUES (?, ?, ?)`).run("lk1", "n1", "n2");
  db.prepare(`INSERT INTO "EnterprisePhysicalLink" VALUES (?, ?, ?)`).run("lk2", "n2", "n1");
  db.prepare(`INSERT INTO "EnterprisePhysicalLink" VALUES (?, ?, ?)`).run("lk3", "n1", "n4");
  db.prepare(`INSERT INTO "EnterprisePhysicalLink" VALUES (?, ?, ?)`).run("lk4", "p1", "n1");
  // Fans for D1-035-style joined ALL_DEVICES |> narrow(WithFan) |> connect(d->fans)
  db.prepare(`INSERT INTO "V_SITE" VALUES (?, ?)`).run("site-hq", "江州总部");
  db.prepare(`INSERT INTO "EnterpriseSlot" VALUES (?, ?, ?, ?, ?)`).run("nf1", "NFAN-1", "FAN", 1, "n1");
  db.prepare(`INSERT INTO "PhysicalServerFan" VALUES (?, ?, ?, ?)`).run("sf1", "SFAN-1", 1, "srv-ori-1");
  db.prepare(`INSERT INTO "SYS_Fan" VALUES (?, ?, ?, ?)`).run("stf1", "STFAN-1", 999, "t1");
  return db;
}

async function runQuery(compiler, db, source) {
  const { artifact } = compiler.compileWithSummary(source);
  const exec = createExecution(
    { model: MODEL_WASM, dialect: "Sqlite", sqlite: makeSqliteExecutor(db) },
    artifact,
    source
  );
  const res = await resolve(
    exec.program,
    {},
    {
      model: exec.executor,
      contextContractId: "dari-context/v2",
      context: { now: "2026-01-01T00:00:00.000Z", epochMillis: 1767225600000, timeZone: null },
    }
  );
  const rowsPlan = artifact.manifest.plans.rows?.plan;
  await exec.close();
  return { artifact, rowsPlan, res };
}

function parseMarkdownTable(md) {
  const lines = String(md ?? "").split("\n").filter((l) => l.startsWith("|"));
  if (lines.length < 2) return null;
  const splitRow = (l) => l.slice(1, -1).split("|").map((s) => s.trim());
  const headers = splitRow(lines[0]).map((h) => h.replace(/\s*[↑↓]$/, ""));
  const rows = [];
  for (let i = 2; i < lines.length; i++) {
    const vals = splitRow(lines[i]);
    const obj = {};
    for (let j = 0; j < headers.length; j++) obj[headers[j]] = vals[j] ?? "";
    rows.push(obj);
  }
  return rows;
}

function extractTableRows(res) {
  return parseMarkdownTable(res.answer) ?? parseMarkdownTable(res.dataDocument);
}

const compiler = await createIntegration({ model: MODEL_WASM, dialect: "Sqlite" });
const db = buildTestDb();

try {
  // 1. ALL_DEVICES pure projection of resource_class -> 0 CASE WHEN, wire_decode round-trips through sealArtifact/openArtifact
  {
    const src = `
data rows = query! {
    from(ic::ALL_DEVICES as d)
    |> project({ id: d.device_id, cls: d.resource_class })
    |> order_by(asc($.id))
    |> fit_to_view()
};
answer tree! { Answer [ Table(data = rows, spec = { columns: [$.id, $.cls] }) ] };
`;
    const { rowsPlan, res } = await runQuery(compiler, db, src);
    assert.ok(!rowsPlan.sql.includes("CASE"), `Expected 0 CASE in pure-proj ALL_DEVICES SQL:\n${rowsPlan.sql}`);
    const clsCol = rowsPlan.columns.find((c) => c.name === "cls");
    assert.ok(clsCol?.wire_decode, "Expected wire_decode metadata on cls column");
    assert.equal(clsCol.wire_decode.wire_kind, "String");
    assert.equal(clsCol.wire_decode.fallback, null);

    // Verify underlying codec decode directly through openArtifact-restored Type
    const execCheck = createExecution({ model: MODEL_WASM, dialect: "Sqlite" }, (await compiler.compileWithSummary(src)).artifact, src);
    const prep = execCheck.prepare(rowsPlan, []);
    assert.ok(prep.columns ? prep.columns.every((c) => !("wire_decode" in c)) : true);
    const clsType = execCheck.program.bindings.get("rows").result.element.fields.cls;
    assert.equal(clsType.kind, "option");
    assert.deepEqual(clsType.inner.codec.decode("ne.category.switch"), { tag: "NetworkSwitch" });
    assert.deepEqual(clsType.inner.codec.decode("LSW"), { tag: "NetworkSwitch" });
    assert.deepEqual(clsType.inner.codec.decode("ne.category.olt"), { tag: "PonOlt" });
    assert.deepEqual(clsType.inner.codec.decode("Collaboration"), { tag: "CollaborationTerminal" });
    assert.equal(clsType.inner.codec.decode("DeviceClassUnknown"), null);
    assert.equal(clsType.inner.codec.decode("weird_unmapped_wire"), null);
    await execCheck.close();

    const rows = extractTableRows(res);
    assert.ok(rows, `Could not find Table rows in answer: ${JSON.stringify(res).slice(0, 400)}`);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.cls]));
    assert.deepEqual(byId, {
      c1: "协作终端",
      n1: "网络交换机",
      n2: "网络交换机",
      n3: "",
      n4: "", // dirty unmapped wire decoded to null!
      p1: "光线路终端",
      s1: "机架服务器",
      t1: "企业闪存存储",
    });
    console.log("[wire-decode-e2e] 1. ALL_DEVICES pure proj + dirty unmapped wire -> null + seal/open: PASS");
  }

  // 2. ALL_DEVICES |> filter(resource_class == NetworkSwitch) -> 0 CASE, 0 UNION ALL, scans only EntNetworkElementView
  {
    const src = `
data rows = query! {
    from(ic::ALL_DEVICES as d)
    |> filter(d.resource_class == ic::ResourceClass::NetworkSwitch)
    |> project({ id: d.device_id, cls: d.resource_class })
    |> order_by(asc($.id))
    |> fit_to_view()
};
answer tree! { Answer [ Table(data = rows, spec = { columns: [$.id, $.cls] }) ] };
`;
    const { rowsPlan, res } = await runQuery(compiler, db, src);
    assert.ok(!rowsPlan.sql.includes("CASE"), `Expected 0 CASE in filtered SQL:\n${rowsPlan.sql}`);
    assert.ok(!rowsPlan.sql.includes("UNION ALL"), `Expected 0 UNION ALL (4 arms pruned):\n${rowsPlan.sql}`);
    assert.ok(rowsPlan.sql.includes("EntNetworkElementView"), "Expected EntNetworkElementView");
    assert.ok(!rowsPlan.sql.includes("EntPonElement"), "Expected EntPonElement pruned");
    assert.ok(!rowsPlan.sql.includes("HuaweiStorageDevice"), "Expected HuaweiStorageDevice pruned");
    const rows = extractTableRows(res);
    assert.deepEqual(rows, [
      { id: "n1", cls: "网络交换机" },
      { id: "n2", cls: "网络交换机" },
    ]);
    console.log("[wire-decode-e2e] 2. ALL_DEVICES filter NetworkSwitch -> 0 CASE, 0 UNION ALL, 1 arm: PASS");
  }

  // 3. ALL_DEVICES |> group_by(resource_class) -> keeps compacted CASE, NO wire_decode, collapses NULL + dirty into 1 group
  {
    const src = `
data rows = query! {
    from(ic::ALL_DEVICES as d)
    |> group_by({ cls: d.resource_class })
    |> project({ cls: $.cls, n: count() })
    |> order_by(asc($.cls))
    |> fit_to_view()
};
answer tree! { Answer [ Table(data = rows, spec = { columns: [$.cls, $.n] }) ] };
`;
    const { rowsPlan, res } = await runQuery(compiler, db, src);
    assert.ok(rowsPlan.sql.includes("CASE"), `GROUP BY must keep SQL CASE:\n${rowsPlan.sql}`);
    assert.ok(rowsPlan.sql.includes("IN ('ne.category.switch', 'LSW')"), `Expected compacted IN list:\n${rowsPlan.sql}`);
    const clsCol = rowsPlan.columns.find((c) => c.name === "cls");
    assert.ok(!clsCol?.wire_decode, "GROUP BY column must NOT have wire_decode");
    const rows = extractTableRows(res);
    const nullGroups = rows.filter((r) => r.cls === "");
    assert.equal(nullGroups.length, 1, `NULL and dirty wire must collapse into ONE null group, got: ${JSON.stringify(rows)}`);
    assert.equal(Number(nullGroups[0].n), 2, `Expected null group count=2, got: ${JSON.stringify(nullGroups)}`);
    console.log("[wire-decode-e2e] 3. ALL_DEVICES group_by keeps CASE, 1 collapsed null group (n=2): PASS");
  }

  // 4. Single-table Int identity CASE (EntDeviceFan.unifiedHealthStatus via D2-001 or direct scan)
  // Find a dataset that uses Int identity enum_map on unified_health_status if exposed in ic.onto
  {
    const probeSrc = `
data rows = query! {
    from(ic::STORAGE_FAN as f)
    |> project({ id: f.id, h: f.unified_health_status })
    |> order_by(asc($.id))
    |> fit_to_view()
};
answer tree! { Answer [ Table(data = rows, spec = { columns: [$.id, $.h] }) ] };
`;
    let probeRes;
    try {
      probeRes = compiler.compileWithSummary(probeSrc);
    } catch (e) {
      console.log("[wire-decode-e2e] 4. STORAGE_FAN skipped (model check:", e.message.slice(0, 80), ")");
    }
    if (probeRes) {
      const plan = probeRes.artifact.manifest.plans.rows.plan;
      const hCol = plan.columns.find((c) => c.name === "h");
      console.log(`[wire-decode-e2e] 4. STORAGE_FAN sqlHasCase=${plan.sql.includes("CASE")} wire_decode=${JSON.stringify(hCol?.wire_decode?.wire_kind ?? null)}`);
    }
  }

  // 5. Wave 2 D1-019 shape: via-join (d->links->attached_devices) + group_by(n) + PK-FD payload cls -> 0 CASE in sql & total_sql
  {
    const src = `
data neighbors = query! {
    from(ic::ALL_DEVICES as d)
    |> filter(d.resource_domain == ic::ResourceDomain::NetworkDevice)
    |> filter(d.name == "SW-1")
    |> connect(deny_none(d->links) as l)
    |> connect(deny_none(l->attached_devices) as n)
    |> filter(n.resource_domain != ic::ResourceDomain::NetworkDevice || n.device_id != d.device_id)
    |> group_by(n)
    |> project({
        id: n.device_id,
        name: n.name,
        domain: n.resource_domain,
        cls: n.resource_class,
        n_links: count_distinct(l.id)
    })
    |> order_by(asc($.name), asc($.domain), asc($.id))
    |> fit_to_view()
};
answer tree! {
    Answer [
        Kpi(label = "neighbors") [UseValue(ref = neighbors.total_count)],
        Table(data = neighbors, spec = { columns: [$.id, $.cls, $.n_links] })
    ]
};
`;
    const { artifact, res } = await runQuery(compiler, db, src);
    const plan = artifact.manifest.plans.neighbors.plan;
    assert.ok(!plan.sql.includes("CASE"), `Expected 0 CASE in D1-019-shape SQL:\n${plan.sql}`);
    assert.ok(!plan.total_sql.includes("CASE"), `Expected 0 CASE in D1-019-shape total_sql:\n${plan.total_sql}`);
    const clsCol = plan.columns.find((c) => c.name === "cls");
    assert.ok(clsCol?.wire_decode, "Expected wire_decode on D1-019-shape cls column");
    assert.equal(clsCol.wire_decode.wire_kind, "String");
    const rows = extractTableRows(res);
    assert.ok(rows, `Could not find Table rows in D1-019-shape answer: ${JSON.stringify(res).slice(0, 400)}`);
    const byId = Object.fromEntries(rows.map((r) => [r.id, { cls: r.cls, n_links: Number(r.n_links) }]));
    assert.deepEqual(byId, {
      n2: { cls: "网络交换机", n_links: 2 },
      n4: { cls: "", n_links: 1 },
      p1: { cls: "光线路终端", n_links: 1 },
    });
    assert.ok(String(res.answer).includes("3"), `Expected total=3 in answer: ${res.answer}`);
    console.log("[wire-decode-e2e] 5. D1-019 via-join + group_by(n): 0 CASE in sql & total_sql, wire_decode=String, exact counts & dirty->null: PASS");
  }

  // 6. Wave 2 STORAGE_FAN / unified_health_status Int domain sanity (arm 0 raw -> kept conservative, dirty 999 -> null on CASE arms)
  {
    const fanDb = new DatabaseSync(":memory:");
    fanDb.exec(`
      CREATE TABLE "EntNetworkElementView" ("id" TEXT, "name" TEXT, "ipAddress" TEXT, "projectId" TEXT, "refParentSubnet" TEXT);
      CREATE TABLE "PhysicalServerView" ("id" TEXT, "name" TEXT, "ipAddress" TEXT, "oriResId" TEXT, "projectId" TEXT, "refParentSubnet" TEXT);
      CREATE TABLE "HuaweiStorageDevice" ("id" TEXT, "name" TEXT, "ipAddress" TEXT, "projectId" TEXT, "parentResId" TEXT);
      CREATE TABLE "EnterpriseSlot" ("id" TEXT, "name" TEXT, "functionType" TEXT, "unifiedHealthStatus" INTEGER, "refParentNE" TEXT);
      CREATE TABLE "PhysicalServerFan" ("id" TEXT, "name" TEXT, "unifiedHealthStatus" INTEGER, "parentResId" TEXT);
      CREATE TABLE "SYS_Fan" ("id" TEXT, "name" TEXT, "unifiedHealthStatus" INTEGER, "parentResId" TEXT);
      CREATE TABLE "V_SITE" ("SITE_ID" TEXT, "NAME" TEXT);
      INSERT INTO "V_SITE" VALUES ('site-hq', '江州总部');
      INSERT INTO "EntNetworkElementView" VALUES ('n1', 'SW-1', '10.0.0.1', 'site-hq', NULL);
      INSERT INTO "PhysicalServerView" VALUES ('s1', 'SRV-1', '10.0.3.1', 'srv-ori-1', 'site-hq', NULL);
      INSERT INTO "HuaweiStorageDevice" VALUES ('t1', 'STO-1', '10.0.4.1', 'site-hq', NULL);
      INSERT INTO "EnterpriseSlot" VALUES ('nf1', 'NFAN-1', 'FAN', 1, 'n1');
      INSERT INTO "PhysicalServerFan" VALUES ('sf1', 'SFAN-1', 1, 'srv-ori-1');
      INSERT INTO "SYS_Fan" VALUES ('stf1', 'STFAN-1', 999, 't1');
    `);
    try {
      const src = `
data fans = query! {
    from(ic::ALL_DEVICES as d)
    |> narrow(ic::WithFan)
    |> filter(exists(d->site as s, s.site_name == "江州总部"))
    |> connect(deny_none(d->fans) as f)
    |> project({
        host_id: d.device_id, fan_id: f.component_id,
        fan: f.component_name, host: d.name,
        health: f.unified_health_status
    })
    |> order_by(asc($.host), asc($.fan), asc($.host_id))
    |> fit_to_view()
};
answer tree! { Answer [ Table(data = fans, spec = { columns: [$.fan_id, $.health] }) ] };
`;
      const { artifact, res } = await runQuery(compiler, fanDb, src);
      const plan = artifact.manifest.plans.fans.plan;
      const rows = extractTableRows(res);
      assert.ok(rows, `Could not find Table rows in D1-035-shape answer: ${JSON.stringify(res).slice(0, 400)}`);
      const byId = Object.fromEntries(rows.map((r) => [r.fan_id, r.health]));
      assert.equal(Object.keys(byId).length, 3, `Expected 3 fans, got: ${JSON.stringify(byId)}`);
      assert.equal(byId.stf1, "", `Dirty unmapped int 999 on SYS_Fan must map to empty/null, got: ${JSON.stringify(byId)}`);
      assert.equal(byId.sf1, byId.nf1, `Valid int 1 on PhysicalServerFan and EnterpriseSlot must match: ${JSON.stringify(byId)}`);
      console.log(`[wire-decode-e2e] 6. D1-035 joined WithFan (sqlCase=${plan.sql.includes("CASE")}, wd=${JSON.stringify(plan.columns.find((c) => c.name === "health")?.wire_decode?.wire_kind ?? null)}): 3 fans & dirty 999->null: PASS`);
    } finally {
      fanDb.close();
    }
  }

  // 7. Direct codec-descriptors.ts NULL safety: optional-guard NULL must stay null even when fallback != null
  {
    const { wrapCodecWithWireDecode } = await import(path.join(ROOT, "vendors", "dari", "packages", "dari-model", "src", "codec-descriptors.ts"));
    const baseCodec = {
      decode: (v) => ({ tag: String(v) }),
      encode: (x) => x.tag,
    };
    const strWrapped = wrapCodecWithWireDecode(baseCodec, {
      wire_kind: "String",
      entries: [["A", "KnownA"]],
      fallback: "UnknownFallback",
    }, true);
    assert.equal(strWrapped.decode(null), null, "nullable wire_decode must preserve SQL NULL despite non-null fallback");
    assert.deepEqual(strWrapped.decode("A"), { tag: "KnownA" });
    assert.deepEqual(strWrapped.decode("ZZZ"), { tag: "UnknownFallback" });

    const intWrapped = wrapCodecWithWireDecode(baseCodec, {
      wire_kind: "Int",
      entries: [["0", "10"], ["9007199254740991", "20"]],
      fallback: "99",
    }, true);
    assert.equal(intWrapped.decode(null), null, "nullable Int wire_decode must preserve SQL NULL despite non-null fallback");
    assert.deepEqual(intWrapped.decode(0), { tag: "10" });
    assert.deepEqual(intWrapped.decode(Number.MAX_SAFE_INTEGER), { tag: "20" });
    assert.deepEqual(intWrapped.decode(999), { tag: "99" });
    console.log("[wire-decode-e2e] 7. wrapCodecWithWireDecode NULL safety + non-null fallback + MAX_SAFE_INTEGER: PASS");
  }

  console.log("[wire-decode-e2e] ALL E2E CHECKS PASSED!");
} finally {
  db.close();
  await compiler.close();
}
