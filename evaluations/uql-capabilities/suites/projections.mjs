function compareNullable(a, b, descending) {
    if (a === b) return 0;
    if (a === null) return descending ? 1 : -1;
    if (b === null) return descending ? -1 : 1;
    return descending ? b - a : a - b;
}

export default {
    id: 'projections',
    surface: 'build_query_projected non-null wrapper and typed_projection renaming',
    capabilities: {
        probes: {
            nonnull_wrapper_with_selection: {
                comparison: 'ordered',
                profile: 'portable',
                evaluate(rows) {
                    const filtered = rows
                        .filter(([, , value]) => value !== null)
                        .sort((a, b) => {
                            const cmpV = compareNullable(a[2], b[2], true);
                            return cmpV !== 0 ? cmpV : compareNullable(a[0], b[0], false);
                        })
                        .slice(0, 3);
                    return {
                        columns: ['event_id', 'metric_val'],
                        rows: filtered.map(([id, , value]) => [id, value])
                    };
                }
            }
        },
        rules: [
            {
                name: 'nonnull_wrapper_with_selection',
                stage: 'ast_lowering',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: '__dari_nonnull + __q_result typed renaming',
                uql: '`__dari_nonnull` + `__q_result` typed renaming',
                prerequisites: [],
                composition: 'nonnull_wrapper_with_selection'
            }
        ]
    },
    counterexamples: {
        defects: [
            {
                id: 'typed_projection_without_selection_dropped',
                title: 'selection 为 None 时，UQL 与 SQLite 均静默丢弃 typed_projection 列重命名',
                location: 'ontology/src/uql.telora (finish_query) / ontology/src/query.telora (select_result)',
                kind: 'shared_oracle_semantic_bug',
                probes: ['typed_projection_without_selection']
            }
        ],
        probes: {
            typed_projection_without_selection: {
                comparison: 'ordered',
                profile: 'portable',
                evaluate(rows) {
                    const sorted = [...rows].sort((a, b) => compareNullable(a[0], b[0], false));
                    return { columns: ['event_id'], rows: sorted.map(([id]) => [id]) };
                },
                assertion: {
                    uqlStatus: 'mismatch',
                    uqlActualColumns: ['id'],
                    sqliteDivergesFromContract: true,
                    sqliteExpectedColumns: ['id']
                }
            }
        },
        rules: [
            {
                name: 'typed_projection_without_selection',
                stage: 'ast_lowering',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: 'select_result returns unrenamed base query when selection is None',
                uql: 'finish_query drops typed_projection when selection is None',
                prerequisites: [],
                composition: 'typed_projection_without_selection'
            }
        ]
    }
};
