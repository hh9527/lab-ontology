function matchesEitherKey(rows) {
    const hitIds = new Set(rows.filter(([, flag]) => flag === 1).map(([id]) => id));
    return ([id, flag]) => hitIds.has(id) || (flag !== null && hitIds.has(flag));
}

function qualifyingGroups(rows) {
    const counts = new Map();
    for (const [, flag] of rows) counts.set(flag, (counts.get(flag) ?? 0) + 1);
    return [...counts].filter(([, count]) => count >= 2);
}

export default {
    id: 'correlations',
    surface: 'EXISTS, NOT EXISTS, HAVING, derived semi-joins and PeerCorr',
    witnesses: [
        {
            name: 'alternative correlation branches',
            rows: [[1, 1, 7], [2, 0, 8], [3, null, 9], [4, 1, null], [5, 4, 8]]
        },
        {
            name: 'qualified groups and null correlation',
            rows: [[1, 1, 7], [2, 1, 8], [3, 2, 9], [4, null, null], [5, null, 8], [6, 99, 9], [7, 99, 9]]
        }
    ],
    capabilities: {
        exists_one_key: { comparison: 'bag' },
        not_exists_one_key: {
            comparison: 'bag',
            evaluate(rows) {
                const matched = new Set(rows.filter(([, flag]) => flag === 1).map(([id]) => id));
                return { columns: ['id'], rows: rows.filter(([id]) => !matched.has(id)).map(([id]) => [id]) };
            },
            rule: {
                stage: 'engine_primitive',
                sqlite: 'Correlated NOT EXISTS',
                uql: 'Correlated NOT EXISTS',
                prerequisites: ['exists_one_key']
            }
        },
        grouped_having: {
            comparison: 'bag',
            evaluate(rows) {
                return { columns: ['group_id', 'hits'], rows: qualifyingGroups(rows) };
            },
            rule: {
                stage: 'engine_primitive',
                sqlite: 'GROUP BY flag HAVING COUNT(id) >= bound',
                uql: 'GROUP BY flag HAVING COUNT(id) >= bound',
                prerequisites: ['count_nonnull']
            }
        },
        derived_semijoin: {
            comparison: 'bag',
            evaluate(rows) {
                const keys = new Set(qualifyingGroups(rows).map(([key]) => key));
                return { columns: ['id'], rows: rows.filter(([id]) => keys.has(id)).map(([id]) => [id]) };
            },
            rule: {
                stage: 'engine_primitive',
                sqlite: 'EXISTS against a derived grouped source',
                uql: 'EXISTS against a derived grouped source',
                prerequisites: ['exists_one_key', 'grouped_having']
            }
        },
        not_exists_alternatives: {
            comparison: 'bag',
            evaluate(rows) {
                const matches = matchesEitherKey(rows);
                const surviving = rows.filter(row => !matches(row));
                return { columns: ['id'], rows: surviving.map(([id]) => [id]) };
            },
            rule: {
                name: 'negative_correlation',
                stage: 'dialect_rewrite',
                sqlite: 'NOT EXISTS over alternative keys',
                uql: 'AND of independent NOT EXISTS branches',
                prerequisites: ['exists_one_key']
            }
        },
        exists_link_alternatives: {
            comparison: 'bag',
            evaluate(rows) {
                const matched = rows.filter(matchesEitherKey(rows));
                return { columns: ['id'], rows: matched.map(([id]) => [id]) };
            },
            rule: {
                name: 'exists_inner_join_disjunction',
                stage: 'engine_primitive',
                sqlite: 'EXISTS with OR inside inner JOIN ON',
                uql: 'EXISTS with conjunctive outer correlation and OR inside inner JOIN ON',
                prerequisites: ['exists_one_key']
            }
        }
    },
    counterexamples: [
        {
            id: 'peer_exchange_disjunctive_correlation',
            title: 'PeerCorr(exchange) 在相关 EXISTS 子查询内保留跨外层键的 OR',
            location: 'ontology/src/uql.telora (render_peer)',
            kind: 'static_dialect_constraint',
            probes: {
                exists_peer_exchange: {
                    comparison: 'bag',
                    evaluate(rows) {
                        const allIds = new Set(rows.map(([id]) => id));
                        const matched = rows.filter(([id, flag]) => allIds.has(id) && flag !== null && allIds.has(flag));
                        return { columns: ['id'], rows: matched.map(([id]) => [id]) };
                    },
                    assertion: {
                        uqlStatus: 'passed',
                        invariantViolation: 'conjunctive_exists_correlation'
                    },
                    rule: {
                        name: 'peer_exchange_correlation',
                        stage: 'dialect_rewrite',
                        sqlite: 'EXISTS with symmetric OR correlation',
                        uql: 'EXISTS retains OR across outer correlation keys'
                    }
                }
            }
        }
    ]
};
