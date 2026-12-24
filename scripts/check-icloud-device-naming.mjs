// 六类设备命名归一化验收：知识/契约一致性、身份筛选、厂商分组与任一端链路查询。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve as pathResolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const [artifact, adapter] = process.argv.slice(2);
assert.ok(
  artifact && adapter,
  'Usage: node --experimental-strip-types scripts/check-icloud-device-naming.mjs <ontology_ic.wasm> <telora-model.ts>',
);

const adapterUrl = pathToFileURL(pathResolve(adapter));
const requireAdapter = createRequire(adapterUrl);
const coreName = Object.keys(requireAdapter('../package.json').dependencies).find((name) =>
  name.endsWith('/dari-core'),
);
const { check, resolve } = await import(pathToFileURL(requireAdapter.resolve(coreName)));
const { openModel, fetchWasmGcKnowledge } = await import(adapterUrl);
const { collectProgrammedKnowledge } = await import(new URL('./programmed-knowledge.ts', adapterUrl));
const payload = await fetchWasmGcKnowledge(artifact);
const { graph } = await collectProgrammedKnowledge(payload.knowledge);
const facts = new Map(graph.facts.map((f) => [f.key, f.value]));
const contract = JSON.parse(
  readFileSync(new URL('../model_ic/data/generation-contract.json', import.meta.url), 'utf8'),
).model;

// 1. 静态知识与 generation-contract 一致性核对
for (const retiredId of ['source_FCSwitchDevice', 'source_EntCollaborationElement']) {
  assert.equal(facts.get(`datasets/${retiredId}`), undefined);
  assert.equal(
    contract.datasets.some((d) => d.id === retiredId),
    false,
  );
  assert.equal(
    contract.dimensions.some((d) => d.dataset === retiredId),
    false,
  );
  assert.equal(
    contract.relations.some((r) => r.from_dataset === retiredId || r.to_dataset === retiredId),
    false,
  );
}

// 私有来源不形成无名字段，公开分类仍可从成员注释取得业务说明。
for (const dataset of payload.knowledge.data.datasets) {
  assert.ok(dataset.fields.every(field => field.name && !field.name.startsWith('_')), dataset.id);
  assert.ok(dataset.relations.every(r => r.from_key !== '' && r.to_key !== ''), dataset.id);
}
for (const entity of payload.knowledge.data.prepared_entities) {
  const names = new Set(entity.fields.map(field => field.name));
  assert.ok(entity.grain.every(key => names.has(key)), entity.id);
  for (const member of [...entity.dimensions, ...entity.measures]) {
    assert.ok(member.field_name === null || names.has(member.field_name), `${entity.id}.${member.id}`);
  }
}
const cardKind = facts.get('datasets/network_slot').dimensions.card_kind;
assert.ok(cardKind.names.includes('是否子卡'));
assert.match(cardKind.doc, /区分槽位单板与子卡/);
assert.equal(cardKind.field, undefined);

const expectedDatasets = [
  ['network_device', 'NETWORK_DEVICE', 'EntNetworkElementView', 'NetworkDeviceById', true],
  ['pon_device', 'PON_DEVICE', 'EntPonElement', 'PonElementById', true],
  ['pon_olt_role', 'PON_OLT', 'EntPonElement', 'PonElementById', true],
  ['pon_onu_role', 'PON_ONU', 'EntPonElement', 'PonElementById', true],
  ['server_device', 'SERVER_DEVICE', 'PhysicalServerView', 'ServerById', true],
  ['fc_switch_device', 'FC_SWITCH', 'FCSwitchDevice', 'StorageById', true],
  ['storage_device', 'STORAGE_DEVICE', 'HuaweiStorageDevice', 'StorageById', true],
  ['collaboration_device', 'COLLABORATION_DEVICE', 'EntCollaborationElement', 'CollaborationById', false],
];

