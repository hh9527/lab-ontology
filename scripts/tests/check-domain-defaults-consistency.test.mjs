import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkDomainDefaultsConsistency,
  loadDomainConsistencyFiles,
} from '../lib/domain-defaults-consistency.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function cloneRepoFiles() {
  return { ...loadDomainConsistencyFiles(REPO_ROOT) };
}

test('real model_ic files pass domain-defaults SSOT and consistency checks', () => {
  const result = checkDomainDefaultsConsistency(cloneRepoFiles());
  assert.equal(result.ok, true, JSON.stringify(result.errors, null, 2));
  assert.equal(result.summary.deviceFilesChecked, 7);
  assert.equal(result.summary.slotDescriptionsChecked, 1);
});

test('detects unified_status description drift across device files', () => {
  const files = cloneRepoFiles();
  files['model_ic/src/typed/server.telora'] = files['model_ic/src/typed/server.telora'].replace(
    '在线与状态异常的默认口径以 IC 默认业务口径为准。',
    '设备通信状态说明以 IC 默认业务口径为准。',
  );
  const result = checkDomainDefaultsConsistency(files);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === 'UNIFIED_STATUS_DESCRIPTION_DRIFT'));
});

test('rejects duplicating online/abnormal business rules inside device .telora files', () => {
  const files = cloneRepoFiles();
  for (const key of Object.keys(files)) {
    if (files[key].includes('在线与状态异常的默认口径以 IC 默认业务口径为准。')) {
      files[key] = files[key].replace(
        '在线与状态异常的默认口径以 IC 默认业务口径为准。',
        '设备在线默认包含 Normal 和 Alarm，详见 IC 默认业务口径。',
      );
    }
  }
  const result = checkDomainDefaultsConsistency(files);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === 'UNIFIED_STATUS_RULE_DUPLICATED'));
});

const slotFile = 'model_ic/src/typed/network_slot.telora';
const slotExample = `
pub type NetworkSlotKind = enum {
    @spec::EnumDomainMeta::label("单板")
    Board, DaughterCard, Fan, Power, Unknown,
};
pub type IEnterpriseSlot = struct {
    @spec::DatasetMeta::dimension_description("kind", "分类", "部件类型 (slot)")
    kind: NetworkSlotKind,
};`;

test('accepts independent wording for the public slot kind description', () => {
  const files = cloneRepoFiles();
  files[slotFile] = slotExample;
  assert.deepEqual(checkDomainDefaultsConsistency(files).errors, []);
});

test('rejects missing or duplicate kind metadata and invalid public enum references', () => {
  const files = cloneRepoFiles();
  for (const [from, to, code] of [
    ['"kind"', '"card_kind"', 'SLOT_KIND_DESCRIPTION_INVALID'],
    ['"部件类型 (slot)"', '" "', 'SLOT_KIND_DESCRIPTION_INVALID'],
    ['kind: NetworkSlotKind', '@spec::DatasetMeta::dimension_description("kind", "类别", "重复")\n    kind: NetworkSlotKind', 'SLOT_KIND_DESCRIPTION_INVALID'],
    ['pub type NetworkSlotKind', 'type NetworkSlotKind', 'SLOT_KIND_ENUM_MISSING'],
  ]) {
    files[slotFile] = slotExample.replace(from, to);
    assert.deepEqual(checkDomainDefaultsConsistency(files).errors.map((e) => e.code), [code], from);
  }
  for (const name of ['Board', 'DaughterCard', 'Fan', 'Power', 'Unknown']) {
    files[slotFile] = slotExample.replace(`${name},`, `# ${name},
`)
      + `\npub type Unrelated = enum { ${name}, };`;
    const result = checkDomainDefaultsConsistency(files);
    assert.deepEqual(result.errors.map((e) => e.code), ['SLOT_KIND_MEMBER_MISSING'], name);
    assert.ok(result.errors[0].message.includes(`NetworkSlotKind::${name}`));
  }
});

test('rejects wrong slot dataset, default filter, inclusive board set and other kind references', () => {
  const files = cloneRepoFiles();
  files[slotFile] = slotExample;
  const defaults = files['model_ic/domain-defaults.md'];
  for (const [from, to] of [
    ['ic::NETWORK_SLOT', 'ic::NETWORK_FAN'],
    ['kind ==', 'kind !='],
    ['kind == ic::NetworkSlotKind::Board', 'card_kind == ic::SlotCardKind::MainBoard'],
    ['kind == ic::NetworkSlotKind::Board', 'kind == ic::NetworkSlotKind::DaughterCard'],
    ['ic::NetworkSlotKind::DaughterCard', 'ic::NetworkSlotKind::Board'],
    ['ic::NetworkSlotKind::DaughterCard', 'ic::NetworkSlotKind::Fan'],
    ['ic::NetworkSlotKind::Power', 'ic::NetworkSlotKind::Pwr'],
    ['ic::NetworkSlotKind::Unknown', 'ic::DeviceStatus::Unknown'],
  ]) {
    files['model_ic/domain-defaults.md'] = defaults.replace(from, to);
    const result = checkDomainDefaultsConsistency(files);
    assert.deepEqual(result.errors.map((e) => e.code), ['DEFAULT_RULE_SEMANTIC_DRIFT'], to);
  }
});

