export default {
    id: 'aggregates',
    surface: 'FILTER-to-CASE lowering with NULL and DISTINCT aggregation',
    capabilities: {
        probes: {
            count_nonnull: { comparison: 'ordered', profile: 'portable' },
            case_true_only: { comparison: 'ordered', profile: 'portable' },
            filtered_count: {
                comparison: 'ordered',
                profile: 'portable',
                evaluate(rows) {
                    const matched = rows.filter(([, flag, value]) => flag === 1 && value !== null).length;
                    return { columns: ['matched', 'total'], rows: [[matched, rows.length]] };
                }
            },
            count_distinct_nonnull: { comparison: 'ordered', profile: 'portable' },
            filtered_distinct_count: {
                comparison: 'ordered',
                profile: 'portable',
                evaluate(rows) {
                    const distinct = new Set(
                        rows.filter(([, flag, value]) => flag === 1 && value !== null).map(([, , value]) => value)
                    );
                    return { columns: ['matched_distinct', 'total'], rows: [[distinct.size, rows.length]] };
                }
            }
        },
        rules: [
            {
                name: 'filtered_count',
                stage: 'dialect_rewrite',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: 'COUNT(v) FILTER (WHERE p)',
                uql: 'COUNT(CASE WHEN p THEN v ELSE NULL END)',
                prerequisites: ['count_nonnull', 'case_true_only'],
                composition: 'filtered_count'
            },
            {
                name: 'filtered_distinct_count',
                stage: 'dialect_rewrite',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: 'COUNT(DISTINCT v) FILTER (WHERE p)',
                uql: 'COUNT(DISTINCT CASE WHEN p THEN v ELSE NULL END)',
                prerequisites: ['count_nonnull', 'case_true_only', 'count_distinct_nonnull'],
                composition: 'filtered_distinct_count'
            }
        ]
    }
};
