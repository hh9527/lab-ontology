import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [dariRoot, artifact] = process.argv.slice(2);
assert.ok(dariRoot && artifact, '用法 node icloud_model/tests/alarm-device-status.mjs <Dari checkout> <ic-model.wasm>');

const { analyze, check } = await import(pathToFileURL(resolve(dariRoot, 'packages/dari-core/src/index.ts')));
const { openModel } = await import(pathToFileURL(resolve(dariRoot, 'packages/dari-model/src/index.ts')));

const host = await openModel(artifact);
try {
  const cases = [
    {
      dataset: 'network_device',
      datasetSymbol: 'ic::NETWORK_DEVICE',
      relation: 'ic::alarm_main_network_device',
    },
    {
      dataset: 'server_device',
      datasetSymbol: 'ic::SERVER_DEVICE',
      relation: 'ic::alarm_main_server_device',
    },
  ];
  for (const { dataset, datasetSymbol, relation } of cases) {
    const contract = host.contract.datasets.find((entry) => entry.id === dataset);
    assert.equal(contract?.symbol, datasetSymbol, `Published dataset ${dataset}`);
    const member = contract?.members.find((entry) => entry.symbol === 'unified_status');
    assert.ok(member, `Published unified_status ${dataset}`);
    assert.deepEqual(member.filters, ['Eq', 'Ne'], `Published filters ${dataset}.unified_status`);

    for (const [label, filterClause] of [
      ['unfiltered', ''],
      ['ne_normal', '\n      |> filter(unwrap_or!(device.unified_status != ic::DeviceStatus::Normal, False))'],
      ['eq_normal', '\n      |> filter(unwrap_or!(device.unified_status == ic::DeviceStatus::Normal, False))'],
    ]) {
      const source = `
data rows = query_remote! {
    let alarm = from(ic::CURRENT_ALARM);
    let device = from(${datasetSymbol});
    let rows = alarm
      |> connect(allow_none(${relation}), alarm, device)${filterClause}
      |> project({csn: alarm.alarm_csn});
    rows |> order_by(asc(rows.csn)) |> truncate(10)
};
answer tree! { Answer [Table(data = rows)] };
`;
      assert.deepEqual(analyze(source, host.model).diagnostics, [], `${dataset} ${label}`);
      assert.ok(check(source, host.model).bindings.has('rows'), `${dataset} ${label}`);
    }
  }
} finally {
  await host.close();
}