test('rejects changing device online default to exclude Alarm', () => {
  const files = cloneRepoFiles();
  files['model_ic/domain-defaults.md'] = files['model_ic/domain-defaults.md'].replace(
    '设备在线默认包含 `ic::DeviceStatus::Normal`（正常）和 `ic::DeviceStatus::Alarm`（告警）',
    '设备在线默认包含 `ic::DeviceStatus::Normal`（正常），排除 `ic::DeviceStatus::Alarm`（告警）',
  );
  const result = checkDomainDefaultsConsistency(files);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === 'DEFAULT_RULE_SEMANTIC_DRIFT'));
});

test('rejects swapping default and explicit interface KPI relations', () => {
  const kpiMutated = cloneRepoFiles();
  kpiMutated['model_ic/src/typed/interface_kpi.telora'] = kpiMutated[
    'model_ic/src/typed/interface_kpi.telora'
  ]
    .replace('ic::relations::INTERFACE_KPI_OF_PHYSICAL_PORT', '__TMP_REL__')
    .replace('ic::relations::INTERFACE_KPI_OF_PORT', 'ic::relations::INTERFACE_KPI_OF_PHYSICAL_PORT')
    .replace('__TMP_REL__', 'ic::relations::INTERFACE_KPI_OF_PORT');
  const kpiResult = checkDomainDefaultsConsistency(kpiMutated);
  assert.equal(kpiResult.ok, false);
  assert.ok(kpiResult.errors.some((e) => e.code === 'INTERFACE_KPI_DEFAULT_PORT_DRIFT'));

  const defaultsMutated = cloneRepoFiles();
  defaultsMutated['model_ic/domain-defaults.md'] = defaultsMutated['model_ic/domain-defaults.md']
    .replace('ic::relations::INTERFACE_KPI_OF_PHYSICAL_PORT', '__TMP_REL__')
    .replace('ic::relations::INTERFACE_KPI_OF_PORT', 'ic::relations::INTERFACE_KPI_OF_PHYSICAL_PORT')
    .replace('__TMP_REL__', 'ic::relations::INTERFACE_KPI_OF_PORT');
  const defaultsResult = checkDomainDefaultsConsistency(defaultsMutated);
  assert.equal(defaultsResult.ok, false);
  assert.ok(defaultsResult.errors.some((e) => e.code === 'DEFAULT_RULE_SEMANTIC_DRIFT'));
});

test('rejects changing abnormal physical link to exclude Offline or include Unknown', () => {
  const linkOfflineExcluded = cloneRepoFiles();
  linkOfflineExcluded['model_ic/src/typed/physical_link.telora'] = linkOfflineExcluded[
    'model_ic/src/typed/physical_link.telora'
  ].replaceAll(
    '默认包含 Fault（故障）和 Offline（离线），排除 Normal（正常）、Unknown（未知）和 Unmanage（未管理）',
    '默认包含 Fault（故障），排除 Normal（正常）、Offline（离线）、Unknown（未知）和 Unmanage（未管理）',
  );
  const offlineResult = checkDomainDefaultsConsistency(linkOfflineExcluded);
  assert.equal(offlineResult.ok, false);
  assert.ok(offlineResult.errors.some((e) => e.code === 'PHYSICAL_LINK_ABNORMAL_DRIFT'));

  const defaultsOfflineExcluded = cloneRepoFiles();
  defaultsOfflineExcluded['model_ic/domain-defaults.md'] = defaultsOfflineExcluded[
    'model_ic/domain-defaults.md'
  ].replace(
    '默认包含 `ic::PhysicalLinkStatus::Fault`（故障）和 `ic::PhysicalLinkStatus::Offline`（离线），排除 `Normal`（正常）、`Unknown`（未知）和 `Unmanage`（未管理）',
    '默认包含 `ic::PhysicalLinkStatus::Fault`（故障），排除 `Normal`（正常）、`ic::PhysicalLinkStatus::Offline`（离线）、`Unknown`（未知）和 `Unmanage`（未管理）',
  );
  const defaultsOfflineResult = checkDomainDefaultsConsistency(defaultsOfflineExcluded);
  assert.equal(defaultsOfflineResult.ok, false);
  assert.ok(defaultsOfflineResult.errors.some((e) => e.code === 'DEFAULT_RULE_SEMANTIC_DRIFT'));

  const linkUnknownIncluded = cloneRepoFiles();
  linkUnknownIncluded['model_ic/src/typed/physical_link.telora'] = linkUnknownIncluded[
    'model_ic/src/typed/physical_link.telora'
  ].replaceAll('排除 Normal（正常）、Unknown（未知）和 Unmanage（未管理）', '包含 Unknown（未知）');
  const unknownResult = checkDomainDefaultsConsistency(linkUnknownIncluded);
  assert.equal(unknownResult.ok, false);
  assert.ok(unknownResult.errors.some((e) => e.code === 'PHYSICAL_LINK_ABNORMAL_DRIFT'));
});

test('rejects missing SSOT declaration', () => {
  const files = cloneRepoFiles();
  files['model_ic/domain-defaults.md'] = files['model_ic/domain-defaults.md'].replace(
    '唯一权威来源',
    '说明文档',
  );
  const result = checkDomainDefaultsConsistency(files);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === 'MISSING_SSOT_DECLARATION'));
});