for (const [datasetId, , table, idType, hasManufacturer] of expectedDatasets) {
  const dsFact = facts.get(`datasets/${datasetId}`);
  assert.ok(dsFact, `Missing knowledge dataset ${datasetId}`);
  assert.equal(dsFact.extension?.table ?? dsFact.source, table);
  assert.deepEqual(dsFact.grain, ['id']);
  assert.equal(dsFact.fields.id?.column, 'id');
  assert.ok(dsFact.fields.id?.type.endsWith(idType));
  assert.equal(dsFact.dimensions.id?.field, `datasets/${datasetId}#fields/id`);
  assert.equal(dsFact.dimensions.id?.filterable, true);

  const cDs = contract.datasets.find((d) => d.id === datasetId);
  assert.ok(cDs, `Missing contract dataset ${datasetId}`);
  assert.equal(cDs.table, table);
  assert.deepEqual(cDs.grain, ['id']);
  assert.equal(cDs.fields.find((f) => f.column === 'id')?.name, 'id');

  const cIdDim = contract.dimensions.find((d) => d.dataset === datasetId && d.column === 'id');
  assert.equal(cIdDim?.id, 'id');
  assert.equal(cIdDim?.filterable, true);

  if (hasManufacturer) {
    assert.equal(dsFact.fields.manufacturer?.column, 'manufacturer');
    assert.equal(dsFact.dimensions.manufacturer?.field, `datasets/${datasetId}#fields/manufacturer`);
    assert.equal(cDs.fields.find((f) => f.column === 'manufacturer')?.name, 'manufacturer');
    const cMfgDim = contract.dimensions.find(
      (d) => d.dataset === datasetId && d.column === 'manufacturer',
    );
    assert.equal(cMfgDim?.id, 'manufacturer');
  } else {
    assert.equal(dsFact.fields.manufacturer, undefined);
    assert.equal(dsFact.dimensions.manufacturer, undefined);
    assert.equal(cDs.fields.find((f) => f.column === 'manufacturer'), undefined);
  }
}

const host = await openModel(artifact);
const db = new DatabaseSync(':memory:');

async function evaluate(query) {
  const program = check(
    `data rows = query! { ${query} }; answer tree! { Answer [Table(data = rows)] };`,
    host.model,
  );
  const result = await resolve(
    program,
    {},
    {
      model: {
        contractId: host.model.contractId,
        implementationId: host.model.implementationId,
        execute(plan, parameters, includeTotal) {
          const bound = host.bind(plan, parameters);
          const rows = db.prepare(bound.sql).all(...bound.bindings).map((row) => ({ ...row }));
          let total;
          if (includeTotal) {
            const totalBound = host.bind(plan, parameters, true);
            const totalRow = db.prepare(totalBound.sql).get(...totalBound.bindings);
            total = Number(Object.values(totalRow)[0]);
          }
          return {
            ...bound,
            rows,
            total,
          };
        },
      },
    },
  );
  return { program, rows: result.values.rows };
}

