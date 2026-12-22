#!/usr/bin/env node
// Exports or verifies model_ic/data/generation-contract.json directly from the assembled Telora model.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const defaultCatalogPath = join(root, 'model_ic/data/source_catalog.json');
const defaultContractPath = join(root, 'model_ic/data/generation-contract.json');

// Extension tables inherit parent logical fields during subset assembly; only
// the known parent-only columns are absent from the physical extension table.
const ALLOWED_ABSENT_EXT_COLUMNS = new Set([
  'FCSwitchDevice.deviceType',
  'FCSwitchDevice.subClassName',
]);

function parseArgs(argv) {
  let mode = 'write';
  let catalogPath = defaultCatalogPath;
  let contractPath = defaultContractPath;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--write') mode = 'write';
    else if (arg === '--check') mode = 'check';
    else if (arg === '--catalog') catalogPath = resolve(argv[++i]);
    else if (arg === '--output' || arg === '--contract') contractPath = resolve(argv[++i]);
    else if (arg === '-h' || arg === '--help') {
      console.log('Usage: node scripts/export-generation-contract.mjs [--write|--check] [--catalog FILE] [--contract FILE]');
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { mode, catalogPath, contractPath };
}

function findTeloraBin() {
  if (process.env.TELORA_BIN) return process.env.TELORA_BIN;
  const sibling = resolve(root, '../telora/target/release/telora');
  if (existsSync(sibling)) return sibling;
  return 'telora';
}

function sortObjectDeep(value) {
  if (Array.isArray(value)) return value.map(sortObjectDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortObjectDeep(value[key])]),
    );
  }
  return value;
}

function main() {
  const { mode, catalogPath, contractPath } = parseArgs(process.argv.slice(2));
  const telora = findTeloraBin();
  const evalResult = spawnSync(
    telora,
    [
      '-C',
      join(root, 'model_ic'),
      'eval',
      '@src/generation_contract:report',
      '--initialization-fuel',
      '400000',
      '--request-fuel',
      '100000',
      '--with-memory-limit',
      '2048',
    ],
    { encoding: 'utf8', timeout: 180000, maxBuffer: 64 * 1024 * 1024 },
  );
  if (evalResult.error) throw evalResult.error;
  if (evalResult.status !== 0) {
    throw new Error(`telora eval failed (${evalResult.status}): ${evalResult.stderr || evalResult.stdout}`);
  }

  const catalogBytes = readFileSync(catalogPath);
  const catalogSha256 = createHash('sha256').update(catalogBytes).digest('hex');
  const catalog = JSON.parse(catalogBytes.toString('utf8'));
  const catalogColsByTable = new Map(
    catalog.datasets.map((ds) => [ds.table, new Set(ds.fields.map((f) => f.name))]),
  );

  const model = JSON.parse(evalResult.stdout);
  if (!Array.isArray(model.datasets) || !Array.isArray(model.relations) || !Array.isArray(model.dimensions)) {
    throw new Error('Unexpected export shape from @src/generation_contract:report');
  }

  // Filter strictly-allowed parent discriminator columns from extension tables.
  const removed = new Set();
  for (const ds of model.datasets) {
    const physicalCols = catalogColsByTable.get(ds.table);
    if (!physicalCols) {
      throw new Error(`Dataset ${ds.id} references unknown catalog table ${ds.table}`);
    }
    const keptFields = [];
    const seenByColumn = new Map();
    for (const field of ds.fields) {
      if (!physicalCols.has(field.column)) {
        const ref = `${ds.table}.${field.column}`;
        if (!ALLOWED_ABSENT_EXT_COLUMNS.has(ref)) {
          throw new Error(`Dataset ${ds.id} field ${field.name} (${ref}) is missing from source catalog`);
        }
        removed.add(`${ds.id}:${field.column}`);
        continue;
      }
      const existing = seenByColumn.get(field.column);
      if (existing) {
        const sig = (f) => JSON.stringify({ scalar: f.scalar, nullable: f.nullable, is_key: f.is_key, time: f.time, unit: f.unit });
        if (sig(existing) !== sig(field)) {
          throw new Error(
            `Dataset ${ds.id} has conflicting alias fields for column ${field.column}: ${existing.name}=${sig(existing)} vs ${field.name}=${sig(field)}`,
          );
        }
        continue;
      }
      seenByColumn.set(field.column, field);
      keptFields.push(field);
    }
    ds.fields = keptFields;
  }

  const filteredDims = [];
  for (const dim of model.dimensions) {
    if (removed.has(`${dim.dataset}:${dim.column}`)) continue;
    filteredDims.push(dim);
  }
  model.dimensions = filteredDims;

  // Verify every exported dimension references a declared field column on its dataset.
  const datasetById = new Map(model.datasets.map((ds) => [ds.id, ds]));
  for (const dim of model.dimensions) {
    const ds = datasetById.get(dim.dataset);
    if (!ds) {
      throw new Error(`Dimension ${dim.id} references unknown dataset ${dim.dataset}`);
    }
    if (!ds.fields.some((f) => f.column === dim.column)) {
      throw new Error(`Dimension ${dim.dataset}.${dim.id} references absent column ${dim.column}`);
    }
  }

  const contract = sortObjectDeep({
    format: 'icloud-generation-contract/v1',
    catalogSha256,
    model,
  });
  const rendered = JSON.stringify(contract, null, 2) + '\n';

  if (mode === 'check') {
    if (!existsSync(contractPath)) {
      throw new Error(`Missing contract file: ${contractPath}`);
    }
    const current = readFileSync(contractPath, 'utf8');
    if (current !== rendered) {
      const currentParsed = JSON.parse(current);
      const diffSummary = [];
      if (currentParsed.catalogSha256 !== contract.catalogSha256) {
        diffSummary.push(`catalogSha256 mismatch: file=${currentParsed.catalogSha256} expected=${contract.catalogSha256}`);
      }
      const curDs = new Map((currentParsed.model?.datasets ?? []).map((d) => [d.id, d]));
      const expDs = new Map(contract.model.datasets.map((d) => [d.id, d]));
      for (const [id, eds] of expDs) {
        const cds = curDs.get(id);
        if (!cds) {
          diffSummary.push(`missing dataset in file: ${id}`);
          continue;
        }
        const cNames = new Set(cds.fields.map((f) => f.name));
        const eNames = new Set(eds.fields.map((f) => f.name));
        const added = [...eNames].filter((n) => !cNames.has(n));
        const stale = [...cNames].filter((n) => !eNames.has(n));
        if (added.length || stale.length) {
          diffSummary.push(`${id} fields drift: +[${added.join(', ')}] -[${stale.join(', ')}]`);
        }
      }
      const detail = diffSummary.length
        ? '\n  ' + diffSummary.slice(0, 20).join('\n  ')
        : ' (content differs; run export-generation-contract.mjs --write)';
      throw new Error(`generation-contract.json is out of sync with the model:${detail}`);
    }
    console.log(
      `Contract OK: ${contract.model.datasets.length} datasets, ${contract.model.relations.length} relations, ${contract.model.dimensions.length} dimensions`,
    );
    return;
  }

  writeFileSync(contractPath, rendered, 'utf8');
  console.log(
    `Wrote ${contractPath}: ${contract.model.datasets.length} datasets, ${contract.model.relations.length} relations, ${contract.model.dimensions.length} dimensions`,
  );
}

main();
