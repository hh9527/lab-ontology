// Consistency checks between IC domain-defaults.md (SSOT) and model_ic typed descriptions.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEVICE_UNIFIED_STATUS_FILES = Object.freeze([
  'model_ic/src/typed/inventory.telora',
  'model_ic/src/typed/server.telora',
  'model_ic/src/typed/storage.telora',
  'model_ic/src/typed/pon_device.telora',
  'model_ic/src/typed/pon_olt.telora',
  'model_ic/src/typed/pon_onu.telora',
  'model_ic/src/typed/collaboration.telora',
]);

export const REQUIRED_MODEL_FILES = Object.freeze([
  'model_ic/domain-defaults.md',
  ...DEVICE_UNIFIED_STATUS_FILES,
  'model_ic/src/typed/network_slot.telora',
  'model_ic/src/typed/physical_link.telora',
  'model_ic/src/typed/interface_kpi.telora',
]);

export function loadDomainConsistencyFiles(rootDir) {
  const files = {};
  for (const relPath of REQUIRED_MODEL_FILES) {
    files[relPath] = readFileSync(join(rootDir, relPath), 'utf8');
  }
  return files;
}

export function parseDefaultTable(markdown) {
  const rows = new Map();
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('|') || !line.endsWith('|')) continue;
    const cells = line
      .slice(1, -1)
      .split('|')
      .map((cell) => cell.trim());
    if (cells.length !== 2) continue;
    if (cells[0] === '用户说法' || /^-+$/.test(cells[0])) continue;
    rows.set(cells[0], cells[1]);
  }
  return rows;
}

