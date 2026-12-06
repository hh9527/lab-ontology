// 本地 UQL 扩展适配器：显式注册 SQLite 缺失的 UQL 时间/文本函数，并归一化 UQL 语法以便本地执行。
// 该适配器仅用于本地参考回放，不替代真实 OneQuery 引擎执行等价性验证。
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

export const DAY_MS = 86400000;

const parseUtcDate = value => typeof value === 'number'
    ? new Date(value * 1000)
    : new Date(value.length === 10 ? value + 'T00:00:00Z' : value.replace(' ', 'T') + 'Z');

const formatUtcTimestamp = value => value.toISOString().slice(0, 19).replace('T', ' ');

export const utcMonthStart = value => {
    const start = new Date(value);
    start.setUTCDate(1);
    start.setUTCHours(0, 0, 0, 0);
    return start;
};

export function registerUqlShims(db) {
    const register = (name, implementation) => {
        db.function(name, { varargs: true }, (...args) => args.includes(null) ? null : implementation(...args));
    };
    register('mod', (a, b) => a % b);
    register('concat', (...values) => values.join(''));
    register('char_length', value => Array.from(value).length);
    register('regexp_count', (value, pattern) => [...value.matchAll(new RegExp(pattern, 'g'))].length);
    register('date_trunc', (unit, value) => {
        assert.ok(unit === 'day' || unit === 'month');
        const start = unit === 'month' ? utcMonthStart(parseUtcDate(value)) : parseUtcDate(value);
        start.setUTCHours(0, 0, 0, 0);
        return formatUtcTimestamp(start).slice(0, value.length === 10 ? 10 : 19);
    });
    register('timestampadd', (unit, count, value) => {
        assert.equal(unit, 'DAY');
        return formatUtcTimestamp(new Date(parseUtcDate(value).getTime() + count * DAY_MS));
    });
    register('timestampdiff', (unit, start, end) => {
        assert.equal(unit, 'SECOND');
        return Math.trunc((parseUtcDate(end) - parseUtcDate(start)) / 1000);
    });
    register('timestamp_format', (value, format) => {
        const [ymd, hms] = formatUtcTimestamp(parseUtcDate(value)).split(' ');
        assert.ok(format === '%Y-%m-%d' || format === '%H:%i:%s');
        return format === '%Y-%m-%d' ? ymd : hms;
    });
    register('time_floor', (value, unit) => {
        assert.equal(unit, 'PT1H');
        return formatUtcTimestamp(new Date(Math.floor(parseUtcDate(value) / 3600000) * 3600000));
    });
}

export function normalizeUqlForSqlite(sql) {
    // SQLite TIMESTAMP affinity coerces text to a number. The shims consume UTC text.
    const tokens = sql.match(/'(?:''|[^'])*'|`[^`]*`|[A-Za-z_]+|\s+|<=>|./gs);
    const stack = [];
    for (let i = 0; i < tokens.length; i++) {
        if (tokens[i] === '<=>') tokens[i] = ' IS ';
        if (tokens[i] === 'TIMESTAMP' && tokens[i + 2]?.startsWith("'")) {
            tokens[i] = tokens[i + 1] = '';
        }
        if (tokens[i] === '(') stack.push(i);
        if (tokens[i] !== ')') continue;
        const open = stack.pop();
        if (tokens[open - 1] === 'CAST' && tokens.slice(i - 4, i).join('') === ' AS TIMESTAMP') {
            tokens[open - 1] = '';
            tokens.splice(i - 4, 4, '', '', '', '');
        }
    }
    return tokens.join('');
}

export function open(fixture) {
    const db = new DatabaseSync(':memory:');
    registerUqlShims(db);
    db.exec(fixture.create);
    const insert = db.prepare(fixture.insert);
    for (const row of fixture.rows) insert.run(...row);
    return {
        query(sql, bindings, numbered = false) {
            const preparedSql = numbered ? sql : normalizeUqlForSqlite(sql);
            const stmt = db.prepare(preparedSql);
            stmt.setReturnArrays(true);
            const rows = numbered
                ? stmt.all(Object.fromEntries(bindings.map((v, i) => [String(i + 1), v])))
                : stmt.all(...bindings);
            return { columns: stmt.columns().map(c => c.name), rows };
        },
        close() { db.close(); }
    };
}
