function sortNullOrder(rows, descending) {
    const sorted = [...rows].sort(([idA, flagA], [idB, flagB]) => {
        if (flagA !== flagB) {
            if (flagA === null) return descending ? 1 : -1;
            if (flagB === null) return descending ? -1 : 1;
            return descending ? flagB - flagA : flagA - flagB;
        }
        return idA - idB;
    });
    return { columns: ['id', 'flag'], rows: sorted.map(([id, flag]) => [id, flag]) };
}

export default {
    id: 'ordering_selection',
    surface: 'NULLS FIRST/LAST ordering, count-plan wrappers and ResultSelection validation',
    capabilities: {
        probes: {
            null_order_asc: {
                comparison: 'ordered',
                profile: 'portable',
                evaluate: rows => sortNullOrder(rows, false)
            },
            null_order_desc: {
                comparison: 'ordered',
                profile: 'portable',
                evaluate: rows => sortNullOrder(rows, true)
            }
        },
        rules: [
            {
                name: 'null_ordering',
                stage: 'dialect_rewrite',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: 'Default ASC NULLS FIRST / DESC NULLS LAST',
                uql: 'Explicit ASC NULLS FIRST / DESC NULLS LAST',
                prerequisites: ['null_order_asc'],
                composition: 'null_order_desc'
            }
        ]
    },
    counterexamples: {
        defects: [
            {
                id: 'count_plan_missing_alias',
                title: 'GroupCount / SetCount / JoinedGroupCount 缺失 AS `count` 别名',
                location: 'ontology/src/uql.telora (count_over, emit_joined_groups)',
                kind: 'execution_error_and_column_mismatch',
                probes: ['group_count_direct', 'selected_group_count', 'selected_set_count', 'selected_joined_group_count']
            }
        ],
        probes: {
            group_count_direct: {
                comparison: 'ordered',
                profile: 'portable',
                evaluate: rows => ({ columns: ['count'], rows: [[new Set(rows.map(([id]) => id)).size]] }),
                assertion: {
                    uqlStatus: 'mismatch',
                    uqlActualColumns: ['count(1)']
                }
            },
            selected_group_count: {
                comparison: 'ordered',
                profile: 'portable',
                evaluate: rows => ({ columns: ['count'], rows: [[new Set(rows.map(([id]) => id)).size]] }),
                assertion: {
                    uqlStatus: 'error',
                    errorPattern: /no such column/
                }
            },
            selected_set_count: {
                comparison: 'ordered',
                profile: 'portable',
                evaluate: rows => ({ columns: ['count'], rows: [[new Set(rows.map(([id]) => id)).size]] }),
                assertion: {
                    uqlStatus: 'error',
                    errorPattern: /no such column/
                }
            },
            selected_joined_group_count: {
                comparison: 'ordered',
                profile: 'onequery_native',
                evaluate: rows => ({ columns: ['count'], rows: [[new Set(rows.map(([, flag]) => flag)).size]] }),
                assertion: {
                    uqlStatus: 'error',
                    errorPattern: /no such column/
                }
            }
        },
        rules: [
            {
                name: 'group_count_alias',
                stage: 'ast_lowering',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: 'SELECT count(1) AS count',
                uql: 'SELECT count(1) (missing AS `count`)',
                prerequisites: ['group_count_direct'],
                composition: 'selected_group_count'
            },
            {
                name: 'set_count_alias',
                stage: 'ast_lowering',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: 'SELECT count(1) AS count',
                uql: 'SELECT count(1) (missing AS `count`)',
                prerequisites: [],
                composition: 'selected_set_count'
            },
            {
                name: 'joined_group_count_alias',
                stage: 'ast_lowering',
                profile: 'onequery_native',
                semantics: 'executable_model',
                sqlite: 'SELECT count(1) AS count',
                uql: 'SELECT count(1) (missing AS `count`)',
                prerequisites: [],
                composition: 'selected_joined_group_count'
            }
        ]
    },
    rejectionParity: [
        {
            id: 'empty_order_selection',
            location: 'ontology/src/uql.telora (render_selection)',
            sqliteTarget: '@test/capability_probes:empty_order_selection_sqlite',
            uqlTarget: '@test/capability_probes:empty_order_selection_uql',
            expectedSqliteError: /final take requires nonempty order_by/,
            assertUql(uql) {
                if (uql.sql.includes('ORDER BY') || !/LIMIT 1$/.test(uql.sql)) {
                    throw new Error(`Unexpected UQL SQL for empty_order_selection: ${uql.sql}`);
                }
            }
        }
    ]
};
