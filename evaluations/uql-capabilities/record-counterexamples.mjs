import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validatePack } from './contract.mjs';
import { counterexampleCatalog, fixture } from './registry.mjs';
import { evaluateCounterexample } from './semantics.mjs';
import { open } from './sqlite.mjs';

const ontology = fileURLToPath(new URL('../../ontology', import.meta.url));
const telora = process.argv[2] ?? 'telora';
const probes = JSON.parse(execFileSync(telora, [
    '-C', ontology, 'eval', '@test/capability_probes:counterexamples', '--with-memory-limit', '2048'
], { encoding: 'utf8' }));

const db = open(fixture);
try {
    const cases = probes.map(({ name, sqlite, uql }) => ({
        name,
        profile: counterexampleCatalog.profiles[name],
        comparison: counterexampleCatalog.comparisons[name],
        uql,
        expected: evaluateCounterexample(name, fixture.rows),
        sqliteObserved: db.query(sqlite.sql, sqlite.bindings, true)
    }));
    const pack = {
        version: 3,
        fixture,
        defects: counterexampleCatalog.defects,
        cases,
        rules: counterexampleCatalog.rules
    };
    validatePack(pack);
    writeFileSync(process.argv[3] ?? 'counterexamples.json', JSON.stringify(pack, null, 2) + '\n');
} finally {
    db.close();
}
