import assert from 'node:assert/strict';
import { suites } from './suites/index.mjs';

export const fixture = {
    create: 'CREATE TABLE probe_events(id INTEGER PRIMARY KEY, flag INTEGER, v INTEGER)',
    insert: 'INSERT INTO probe_events(id,flag,v) VALUES(?,?,?)',
    rows: [[1, 1, 7], [2, 0, 8], [3, null, 9], [4, 1, null], [5, 4, 8], [6, 1, 7]]
};

function* baseWitnesses() {
    yield { name: 'empty', rows: [] };
    for (const flag of [1, 0, null]) {
        for (const value of [7, null]) {
            yield { name: `flag=${flag},v=${value}`, rows: [[1, flag, value]] };
        }
    }
    yield { name: 'repeated contribution', rows: [[1, 1, 7], [2, 1, 7]] };
}

function compileRegistry() {
    const suiteIds = new Set();
    const capabilityComparisons = {};
    const capabilityProfiles = {};
    const capabilityRules = [];
    const capabilityRuleNames = new Set();
    const capabilityModels = new Map();

    const counterexampleComparisons = {};
    const counterexampleProfiles = {};
    const counterexampleRules = [];
    const counterexampleRuleNames = new Set();
    const counterexampleDefects = [];
    const defectIds = new Set();
    const counterexampleModels = new Map();
    const counterexampleAssertions = new Map();

    const rejectionParityChecks = [];
    const rejectionIds = new Set();
    const extraWitnesses = [];

    for (const suite of suites) {
        assert.ok(suite.id && !suiteIds.has(suite.id), `Duplicate or missing suite id: ${suite.id}`);
        suiteIds.add(suite.id);

        for (const witness of suite.witnesses ?? []) {
            extraWitnesses.push(witness);
        }

        if (suite.capabilities) {
            for (const [name, spec] of Object.entries(suite.capabilities.probes ?? {})) {
                assert.ok(!(name in capabilityComparisons), `Duplicate capability probe: ${name}`);
                capabilityComparisons[name] = spec.comparison;
                capabilityProfiles[name] = spec.profile;
                if (spec.evaluate) capabilityModels.set(name, spec.evaluate);
            }
            for (const rule of suite.capabilities.rules ?? []) {
                assert.ok(!capabilityRuleNames.has(rule.name), `Duplicate capability rule: ${rule.name}`);
                capabilityRuleNames.add(rule.name);
                capabilityRules.push(rule);
            }
        }

        if (suite.counterexamples) {
            for (const defect of suite.counterexamples.defects ?? []) {
                assert.ok(!defectIds.has(defect.id), `Duplicate defect id: ${defect.id}`);
                defectIds.add(defect.id);
                counterexampleDefects.push(defect);
            }
            for (const [name, spec] of Object.entries(suite.counterexamples.probes ?? {})) {
                assert.ok(!(name in counterexampleComparisons), `Duplicate counterexample probe: ${name}`);
                counterexampleComparisons[name] = spec.comparison;
                counterexampleProfiles[name] = spec.profile;
                counterexampleModels.set(name, spec.evaluate);
                counterexampleAssertions.set(name, spec.assertion);
            }
            for (const rule of suite.counterexamples.rules ?? []) {
                assert.ok(!counterexampleRuleNames.has(rule.name), `Duplicate counterexample rule: ${rule.name}`);
                counterexampleRuleNames.add(rule.name);
                counterexampleRules.push(rule);
            }
        }

        for (const check of suite.rejectionParity ?? []) {
            assert.ok(!rejectionIds.has(check.id), `Duplicate rejection parity check: ${check.id}`);
            rejectionIds.add(check.id);
            rejectionParityChecks.push(check);
        }
    }

    return {
        capabilityCatalog: {
            comparisons: capabilityComparisons,
            profiles: capabilityProfiles,
            rules: capabilityRules,
            models: capabilityModels
        },
        counterexampleCatalog: {
            comparisons: counterexampleComparisons,
            profiles: counterexampleProfiles,
            rules: counterexampleRules,
            defects: counterexampleDefects,
            models: counterexampleModels,
            assertions: counterexampleAssertions
        },
        rejectionParityChecks,
        allWitnesses: [...baseWitnesses(), ...extraWitnesses]
    };
}

const compiled = compileRegistry();

export const capabilityCatalog = compiled.capabilityCatalog;
export const counterexampleCatalog = compiled.counterexampleCatalog;
export const rejectionParityChecks = compiled.rejectionParityChecks;
export const allWitnesses = compiled.allWitnesses;

export function buildAuditMatrix() {
    const domains = suites.map(suite => {
        const capProbes = Object.keys(suite.capabilities?.probes ?? {});
        const capRules = suite.capabilities?.rules ?? [];
        const defects = suite.counterexamples?.defects ?? [];
        const rejections = suite.rejectionParity ?? [];
        return {
            id: suite.id,
            surface: suite.surface,
            capabilityProbes: capProbes.length,
            capabilityRules: capRules.length,
            executableSemanticRules: capRules.filter(r => r.semantics === 'executable_model').length,
            counterexampleDefects: defects.length,
            rejectionParityChecks: rejections.length,
            totalDefects: defects.length + rejections.length,
            defectIds: [...defects.map(d => d.id), ...rejections.map(r => r.id)]
        };
    });
    const sum = key => domains.reduce((total, d) => total + d[key], 0);
    return {
        totals: {
            domains: domains.length,
            capabilityProbes: sum('capabilityProbes'),
            capabilityRules: sum('capabilityRules'),
            executableSemanticRules: sum('executableSemanticRules'),
            counterexampleDefects: sum('counterexampleDefects'),
            rejectionParityChecks: sum('rejectionParityChecks'),
            totalDefects: sum('totalDefects')
        },
        domains
    };
}
