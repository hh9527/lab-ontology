import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rejectionParityChecks } from './registry.mjs';

const ontology = fileURLToPath(new URL('../../ontology', import.meta.url));
const telora = process.argv[2] ?? 'telora';
const evalExport = target => JSON.parse(execFileSync(telora, [
    '-C', ontology, 'eval', target, '--with-memory-limit', '2048'
], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));

const results = [];
for (const check of rejectionParityChecks) {
    const uqlResult = evalExport(check.uqlTarget);
    check.assertUql(uqlResult);

    let sqliteError = '';
    try {
        evalExport(check.sqliteTarget);
        throw new Error(`Expected ${check.sqliteTarget} to fail`);
    } catch (error) {
        const raw = (String(error.stderr ?? '') || String(error.stdout ?? '')).trim();
        try {
            sqliteError = JSON.parse(raw).message ?? raw;
        } catch {
            sqliteError = raw;
        }
    }
    assert.match(sqliteError, check.expectedSqliteError);

    results.push({
        checked: check.id,
        location: check.location,
        sqliteRejected: true,
        sqliteError,
        uqlAcceptedUnexpectedly: true,
        uqlSql: uqlResult.sql
    });
}

console.log(JSON.stringify(results));
