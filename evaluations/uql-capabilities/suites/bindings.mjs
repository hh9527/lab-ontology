export default {
    id: 'bindings',
    surface: 'Numbered handle allocation vs occurrence-order positional ? expansion',
    capabilities: {
        probes: {
            binding_occurrences: {
                comparison: 'bag',
                profile: 'portable',
                evaluate(rows) {
                    return { columns: ['first', 'second', 'again'], rows: rows.map(() => [7, 1, 7]) };
                }
            }
        },
        rules: [
            {
                name: 'positional_bindings',
                stage: 'ast_lowering',
                profile: 'portable',
                semantics: 'executable_model',
                sqlite: 'Numbered handles',
                uql: 'Positional occurrences',
                prerequisites: [],
                composition: 'binding_occurrences'
            }
        ]
    }
};
