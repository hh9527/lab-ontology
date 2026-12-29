#!/usr/bin/env node

import { resolve } from 'node:path';
import {
  checkDomainDefaultsConsistency,
  loadDomainConsistencyFiles,
} from './lib/domain-defaults-consistency.mjs';

function parseArgs(argv) {
  const opts = { root: process.cwd(), json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --root');
      opts.root = argv[++i];
    } else if (arg === '--json') {
      opts.json = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  const files = loadDomainConsistencyFiles(resolve(opts.root));
  const result = checkDomainDefaultsConsistency(files);

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Domain-Defaults Consistency Check: ${result.ok ? 'OK' : 'FAILED'}`);
    console.log(
      `Device files checked: ${result.summary.deviceFilesChecked}/7 | Slot kind descriptions checked: ${result.summary.slotDescriptionsChecked}/1 | Default rows checked: ${result.summary.defaultRowsChecked} | Errors: ${result.errors.length}`,
    );
    for (const err of result.errors) {
      console.log(`  - [${err.code}] (${err.file}) ${err.message}`);
    }
  }

  if (!result.ok) {
    process.exit(1);
  }
}

main();