try {
  db.exec(`
    CREATE TABLE V_SITE (SITE_ID TEXT, SITE_NAME TEXT);
    INSERT INTO V_SITE VALUES ('site-1', 'Site One');

    CREATE TABLE EntNetworkElementView (
      id TEXT, name TEXT, manufacturer TEXT, classification TEXT,
      ipAddress TEXT, mac TEXT, sn TEXT, productName TEXT, unifiedStatus TEXT,
      projectId TEXT, refParentSubnet TEXT
    );
    CREATE TABLE EntPonElement (
      id TEXT, name TEXT, manufacturer TEXT, classification TEXT,
      ipAddress TEXT, mac TEXT, sn TEXT, productName TEXT, unifiedStatus TEXT,
      projectId TEXT, refParentSubnet TEXT
    );
    CREATE TABLE PhysicalServerView (
      id TEXT, name TEXT, manufacturer TEXT, classification TEXT,
      ipAddress TEXT, mac TEXT, sn TEXT, productName TEXT, unifiedStatus TEXT,
      projectId TEXT, refParentSubnet TEXT
    );
    CREATE TABLE HuaweiStorageDevice (
      id TEXT, name TEXT, manufacturer TEXT, tenantId TEXT,
      ipAddress TEXT, mac TEXT, sn TEXT, productmodel TEXT, unifiedStatus TEXT,
      projectId TEXT, parentResId TEXT
    );
    CREATE TABLE EntCollaborationElement (
      id TEXT, name TEXT, classification TEXT, tenantId TEXT,
      ipAddress TEXT, mac TEXT, sn TEXT, productName TEXT, unifiedStatus TEXT
    );
    CREATE TABLE EnterprisePhysicalLink (
      id TEXT, name TEXT, linkType INTEGER, direction TEXT, linkStatus INTEGER,
      aNeResId TEXT, zNeResId TEXT
    );
    CREATE TABLE T_CURRENT_ALARM (
      CSN INTEGER, MEDN TEXT, TENANTID TEXT, MECATEGORY TEXT
    );
  `);

  db.exec(`
    INSERT INTO EntNetworkElementView VALUES
      ('dev-1', 'Net 1', 'Huawei', 'ne.category.lsw', '10.0.0.1', '00:11:22:33:00:01', 'SN-N1', 'S5735', '0', 'site-1', NULL),
      ('dev-2', 'Net 2', 'Huawei', 'ne.category.lsw', '10.0.0.2', '00:11:22:33:00:02', 'SN-N2', 'S5735', '0', 'site-1', NULL),
      ('dev-3', 'Net 3', 'Cisco', 'ne.category.router', '10.0.0.3', NULL, 'SN-N3', 'NE40E', '0', 'site-1', NULL);
    INSERT INTO EntPonElement VALUES
      ('dev-1', 'OLT 1', 'Huawei', 'ne.category.olt', '10.0.1.1', '00:11:22:33:01:01', 'SN-P1', 'MA5800', '0', 'site-1', NULL),
      ('dev-2', 'ONU 2', 'Huawei', 'ne.category.pon.onu', '10.0.1.2', '00:11:22:33:01:02', 'SN-P2', 'HG8245', '0', 'site-1', NULL),
      ('dev-3', 'OLT 3', 'Cisco', 'ne.category.olt', '10.0.1.3', NULL, 'SN-P3', 'MA5800', '0', 'site-1', NULL);
    INSERT INTO PhysicalServerView VALUES
      ('dev-1', 'Srv 1', 'Huawei', 'ne.category.server', '10.0.2.1', '00:11:22:33:02:01', 'SN-S1', '2288H', '0', 'site-1', NULL),
      ('dev-2', 'Srv 2', 'Huawei', 'ne.category.server', '10.0.2.2', '00:11:22:33:02:02', 'SN-S2', '2288H', '0', 'site-1', NULL),
      ('dev-3', 'Srv 3', 'Cisco', 'ne.category.server', '10.0.2.3', NULL, 'SN-S3', '2488H', '0', 'site-1', NULL);
    INSERT INTO HuaweiStorageDevice VALUES
      ('dev-1', 'FC 1', 'Huawei', 'tenant-1', '10.0.3.1', '00:11:22:33:03:01', 'SN-F1', 'SNS2624', '0', 'site-1', NULL),
      ('dev-2', 'FC 2', 'Huawei', 'tenant-1', '10.0.3.2', '00:11:22:33:03:02', 'SN-F2', 'SNS2624', '0', 'site-1', NULL),
      ('dev-3', 'FC 3', 'Cisco', 'tenant-1', '10.0.3.3', NULL, 'SN-F3', 'SNS5192', '0', 'site-1', NULL);
    INSERT INTO HuaweiStorageDevice VALUES
      ('sto-1', 'Sto 1', 'Huawei', 'EnterpriseStorage', '10.0.4.1', '00:11:22:33:04:01', 'SN-T1', 'Dorado5000', '0', 'site-1', NULL),
      ('sto-2', 'Sto 2', 'Huawei', 'EnterpriseStorage', '10.0.4.2', '00:11:22:33:04:02', 'SN-T2', 'Dorado5000', '0', 'site-1', NULL),
      ('sto-3', 'Sto 3', 'Cisco', 'EnterpriseStorage', '10.0.4.3', NULL, 'SN-T3', 'Dorado8000', '0', 'site-1', NULL);
    ALTER TABLE HuaweiStorageDevice ADD COLUMN deviceType TEXT;
    ALTER TABLE HuaweiStorageDevice ADD COLUMN subClassName TEXT;
    UPDATE HuaweiStorageDevice SET deviceType='fcswitch',subClassName='FCSwitchDevice' WHERE id LIKE 'dev-%';
    INSERT INTO EntCollaborationElement VALUES
      ('dev-1', 'Col 1', 'Collaboration', 'tenant-1', '10.0.5.1', '00:11:22:33:05:01', 'SN-C1', 'IdeaHub', '0');
    INSERT INTO EnterprisePhysicalLink VALUES
      ('link-a', 'Link A', 1, 'bidirectional', 0, 'dev-1', 'dev-other'),
      ('link-z', 'Link Z', 1, 'unidirectional', 0, 'dev-other', 'dev-1'),
      ('link-other', 'Link Other', 1, 'bidirectional', 0, 'dev-2', 'dev-3');
    INSERT INTO T_CURRENT_ALARM VALUES
      (101, 'dev-1', 'tenant-1', 'FCSwitchDevice'),
      (102, 'dev-1', 'tenant-2', 'FCSwitchDevice'),
      (103, 'SN-C1', 'tenant-1', 'CollaborationElement');
  `);

  for (const [, dataset, , idType, hasManufacturer] of expectedDatasets) {
    if (['PON_OLT', 'PON_ONU'].includes(dataset)) continue;
    const device = `from(ic::${dataset} as d)`;
    const selected = `filter(d.id == ic::${idType}("dev-1"))`;
    const identity = await evaluate(`
      ${device} |> ${selected}
      |> project({id: d.id, ${hasManufacturer ? 'maker: d.manufacturer' : 'name: d.name'}})
      |> order_by(asc($.id)) |> top(20)
    `);
    assert.deepEqual(identity.rows, hasManufacturer
      ? [{ id: 'dev-1', maker: { tag: 'Huawei' } }]
      : [{ id: 'dev-1', name: 'Col 1' }], dataset);
    await assert.rejects(evaluate(`
      ${device} |> filter(d.id == "dev-1") |> project({id: d.id})
      |> order_by(asc($.id)) |> top(20)
    `), new RegExp(idType));
    if (!hasManufacturer) continue;

    const makers = await evaluate(`
      ${device} |> group_by({maker: allow_none(d.manufacturer)})
      |> project({maker: $.maker, n: count()})
      |> order_by(asc($.maker)) |> top(20)
    `);
    const scale = dataset === 'STORAGE_DEVICE' ? 2 : 1;
    assert.deepEqual(new Map(makers.rows.map(row => [row.maker.tag, row.n])),
      new Map([['Cisco', scale], ['Huawei', 2 * scale]]), dataset);

    const links = async (role, filter = '') => (await evaluate(`
      ${device} |> ${selected} |> connect(deny_none(d->${role}) as l)
      ${filter}
      |> project({link_id: l.id, direction: l.direction})
      |> order_by(asc($.link_id)) |> top(20)
    `)).rows;
    const a = { link_id: 'link-a', direction: { tag: 'Bidirectional' } };
    const z = { link_id: 'link-z', direction: { tag: 'Unidirectional' } };
    assert.deepEqual(await links('a_end_links'), [a], dataset);
    assert.deepEqual(await links('z_end_links'), [z], dataset);
    assert.deepEqual(await links('links'), [a, z], dataset);
    assert.deepEqual(await links('links',
      '|> filter(deny_none(l.direction == ic::PhysicalLinkDirection::Bidirectional))'), [a], dataset);
  }

  const bySerial = `
    from(ic::COLLABORATION_DEVICE as c)
    |> filter(contains(c.serial_number, "SN-C"))
    |> project({serial: c.serial_number}) |> project({code: $.serial})
    |> order_by(asc($.code)) |> top(20)
  `;
  const serialResult = await evaluate(bySerial);
  assert.deepEqual(serialResult.program.bindings.get('rows').result.keyColumns, ['code']);
  assert.deepEqual(serialResult.rows, [{code: 'SN-C1'}]);
  const mixedIdentities = bySerial.replace('contains(c.serial_number, "SN-C")', 'c.serial_number == c.id');
  await assert.rejects(evaluate(mixedIdentities), /CheckFailed/);
  const unionSerial = await evaluate(`
    from(ic::ALL_DEVICES as d)
    |> filter(contains(d.serial_number, "SN-C") |> unwrap_or(False))
    |> project({code: d.serial_number}) |> order_by(asc($.code)) |> top(20)
  `);
  assert.deepEqual(unionSerial.rows, serialResult.rows);

  const colAlarms = await evaluate(`
    from(ic::CURRENT_ALARM as a)
    |> filter(exists(a->main_collaboration_device as c, c.id == ic::CollaborationById("dev-1")))
    |> project({csn: a.alarm_sequence_number}) |> order_by(asc($.csn)) |> top(20)
  `);
  assert.deepEqual(colAlarms.rows, [{ csn: 103 }]);
  const colCounts = await evaluate(`
    from(ic::CURRENT_ALARM as a) |> connect(deny_none(a->main_collaboration_device) as c)
    |> group_by({id: c.id}) |> project({id: $.id, n: count()})
    |> order_by(asc($.id)) |> top(20)
  `);
  assert.deepEqual(colCounts.rows, [{ id: 'dev-1', n: 1 }]);

  db.exec(`
    UPDATE EnterprisePhysicalLink SET linkStatus=2 WHERE id='link-a';
    UPDATE EnterprisePhysicalLink SET linkStatus=3 WHERE id='link-z';
    CREATE TABLE EnterpriseSlot (id TEXT, functionType TEXT, isDaughterCard INTEGER);
    INSERT INTO EnterpriseSlot VALUES ('a','FAN',1),('b','PWR',0),('c','OTHER',0),('d','FAN',NULL),('e',NULL,1);
  `);
  const faults = await evaluate(`
    from(ic::PHYSICAL_LINK as l) |> filter(deny_none(l.status == ic::PhysicalLinkStatus::Fault))
    |> project({id: l.id}) |> order_by(asc($.id)) |> top(20)
  `);
  assert.deepEqual(faults.rows, [{id:'link-a'}, {id:'link-z'}]);
  db.exec(`
    ALTER TABLE V_SITE ADD COLUMN SITE_TYPE TEXT;
    INSERT INTO V_SITE VALUES ('s2','Campus','2'), ('s3','Cloud','1'), ('s4','Local','2048');
  `);
  for (const [source, key, expected] of [
    ['PHYSICAL_LINK', 'status', [['Fault', 2], ['Normal', 1]]],
    ['SITE', 'site_source', [['OcCloudCampus', 1], ['OcImasterCloud', 1], ['OpNeosight', 1], [null, 1]]],
    ['SITE', 'site_type', [['Online', 2], ['Offline', 1], [null, 1]]],
    ['NETWORK_SLOT', 'function_type', [['Fan',2], ['Pwr',1], ['Other',1], [null,1]]],
    ['NETWORK_SLOT', 'card_kind', [['DaughterCard',2], ['MainBoard',2], [null,1]]],
  ]) {
    const {rows} = await evaluate(`
      from(ic::${source} as s) |> group_by({k: allow_none(s.${key})})
      |> project({k: $.k, n: count()}) |> order_by(asc($.k)) |> top(20)
    `);
    assert.equal(rows.length, expected.length, key);
    assert.deepEqual(new Map(rows.map(row => [row.k?.tag ?? row.k, row.n])), new Map(expected), key);
  }
  const unionDevices = await evaluate(`
    from(ic::ALL_DEVICES as d) |> filter(d.device_id == ic::DeviceById("dev-1"))
    |> project({id: d.device_id, kind: d.resource_domain, name: d.name, ip: d.ip_address, mac: d.mac_address})
    |> order_by(asc($.name), asc($.id)) |> top(20)
  `);
  assert.equal(unionDevices.rows.length, 5);
  assert.deepEqual(
    unionDevices.rows.map((row) => ({ kind: row.kind?.tag, name: row.name, ip: row.ip, mac: row.mac })),
    [
      { kind: 'Collaboration', name: 'Col 1', ip: '10.0.5.1', mac: '00:11:22:33:05:01' },
      { kind: 'Storage', name: 'FC 1', ip: '10.0.3.1', mac: '00:11:22:33:03:01' },
      { kind: 'NetworkDevice', name: 'Net 1', ip: '10.0.0.1', mac: '00:11:22:33:00:01' },
      { kind: 'PonElement', name: 'OLT 1', ip: '10.0.1.1', mac: '00:11:22:33:01:01' },
      { kind: 'Server', name: 'Srv 1', ip: '10.0.2.1', mac: '00:11:22:33:02:01' },
    ],
  );

  const managedByName = await evaluate(`
    from_union!(ic::AbstractDevice + ic::IsManaged, ic::ALL_DEVICES as d)
    |> filter(d.name == "Net 1") |> project({name: d.name, ip: d.ip_address, mac: d.mac_address})
    |> order_by(asc($.name)) |> top(20)
  `);
  assert.deepEqual(managedByName.rows, [
    { name: 'Net 1', ip: '10.0.0.1', mac: '00:11:22:33:00:01' },
  ]);

  const managedPonRoles = await evaluate(`
    from_union!(ic::AbstractDevice + ic::IsManaged, ic::ALL_DEVICES as d)
    |> project({kind: d.resource_domain, name: d.name, class: d.resource_class, ip: d.ip_address, mac: d.mac_address})
    |> filter($.kind == ic::ResourceDomain::PonElement)
    |> order_by(asc($.name)) |> top(20)
  `);
  assert.deepEqual(
    managedPonRoles.rows.map((row) => ({ name: row.name, class: row.class?.tag, ip: row.ip, mac: row.mac })),
    [
      { name: 'OLT 1', class: 'PonOlt', ip: '10.0.1.1', mac: '00:11:22:33:01:01' },
      { name: 'OLT 3', class: 'PonOlt', ip: '10.0.1.3', mac: null },
      { name: 'ONU 2', class: 'PonOnu', ip: '10.0.1.2', mac: '00:11:22:33:01:02' },
    ],
  );

  const unionByMacEq = await evaluate(`
    from(ic::ALL_DEVICES as d)
    |> filter((d.mac_address == "00:11:22:33:04:01") |> unwrap_or(False))
    |> project({kind: d.resource_domain, name: d.name, mac: d.mac_address})
    |> order_by(asc($.name)) |> top(20)
  `);
  assert.deepEqual(
    unionByMacEq.rows.map((row) => ({ kind: row.kind?.tag, name: row.name, mac: row.mac })),
    [{ kind: 'Storage', name: 'Sto 1', mac: '00:11:22:33:04:01' }],
  );

  const byMac = `
    from(ic::ALL_DEVICES as d)
    |> filter(contains(d.mac_address, "33:00:") |> unwrap_or(False))
    |> project({name: d.name, mac: d.mac_address})
    |> order_by(asc($.name)) |> top(20)
  `;
  const searchable = byMac.replace('from(ic::ALL_DEVICES as d)', 'union_all!(ic::AbstractDevice, [from(ic::NETWORK_DEVICE as n), from(ic::SERVER_DEVICE as s)] as d)');
  const macMatches = (await evaluate(byMac)).rows;
  assert.deepEqual(macMatches, (await evaluate(searchable)).rows);
  assert.deepEqual(macMatches, [
    { name: 'Net 1', mac: '00:11:22:33:00:01' },
    { name: 'Net 2', mac: '00:11:22:33:00:02' },
  ]);

  const unionAttachedLinks = await evaluate(`
    from(ic::ALL_DEVICES as d)
    |> filter(exists(d->links as l, l.id == ic::PhysicalLinkById("link-a")))
    |> project({id: d.device_id, kind: d.resource_domain, name: d.name})
    |> order_by(asc($.name), asc($.id)) |> top(20)
  `);
  assert.equal(unionAttachedLinks.rows.length, 4);
  assert.ok(unionAttachedLinks.rows.some((row) => row.kind?.tag === 'Storage' && row.id === 'dev-1'));
  assert.ok(!unionAttachedLinks.rows.some((row) => row.kind?.tag === 'Collaboration'));

  const linkSites = await evaluate(`
    from(ic::PHYSICAL_LINK as l) |> connect(deny_none(l->endpoint_sites) as s)
    |> group_by({site: s.id}) |> project({site: $.site, links: count_distinct(l.id)})
    |> order_by(asc($.site)) |> top(20)
  `);
  assert.deepEqual(linkSites.rows, [{ site: 'site-1', links: 3 }]);

  // The link fixtures deliberately reuse IDs. Restore global uniqueness before resolving alarm references.
  db.exec(`
    UPDATE EntNetworkElementView SET id='net-' || id;
    UPDATE EntPonElement SET id='pon-' || id;
    UPDATE PhysicalServerView SET id='srv-' || id;
    UPDATE EntCollaborationElement SET id='col-' || id;
    INSERT INTO EntPonElement (id, name, classification) VALUES ('split', 'Splitter', 'ne.category.pon.spl');
    INSERT INTO T_CURRENT_ALARM VALUES
      (104, 'net-dev-1', 'tenant-2', 'PhysicalServer'),
      (105, 'pon-dev-1', 'tenant-2', 'EntPonElement'),
      (106, 'pon-dev-2', 'tenant-2', 'EntPonElement'),
      (107, 'split', 'tenant-1', 'EntPonElement'),
      (108, 'SN-N1', 'tenant-1', 'NetworkElement'),
      (109, 'net-dev-1', 'tenant-1', 'SystemService'),
      (110, '', 'tenant-1', 'NetworkElement'),
      (111, NULL, 'tenant-1', 'system'),
      (112, 'srv-dev-1', NULL, NULL);
  `);
  const fcAlarms = await evaluate(`
    from(ic::FC_SWITCH as f) |> connect(deny_none(f->main_alarms) as a)
    |> project({csn: a.alarm_sequence_number, id: f.id}) |> order_by(asc($.csn)) |> top(20)
  `);
  assert.deepEqual(fcAlarms.rows, [{ csn: 101, id: 'dev-1' }, { csn: 102, id: 'dev-1' }]);

  const resolved = await evaluate(`
    from(ic::CURRENT_ALARM as a) |> connect(deny_none(a->main_device) as d)
    |> project({csn: a.alarm_sequence_number, id: d.device_id}) |> order_by(asc($.csn)) |> top(20)
  `);
  assert.deepEqual(resolved.rows, [
    { csn: 101, id: 'dev-1' }, { csn: 102, id: 'dev-1' }, { csn: 103, id: 'col-dev-1' },
    { csn: 104, id: 'net-dev-1' }, { csn: 105, id: 'pon-dev-1' }, { csn: 106, id: 'pon-dev-2' },
    { csn: 112, id: 'srv-dev-1' },
  ]);
  const identities = await evaluate(`
    from(ic::CURRENT_ALARM as a)
    |> project({csn:a.alarm_sequence_number,id:a.main_device_id,domain:a.main_resource_domain})
    |> order_by(asc($.csn)) |> top(20)
  `);
  assert.deepEqual(identities.rows.map(row => row.domain?.tag ?? null), [
    'Storage', 'Storage', 'Collaboration', 'NetworkDevice', 'PonElement', 'PonElement',
    null, null, null, null, null, 'Server',
  ]);
  assert.deepEqual(identities.rows.filter(row => row.id != null).map(({csn, id}) => ({csn, id})), resolved.rows);

  // Compare physical plans across backends. Invalid references belong only to the lookup fixture above.
  db.exec(`DELETE FROM T_CURRENT_ALARM WHERE CSN IN (107,108);
           ALTER TABLE T_CURRENT_ALARM ADD COLUMN CLEARED INTEGER DEFAULT 0;
           ALTER TABLE T_CURRENT_ALARM ADD COLUMN SEVERITY INTEGER DEFAULT 1;
           UPDATE T_CURRENT_ALARM SET SEVERITY=2 WHERE CSN >= 109 AND CSN <= 111;`);
  const expected = new Set(resolved.rows.map(row => row.id)).size;
  for (const dialect of ['Sqlite', 'Postgres', 'Uql']) {
    const backend = await openModel(artifact, dialect);
    try {
      function compile(query, table = false, parameters = []) {
        let plan;
        const view = table ? 'Table(data=rows)' : 'UseValue(ref=rows)';
        check(`data rows=query!{${query}}; answer tree! {Answer [${view}]};`, {
          ...backend.model,
          check_type(intent, input) {
            const result = backend.model.check_type(intent, input);
            plan = result.plan;
            return result;
          },
        });
        const bound = backend.bind(plan, parameters);
        return { ...bound, text: bound.sql.replace(/["`]/g, '') };
      }
      const alarms = 'from(ic::CURRENT_ALARM as a)';
      const active = 'a.cleared == ic::AlarmCleared::Uncleared';
      const connect = 'connect(deny_none(a->main_device) as d)';
      const count = 'project({id:d.device_id}) |> count_distinct($.id)';
      const display = 'project({id:d.device_id,name:d.name}) |> order_by(asc($.id)) |> top(10)';
      const plans = [
        compile(`${alarms} |> ${connect} |> ${count}`),
        compile(`${alarms} |> project({id:a.main_device_id}) |> count_distinct($.id)`),
        compile(`${alarms} |> filter(${active}) |> ${connect} |> ${count}`),
        compile(`from_union!(ic::AbstractDevice + ic::IsManaged, ic::ALL_DEVICES as d)
          |> filter(exists(d->main_alarms as a, ${active})) |> count()`),
        compile(`${alarms} |> group_by({s:a.severity}) |> project({s:$.s,n:count_distinct(a.main_device_id)})
          |> order_by(asc($.s)) |> top(10)`, true),
      ];
      for (const stmt of plans) {
        assert.equal(stmt.text.match(/FROM T_CURRENT_ALARM/g)?.length, 1, stmt.sql);
        assert.doesNotMatch(stmt.text, /\bJOIN\b|UNION ALL/i);
        assert.match(stmt.text, /COUNT\(DISTINCT/i);
        assert.match(stmt.text, /CASE WHEN .*MECATEGORY.* THEN .*MEDN/s);
      }
      for (const stmt of plans.slice(2, 4)) assert.match(stmt.text, /WHERE .*CLEARED/);
      if (dialect === 'Sqlite') {
        for (const stmt of plans.slice(0, 4)) {
          assert.equal(db.prepare(stmt.sql).get(...stmt.bindings).count, expected);
        }
        const grouped = plans[4];
        assert.deepEqual(db.prepare(grouped.sql).all(...grouped.bindings).map(row => row.n).sort(), [0, expected]);
      }
      const groupedCount = compile(`${alarms} |> filter(${active})
        |> group_by({id:deny_none(a.main_device_id)}) |> project({id:$.id}) |> count()`);
      assert.doesNotMatch(groupedCount.text, /JOIN/);
      assert.match(groupedCount.text, /COUNT\(DISTINCT/);
      const major = compile(`${alarms} |> filter(${active} && a.severity == ic::AlarmSeverity::Major)
        |> project({id:a.main_device_id}) |> count_distinct($.id)`);
      assert.doesNotMatch(major.text, /JOIN/);
      assert.match(major.text, /WHERE .*CLEARED.*SEVERITY/);
      const pair = compile(`${alarms} |> project({id:a.main_device_id,domain:a.main_resource_domain})
        |> order_by(asc($.id)) |> top(10)`, true);
      assert.equal(pair.text.match(/JOIN EntCollaborationElement/g)?.length, 1, pair.sql);
      const all = compile(`${alarms} |> ${connect} |> ${display}`, true);
      assert.match(all.text, /JOIN EntCollaborationElement AS node_1 ON .*MEDN = node_1.sn/);
      const network = compile(`${alarms} |> ${connect}
        |> filter(d.resource_domain == ic::ResourceDomain::NetworkDevice && contains(d.name,"xxx"))
        |> ${display}`, true, ['xxx']);
      assert.deepEqual([...network.text.matchAll(/JOIN (\w+)/g)].map(m => m[1]), ['EntNetworkElementView']);
      assert.ok(network.bindings.some(value => String(value).includes('xxx')));
      const filtered = compile(`${alarms} |> ${connect} |> filter(contains(d.name,"xxx")) |> ${count}`, false, ['xxx']);
      assert.match(filtered.text, /JOIN EntCollaborationElement/);
    } finally {
      await backend.close();
    }
  }
  console.log(
    'Passed: all 6 managed device families verified for identity filtering, manufacturer grouping, A/Z/attached links, direction preservation, FC & collaboration alarms, ALL_DEVICES, DEVICE_ATTACHED_LINK, and link endpoint sites',
  );
} finally {
  db.close();
  await host.close();
}
