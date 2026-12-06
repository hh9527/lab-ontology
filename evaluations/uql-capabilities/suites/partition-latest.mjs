function compareNullable(a, b, descending) {
    if (a === b) return 0;
    if (a === null) return descending ? 1 : -1;
    if (b === null) return descending ? -1 : 1;
    return descending ? b - a : a - b;
}

function partitionWinners(rows, { vDescending }) {
    const groups = new Map();
    for (const row of rows) {
        const flag = row[1];
        if (!groups.has(flag)) groups.set(flag, []);
        groups.get(flag).push(row);
    }
    const winners = [];
    for (const [flag, groupRows] of groups) {
        const sorted = [...groupRows].sort((a, b) => {
            if (vDescending) {
                const cmpV = compareNullable(a[2], b[2], true);
                if (cmpV !== 0) return cmpV;
                return compareNullable(a[0], b[0], false);
            }
            return compareNullable(a[0], b[0], true);
        });
        winners.push({ flag, row: sorted[0] });
    }
    winners.sort((a, b) => {
        const cmpFlag = compareNullable(a.flag, b.flag, false);
        if (cmpFlag !== 0) return cmpFlag;
        if (vDescending) {
            const cmpV = compareNullable(a.row[2], b.row[2], true);
            if (cmpV !== 0) return cmpV;
            return compareNullable(a.row[0], b.row[0], false);
        }
        return compareNullable(a.row[0], b.row[0], true);
    });
    return winners.map(w => w.row);
}

export default {
    id: 'partition_latest',
    surface: 'PartitionedTopN window aliases, hidden keys and staged Latest reductions',
    witnesses: [
        {
            name: 'latest null tie and all-null group',
            rows: [[1, 1, null], [2, 1, 7], [3, 0, null]]
        }
    ],
    capabilities: {
        probes: {
            partition_top_n_hidden_key: {
                comparison: 'ordered',
                profile: 'portable',
                evaluate(rows) {
                    const winners = partitionWinners(rows, { vDescending: true });
                    return { columns: ['id'], rows: winners.map(([id]) => [id]) };
                }
            },
            latest_with_filtered_aggregate: {
                comparison: 'ordered',
                profile: 'portable',
                evaluate(rows) {
                    const groups = new Map();
                    for (const row of rows) {
                        const flag = row[1];
                        if (!groups.has(flag)) groups.set(flag, []);
                        groups.get(flag).push(row);
                    }
                    const orderedFlags = [...groups.keys()].sort((a, b) => compareNullable(a, b, false));
                    const out = orderedFlags.map(flag => {
                        const groupRows = groups.get(flag);
                        const sorted = [...groupRows].sort((a, b) => {
                            const cmpV = compareNullable(a[2], b[2], true);
                            return cmpV !== 0 ? cmpV : compareNullable(a[0], b[0], false);
                        });
                        const top = sorted[0];
                        const latestId = top[2] !== null ? top[0] : null;
                        const matchedV = groupRows.filter(([, f, v]) => f === 1 && v !== null).length;
                        return [flag, latestId, matchedV];
                    });
                    return { columns: ['flag', 'latest_id', 'matched_v'], rows: out };
                }
            }
        },
        rules: [
            {
                name: 'partition_top_n_hidden_key',
                stage: 'dialect_rewrite',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: 'row_number() OVER with __q_pk_<i>',
                uql: 'row_number() OVER with `__q_pk_<i>` and NULLS FIRST/LAST',
                prerequisites: [],
                composition: 'partition_top_n_hidden_key'
            },
            {
                name: 'latest_with_filtered_aggregate',
                stage: 'dialect_rewrite',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: '__latest_stage + FILTER (WHERE p)',
                uql: '__latest_stage + CASE WHEN p THEN v ELSE NULL END',
                prerequisites: [],
                composition: 'latest_with_filtered_aggregate'
            }
        ]
    },
    counterexamples: {
        defects: [
            {
                id: 'partition_unaliased_expr_alias_mismatch',
                title: 'PartitionedTopN 对未命名 SelectItem::Expr 跨方言生成不一致内部列名 (__q_1 vs __q_0)',
                location: 'ontology/src/uql.telora (partition_item) / ontology/src/sqlite.telora (render_partition_item)',
                kind: 'cross_dialect_column_mismatch',
                probes: ['partition_unaliased_expr_alias']
            },
            {
                id: 'partition_internal_alias_collision',
                title: 'PartitionedTopN 允许用户投影列命名为 __q_rn，与窗口行号列冲突导致双端返回错误行',
                location: 'ontology/src/query.telora (partition_structure_ok) / sqlite.telora / uql.telora',
                kind: 'shared_oracle_semantic_bug',
                probes: ['partition_internal_alias_collision']
            }
        ],
        probes: {
            partition_unaliased_expr_alias: {
                comparison: 'ordered',
                profile: 'portable',
                evaluate(rows) {
                    const winners = partitionWinners(rows, { vDescending: false });
                    return { columns: ['flag', '__q_1'], rows: winners.map(([id, flag]) => [flag, id]) };
                },
                assertion: {
                    uqlStatus: 'mismatch',
                    uqlActualColumns: ['flag', '__q_0']
                }
            },
            partition_internal_alias_collision: {
                comparison: 'ordered',
                profile: 'portable',
                evaluate(rows) {
                    const winners = partitionWinners(rows, { vDescending: false });
                    return { columns: ['__q_rn'], rows: winners.map(([id]) => [id]) };
                },
                assertion: {
                    uqlStatus: 'mismatch',
                    uqlActualRows: [[1]],
                    sqliteDivergesFromContract: true,
                    sqliteExpectedRows: [[1]]
                }
            }
        },
        rules: [
            {
                name: 'partition_unaliased_expr_alias',
                stage: 'ast_lowering',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: 'Index-based __q_<index>',
                uql: 'Counter-based __q_<n> (diverges when mixed with NamedExpr)',
                prerequisites: [],
                composition: 'partition_unaliased_expr_alias'
            },
            {
                name: 'partition_internal_alias_collision',
                stage: 'ast_lowering',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: 'Duplicate __q_rn in __partitioned',
                uql: 'Duplicate `__q_rn` in `__q_partitioned`',
                prerequisites: [],
                composition: 'partition_internal_alias_collision'
            }
        ]
    }
};
