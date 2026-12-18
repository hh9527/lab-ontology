import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const module = new WebAssembly.Module(readFileSync(process.argv[2]));
const sections = WebAssembly.Module.customSections(module, 'telora.build.information');
assert.equal(sections.length, 1);
const publication = JSON.parse(new TextDecoder().decode(sections[0])).entries['ontology.knowledge'];
const {graph} = new Function('data', publication.program)(publication.data);
const facts = new Map(graph.facts.map(fact => [fact.key, fact.value]));

const manufacturerSources = {
  network_device: 'manufacturer', server_device: 'manufacturer', storage_device: 'manufacturer',
  pon_device: 'manufacturer', pon_olt_role: 'manufacturer', pon_onu_role: 'manufacturer',
  server_fan: 'manufacturer', server_psu: 'manufacturer', frame: 'raw_manufacturer',
  network_slot: 'raw_manufacturer', source_PhysicalServerDisk: 'raw_manufacturer',
  server_memory: 'raw_manufacturer', source_PhysicalServerProcessor: 'raw_manufacturer',
  source_SYS_PowerSupply: 'raw_manufacturer', source_PhysicalServerNetworkAdapter: 'card_manufacturer',
  source_EnterpriseOpticalModule: 'vendor_name', source_PhysicalServerOpticalModule: 'vendor_name',
  source_SYS_StorageDisk: 'vendor',
};
const brandValues = facts.get('datasets/network_device').dimensions.manufacturer_brand.canonical_values;
assert.equal(brandValues.length, 117);
assert.equal(new Set(brandValues.flatMap(value => value.wires.map(wire => wire.Text))).size, 161);
assert.deepEqual(brandValues.find(value => value.id === 'Huawei').wires.map(wire => wire.Text),
  ['HUAWEI', 'Huawei Technologies Co., Ltd.', 'Huawei Technologies Co., Ltd', '2011']);
assert.deepEqual(brandValues.find(value => value.id === 'Unknown').wires, [{Text: 'Unknown'}]);
for (const [dataset, field] of Object.entries(manufacturerSources)) {
  const key = 'datasets/' + dataset;
  const model = facts.get(key);
  const brand = model.dimensions.manufacturer_brand;
  assert.equal(brand.field, key + '#fields/' + field);
  assert.ok(brand.groupable && brand.projectable && brand.nullable && brand.filters.includes('Eq'), key);
  assert.equal(brand.fallback, 'Unmapped');
  assert.deepEqual(brand.canonical_values, brandValues);
}
assert.equal(facts.get('datasets/source_EntTerminalElement').dimensions.manufacturer_brand, undefined);