function dimensionDescriptions(source, name) {
  const annotation = /@spec::DatasetMeta::dimension_description\(\s*"(\w+)"\s*,\s*"(?:\\.|[^"\\])*"\s*,\s*"((?:\\.|[^"\\])*)"\s*,?\s*\)/g;
  return [...source.matchAll(annotation)]
    .filter((match) => match[1] === name)
    .map((match) => JSON.parse(`"${match[2]}"`));
}

function extractDatasetDescriptions(source) {
  const pattern = /@spec::DatasetMeta::dataset_description\(\s*"((?:\\.|[^"\\])*)"\s*,\s*"((?:\\.|[^"\\])*)"\s*\)/g;
  return [...source.matchAll(pattern)].map((m) => ({
    label: JSON.parse(`"${m[1]}"`),
    description: JSON.parse(`"${m[2]}"`),
  }));
}

function splitClauses(text) {
  return text
    .split(/[。；;]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

const boardKinds = ['Board', 'DaughterCard'];
const otherSlotKinds = ['Fan', 'Power', 'Unknown'];

// Compare code references independently of the surrounding prose.
function hasSlotReferences(value, expected) {
  const refs = [...value.matchAll(/`([^`]+)`/g)].map((m) => m[1].replace(/\s+/g, ''));
  const required = ['ic::NETWORK_SLOT', ...expected];
  return refs.length === required.length && required.every((ref) => refs.includes(ref));
}

// Verify a clause starting at `默认包含` includes all required tokens before `排除`/`不含`,
// and excludes all forbidden tokens after `排除`.
function hasIncludeExcludePolarity(text, includedTokens, excludedTokens) {
  for (const clause of splitClauses(text)) {
    const start = clause.indexOf('默认包含');
    if (start === -1) continue;
    const body = clause.slice(start);
    const splitMatch = /(?:排除|不含)/.exec(body);
    const includePart = splitMatch ? body.slice(0, splitMatch.index) : body;
    const excludePart = splitMatch ? body.slice(splitMatch.index) : '';
    const allIncluded = includedTokens.every(
      (token) => includePart.includes(token) && !excludePart.includes(token),
    );
    const allExcluded = excludedTokens.every(
      (token) => excludePart.includes(token) && !includePart.includes(token),
    );
    if (allIncluded && allExcluded) {
      return true;
    }
  }
  return false;
}

// Verify default clause binds physical-port relation and explicit logic-interface clause binds full-port relation.
function hasInterfaceKpiRelationRoles(text) {
  const clauses = splitClauses(text);
  const physicalRel = 'ic::relations::INTERFACE_KPI_OF_PHYSICAL_PORT';
  const fullRel = 'ic::relations::INTERFACE_KPI_OF_PORT';
  const defaultOk = clauses.some(
    (c) => c.includes('默认') && c.includes(physicalRel) && !c.includes(fullRel),
  );
  const explicitOk = clauses.some(
    (c) => c.includes('逻辑接口') && c.includes('明确') && c.includes(fullRel) && !c.includes(physicalRel),
  );
  return defaultOk && explicitOk;
}

export function checkDomainDefaultsConsistency(files) {
  const errors = [];
  const addError = (code, file, message) => {
    errors.push({ code, file, message });
  };

  for (const relPath of REQUIRED_MODEL_FILES) {
    if (typeof files?.[relPath] !== 'string') {
      addError('MISSING_INPUT_FILE', relPath, `Missing required file content: ${relPath}`);
    }
  }
  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      summary: {
        deviceFilesChecked: 0,
        slotDescriptionsChecked: 0,
        defaultRowsChecked: 0,
      },
    };
  }

  // 1. Validate domain-defaults.md SSOT declaration and required default rules.
  const defaultsFile = 'model_ic/domain-defaults.md';
  const defaultsMd = files[defaultsFile];
  if (!defaultsMd.includes('唯一权威来源')) {
    addError(
      'MISSING_SSOT_DECLARATION',
      defaultsFile,
      'domain-defaults.md must explicitly declare itself as the single source of truth (唯一权威来源)',
    );
  }

  const defaultRows = parseDefaultTable(defaultsMd);
  const requiredRowChecks = [
    {
      key: '设备在线、当前通信状态',
      check: (value) =>
        hasIncludeExcludePolarity(
          value,
          ['ic::DeviceStatus::Normal', 'ic::DeviceStatus::Alarm'],
          [],
        ),
      reason: 'must include both Normal and Alarm in the default-online inclusion clause',
    },
    {
      key: '设备状态异常',
      check: (value) =>
        value.includes('unified_status != ic::DeviceStatus::Normal') &&
        ['Alarm', 'Offline', 'Unregistered'].every((t) => value.includes(t)),
      reason: 'must define abnormal device status as != Normal covering Alarm, Offline, and Unregistered',
    },
    {
      key: '网络设备单板',
      check: (value) => hasSlotReferences(value, ['kind==ic::NetworkSlotKind::Board']),
      reason: 'must select only kind == ic::NetworkSlotKind::Board on ic::NETWORK_SLOT',
    },
    {
      key: '网络设备单板（明确含子卡）',
      check: (value) => hasSlotReferences(value, ['kind', ...boardKinds.map((k) => `ic::NetworkSlotKind::${k}`)]),
      reason: 'must select Board and DaughterCard on ic::NETWORK_SLOT.kind',
    },
    {
      key: '网络设备插槽分类',
      check: (value) => hasSlotReferences(value, ['kind', ...otherSlotKinds.map((k) => `ic::NetworkSlotKind::${k}`)]),
      reason: 'must identify Fan, Power and Unknown on ic::NETWORK_SLOT.kind',
    },
    {
      key: '网络接口、接口台账',
      check: (value) => value.includes('ic::NETWORK_PORT'),
      reason: 'must default interface inventory to ic::NETWORK_PORT',
    },
    {
      key: '接口流量、速率、带宽利用率等性能 KPI',
      check: (value) =>
        value.includes('ic::NETWORK_PHYSICAL_PORT') && hasInterfaceKpiRelationRoles(value),
      reason:
        'must bind INTERFACE_KPI_OF_PHYSICAL_PORT as default and INTERFACE_KPI_OF_PORT for explicit logical interfaces',
    },
    {
      key: '物理链路异常',
      check: (value) =>
        hasIncludeExcludePolarity(
          value,
          ['ic::PhysicalLinkStatus::Fault', 'ic::PhysicalLinkStatus::Offline'],
          ['Unknown'],
        ),
      reason: 'must include Fault + Offline and exclude Unknown in the abnormal-link clause',
    },
  ];

  for (const rule of requiredRowChecks) {
    const value = defaultRows.get(rule.key);
    if (!value) {
      addError(
        'MISSING_DEFAULT_RULE',
        defaultsFile,
        `domain-defaults.md is missing required rule row "${rule.key}"`,
      );
      continue;
    }
    if (!rule.check(value)) {
      addError(
        'DEFAULT_RULE_SEMANTIC_DRIFT',
        defaultsFile,
        `domain-defaults.md row "${rule.key}" ${rule.reason}`,
      );
    }
  }

  // 2. Validate 7 device files share one identical factual unified_status description pointing to SSOT.
  const unifiedStatusDescriptions = new Map();
  for (const relPath of DEVICE_UNIFIED_STATUS_FILES) {
    const matches = dimensionDescriptions(files[relPath], 'unified_status');
    if (matches.length !== 1) {
      addError(
        'UNIFIED_STATUS_DESCRIPTION_MISSING',
        relPath,
        `Expected exactly 1 unified_status dimension_description in ${relPath}, found ${matches.length}`,
      );
      continue;
    }
    const desc = matches[0];
    unifiedStatusDescriptions.set(relPath, desc);

    if (!desc.includes('IC 默认业务口径')) {
      addError(
        'UNIFIED_STATUS_MISSING_SSOT_POINTER',
        relPath,
        `${relPath} unified_status description must reference "IC 默认业务口径" instead of duplicating business defaults`,
      );
    }
    if (/设备在线默认|设备状态异常默认|在线默认包含|状态异常默认排除/.test(desc)) {
      addError(
        'UNIFIED_STATUS_RULE_DUPLICATED',
        relPath,
        `${relPath} unified_status description duplicates online/abnormal business rules that belong in domain-defaults.md`,
      );
    }
  }

  const distinctDescriptions = new Set(unifiedStatusDescriptions.values());
  if (distinctDescriptions.size > 1) {
    const detail = [...unifiedStatusDescriptions.entries()]
      .map(([file, text]) => `${file}: ${text}`)
      .join(' | ');
    addError(
      'UNIFIED_STATUS_DESCRIPTION_DRIFT',
      'model_ic/src/typed/*',
      `unified_status descriptions diverged across the 7 device files: ${detail}`,
    );
  }

  // 3. Check the public dimension and the enum members referenced by the defaults.
  const slotFile = 'model_ic/src/typed/network_slot.telora';
  const slotSource = files[slotFile].replace(/"(?:\\.|[^"\\])*"|#[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (token) => token.startsWith('"') ? token.replace(/[{}]/g, '_') : ' ');
  const slotStruct = slotSource.match(/\bpub\s+type\s+IEnterpriseSlot\s*=\s*struct\s*\{([^}]*)\}/)?.[1] ?? '';
  const descriptions = dimensionDescriptions(slotStruct, 'kind');
  if (descriptions.length !== 1 || !descriptions[0].trim()) {
    addError('SLOT_KIND_DESCRIPTION_INVALID', slotFile, 'Expected one nonempty kind dimension_description on IEnterpriseSlot');
  }
  const enumBody = slotSource.match(/\bpub\s+type\s+NetworkSlotKind\s*=\s*enum\s*\{([^}]*)\}/)?.[1];
  if (!enumBody) {
    addError('SLOT_KIND_ENUM_MISSING', slotFile, 'Expected public enum NetworkSlotKind');
  } else {
    const members = new Set([...enumBody.replace(/"(?:\\.|[^"\\])*"/g, '""')
      .matchAll(/\b(\w+)\s*(?=,|$)/g)].map((m) => m[1]));
    for (const member of [...boardKinds, ...otherSlotKinds]) {
      if (!members.has(member)) {
        addError('SLOT_KIND_MEMBER_MISSING', slotFile, `Missing NetworkSlotKind::${member}`);
      }
    }
  }

  // 4. Validate physical_link.telora aligns with domain-defaults.md (Fault + Offline, excluding Unknown).
  const linkFile = 'model_ic/src/typed/physical_link.telora';
  const linkSource = files[linkFile];
  const linkTexts = [
    ...extractDatasetDescriptions(linkSource)
      .filter((d) => d.label === '物理链路')
      .map((d) => ({ where: 'dataset_description(物理链路)', text: d.description })),
    ...dimensionDescriptions(linkSource, 'status').map((text) => ({
      where: 'dimension_description(status)',
      text,
    })),
  ];
  if (linkTexts.length !== 2) {
    addError(
      'PHYSICAL_LINK_DESCRIPTIONS_MISSING',
      linkFile,
      `Expected 2 physical link status descriptions in ${linkFile}, found ${linkTexts.length}`,
    );
  }
  for (const item of linkTexts) {
    if (!hasIncludeExcludePolarity(item.text, ['Fault', 'Offline'], ['Unknown'])) {
      addError(
        'PHYSICAL_LINK_ABNORMAL_DRIFT',
        linkFile,
        `${linkFile} ${item.where} must include Fault + Offline and exclude Unknown in the abnormal-link clause`,
      );
    }
  }

  // 5. Validate interface_kpi.telora aligns with domain-defaults.md physical port default.
  const kpiFile = 'model_ic/src/typed/interface_kpi.telora';
  const kpiDescriptions = extractDatasetDescriptions(files[kpiFile]);
  if (kpiDescriptions.length !== 1) {
    addError(
      'INTERFACE_KPI_DESCRIPTION_MISSING',
      kpiFile,
      `Expected 1 dataset_description in ${kpiFile}, found ${kpiDescriptions.length}`,
    );
  } else if (!hasInterfaceKpiRelationRoles(kpiDescriptions[0].description)) {
    addError(
      'INTERFACE_KPI_DEFAULT_PORT_DRIFT',
      kpiFile,
      `${kpiFile} dataset_description must bind INTERFACE_KPI_OF_PHYSICAL_PORT as default and INTERFACE_KPI_OF_PORT for explicit logical interfaces`,
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    summary: {
      deviceFilesChecked: unifiedStatusDescriptions.size,
      slotDescriptionsChecked: descriptions.length,
      defaultRowsChecked: requiredRowChecks.length,
    },
  };
}
