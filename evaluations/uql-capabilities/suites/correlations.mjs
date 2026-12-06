export default {
    id: 'correlations',
    surface: 'EXISTS / NOT EXISTS correlation splitting, JOIN ON disjunctions and PeerCorr',
    witnesses: [
        {
            name: 'alternative correlation branches',
            rows: [[1, 1, 7], [2, 0, 8], [3, null, 9], [4, 1, null], [5, 4, 8]]
        }
    ],
    capabilities: {
        probes: {
            exists_one_key: { comparison: 'bag', profile: 'portable' },
            not_exists_alternatives: {
                comparison: 'bag',
                profile: 'portable',
                evaluate(rows) {
                    const hitIds = new Set(rows.filter(([, flag]) => flag === 1).map(([id]) => id));
                    const surviving = rows.filter(([id, flag]) => !hitIds.has(id) && !(flag !== null && hitIds.has(flag)));
                    return { columns: ['id'], rows: surviving.map(([id]) => [id]) };
                }
            },
            exists_link_alternatives: {
                comparison: 'bag',
                profile: 'portable',
                evaluate(rows) {
                    const hitIds = new Set(rows.filter(([, flag]) => flag === 1).map(([id]) => id));
                    const matched = rows.filter(([id, flag]) => hitIds.has(id) || (flag !== null && hitIds.has(flag)));
                    return { columns: ['id'], rows: matched.map(([id]) => [id]) };
                }
            }
        },
        rules: [
            {
                name: 'negative_correlation',
                stage: 'dialect_rewrite',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: 'NOT EXISTS over alternative keys',
                uql: 'AND of independent NOT EXISTS branches',
                prerequisites: ['exists_one_key'],
                composition: 'not_exists_alternatives'
            },
            {
                name: 'exists_inner_join_disjunction',
                stage: 'engine_primitive',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: 'EXISTS with OR inside inner JOIN ON',
                uql: 'EXISTS with conjunctive outer correlation and OR inside inner JOIN ON',
                prerequisites: ['exists_one_key'],
                composition: 'exists_link_alternatives'
            }
        ]
    },
    counterexamples: {
        defects: [
            {
                id: 'peer_exchange_disjunctive_correlation',
                title: 'PeerCorr(exchange) 在相关 EXISTS 子查询内保留跨外层键的 OR',
                location: 'ontology/src/uql.telora (render_peer)',
                kind: 'invariant_violation',
                probes: ['exists_peer_exchange']
            }
        ],
        probes: {
            exists_peer_exchange: {
                comparison: 'bag',
                profile: 'portable',
                evaluate(rows) {
                    const allIds = new Set(rows.map(([id]) => id));
                    const matched = rows.filter(([id, flag]) => allIds.has(id) && flag !== null && allIds.has(flag));
                    return { columns: ['id'], rows: matched.map(([id]) => [id]) };
                },
                assertion: {
                    uqlStatus: 'passed',
                    invariantViolation: 'conjunctive_exists_correlation'
                }
            }
        },
        rules: [
            {
                name: 'peer_exchange_correlation',
                stage: 'dialect_rewrite',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: 'EXISTS with symmetric OR correlation',
                uql: 'EXISTS retains OR across outer correlation keys',
                prerequisites: [],
                composition: 'exists_peer_exchange'
            }
        ]
    }
};
