import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validatePack } from './contract.mjs';
import { checkInvariants } from './invariants.mjs';
import { capabilityCatalog, fixture } from './registry.mjs';
import { checkSemantics } from './semantics.mjs';
import { open } from './sqlite.mjs';

const ontology = fileURLToPath(new URL('../../ontology', import.meta.url));
const probes = JSON.parse(execFileSync(process.argv[2] ?? 'telora', [
    '-C', ontology, 'eval', '@test/capability_probes:probes', '--with-memory-limit', '2048'
], { encoding: 'utf8' }));

checkSemantics(probes, fixture, { requireAllModels: true });
for (const probe of probes) {
    const invariantCheck = checkInvariants(probe);
    assert.ok(invariantCheck.ok, `Invariant failed for ${probe.name}: ${JSON.stringify(invariantCheck.violations)}`);
}

const db = open(fixture);
try {
    const cases = probes.map(({ name, sqlite, uql }) => ({
        name,
        profile: capabilityCatalog.profiles[name],
        comparison: capabilityCatalog.comparisons[name],
        uql,
        expected: db.query(sqlite.sql, sqlite.bindings, true)
    }));
    const pack = { version: 3, fixture, cases, rules: capabilityCatalog.rules };
    validatePack(pack);
    writeFileSync(process.argv[3] ?? 'capabilities.json', JSON.stringify(pack, null, 2) + '\n');
} finally {
    db.close();
}
