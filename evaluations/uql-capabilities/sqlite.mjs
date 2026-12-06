// 本地参考执行器。目标端复用相同的 open/query/close 接口。
import { DatabaseSync } from 'node:sqlite';

export function open(fixture) {
    const db = new DatabaseSync(':memory:');
    db.exec(fixture.create);
    const insert = db.prepare(fixture.insert);
    for (const row of fixture.rows) insert.run(...row);
    return {
        query(sql, bindings, numbered = false) {
            const stmt = db.prepare(sql);
            stmt.setReturnArrays(true);
            // SQLite lowering 使用 ?1 等编号参数，UQL 使用纯位置参数。
            const rows = numbered
                ? stmt.all(Object.fromEntries(bindings.map((v, i) => [String(i + 1), v])))
                : stmt.all(...bindings);
            return { columns: stmt.columns().map(c => c.name), rows };
        },
        close() { db.close(); }
    };
}
