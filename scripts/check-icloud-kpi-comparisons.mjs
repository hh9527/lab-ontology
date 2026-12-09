import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [artifact, adapter] = process.argv.slice(2);
assert(artifact && adapter, 'Usage: node scripts/check-icloud-kpi-comparisons.mjs <model.wasm> <telora-model.ts>');
const adapterUrl = pathToFileURL(resolve(adapter));
const require = createRequire(adapterUrl);
const core = Object.keys(require('../package.json').dependencies).find(name => name.endsWith('/dari-core'));
const { analyze, check } = await import(pathToFileURL(require.resolve(core)));
const { openModel } = await import(adapterUrl);
const host = await openModel(artifact);
try {
  const samplingTimes = [
    ['interface_kpi', 'interface_kpi_ts_raw'],
    ['onu_kpi', 'onu_kpi_ts'],
    ['pon_port_kpi', 'pon_port_kpi_ts'],
    ['ap_radio_ssid_kpi', 'ap_ssid_sample_time'],
    ['device_kpi', 'device_kpi_ts_raw'],
    ['server_kpi', 'server_kpi_ts_raw'],
    ...['NetworkAPKPI', 'NetworkApRadioKPI',
      'NetworkDeviceBoardKPI', 'NetworkDeviceOnlineKPI',
      'PonDeviceEthernetPortKPI', 'PonDeviceKPI', 'StorageDeviceKPI', 'StorageHardDriveKPI']
      .map(table => [`source_${table}`, 'ts']),
  ];
  for (const [dataset, time] of samplingTimes) {
    const contract = host.contract.datasets.find(entry => entry.id === dataset);
    const member = contract?.members.find(entry => entry.symbol === time);
    assert(member, `Published clock ${dataset}.${time}`);
    assert.deepEqual(
      member.filters,
      ['Eq', 'Ne', 'Gt', 'Ge', 'Lt', 'Le'],
      `Published filters ${dataset}.${time}`,
    );
    for (const operator of ['==', '!=', '>', '>=', '<', '<=']) {
      const comparison = `k.${member.symbol} ${operator} DateTimeUtc("2026-11-01T00:00:00.000Z")`;
      const predicate = member.nullable ? `unwrap_or!(${comparison}, False)` : comparison;
      const source = `data rows=query_remote! {
        let k=from(${contract.symbol});
        let filtered=k |> filter(${predicate});
        let times=filtered |> project({ts:k.${member.symbol}});
        times |> order_by(asc(times.ts)) |> take_opt()
      };
      answer tree! {Answer []};`;
      const { diagnostics } = analyze(source, host.model);
      assert.deepEqual(diagnostics, [], `${dataset}.${time} ${operator}`);
      check(source, host.model);
    }
  }

  console.log(`Passed: six remote comparisons on each of ${samplingTimes.length} KPI clocks`);
} finally {
  await host.close();
}
