import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const model = new WebAssembly.Module(readFileSync(process.argv[2]));
const [section] = WebAssembly.Module.customSections(model, 'telora.build.information');
const publication = JSON.parse(new TextDecoder().decode(section)).entries['ontology.knowledge'];
const {graph} = new Function('data', publication.program)(publication.data);
const facts = new Map(graph.facts.map(fact => [fact.key, fact.value]));

const pon = facts.get('datasets/pon_device');
const splitter = pon.dimensions.pon_class.canonical_values.find(value => value.id === 'Spl');
assert.deepEqual(splitter, {
  id: 'Spl',
  label: '无源光分路器（Optical Splitter）',
  wires: [{Text: 'ne.category.pon.spl'}],
});

const onu = facts.get('datasets/pon_onu_role');
const onuClass = facts.get(onu.fields.classification.type);
assert.deepEqual(onuClass.variants.map(variant => variant.name), ['Onu']);
assert.deepEqual(onu.dimensions.pon_onu_class.canonical_values, [
  {id: 'Onu', label: 'Onu', wires: [{Text: 'ne.category.pon.onu'}]},
]);
