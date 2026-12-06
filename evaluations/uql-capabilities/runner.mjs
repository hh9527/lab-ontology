import { matches, validatePack } from './contract.mjs';
import { checkInvariants } from './invariants.mjs';

export async function replay(pack, adapter, options = {}) {
    validatePack(pack);
    const allowedProfiles = options.profiles ? new Set(options.profiles) : null;
    const verifyInvariants = options.checkInvariants !== false;
    const selectedRuleNames = new Set(
        pack.rules
            .filter(rule => !allowedProfiles || allowedProfiles.has(rule.profile ?? 'portable'))
            .map(rule => rule.name)
    );
    const selectedProbes = new Set();
    for (const rule of pack.rules) {
        if (!selectedRuleNames.has(rule.name)) continue;
        for (const name of [...rule.prerequisites, rule.composition]) {
            selectedProbes.add(name);
        }
    }

    const session = await adapter.open(pack.fixture);
    const results = new Map();
    const invariantViolations = [];
    const invariantViolationsByProbe = new Map();
    try {
        for (const { name, uql, expected, comparison, profile = 'portable' } of pack.cases) {
            if (!selectedProbes.has(name)) {
                results.set(name, { status: 'skipped', profile });
                continue;
            }
            if (verifyInvariants) {
                const check = checkInvariants({ name, uql });
                if (!check.ok) {
                    invariantViolationsByProbe.set(name, check.violations);
                    for (const violation of check.violations) {
                        invariantViolations.push({ probe: name, ...violation });
                    }
                }
            }
            let outcome;
            try {
                const actual = await session.query(uql.sql, uql.bindings);
                outcome = matches(expected, actual, comparison)
                    ? { status: 'passed' } : { status: 'mismatch', expected, actual };
            } catch (error) {
                outcome = { status: 'error', message: String(error) };
            }
            if (invariantViolationsByProbe.has(name)) {
                outcome.invariantViolations = invariantViolationsByProbe.get(name);
            }
            results.set(name, outcome);
        }
    } finally {
        await session.close();
    }
    const rules = pack.rules.map(rule => {
        if (!selectedRuleNames.has(rule.name)) {
            return { name: rule.name, skipped: true, failed: [] };
        }
        const deps = [...rule.prerequisites, rule.composition];
        return {
            name: rule.name,
            skipped: false,
            failed: deps.filter(
                name => results.get(name).status !== 'passed' || invariantViolationsByProbe.has(name)
            )
        };
    });
    const executedRules = rules.filter(rule => !rule.skipped);
    const skippedRules = rules.filter(rule => rule.skipped).map(rule => rule.name);
    const invariants = { ok: invariantViolations.length === 0, violations: invariantViolations };
    return {
        passed: executedRules.length > 0 && executedRules.every(rule => !rule.failed.length) && invariants.ok,
        rules,
        skippedRules,
        invariants,
        results: Object.fromEntries(results)
    };
}
