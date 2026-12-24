#!/usr/bin/env python3
"""实际执行条件链，验证 SQLite CASE 展开保持三值逻辑与分支优先级。"""
import json
import os
from pathlib import Path
import sqlite3
import subprocess

root = Path(__file__).resolve().parents[1]


def evaluate(target):
    result = subprocess.run([
        os.environ.get("TELORA_BIN", str(root / "bin/telora")), "-C", str(root / "ontology"),
        "eval", target, "--with-memory-limit", "2048", "--request-fuel", "100000",
    ], capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, (result.stdout, result.stderr)
    return json.loads(result.stdout)


cases = evaluate("@test/sqlite_cases:runtime_cases")
with sqlite3.connect(":memory:") as db:
    for case in cases:
        query = case["query"]
        # 补充投影使未引用编号槽也有名称，可使用 Python 3.14 要求的字典绑定
        handles = ", ".join(f"?{index + 1}" for index in range(len(query["bindings"])))
        actual = db.execute("SELECT " + query["sql"] + ", " + handles, {
            str(index + 1): value for index, value in enumerate(query["bindings"])
        }).fetchone()[0]
        assert actual == case["expected"], (case, actual)
print(f"Passed {len(cases)} SQLite CASE execution checks")

# 用同一组来源行比较按目标主键去重和按引用去重的结果。
inner, outer = evaluate("@test/complete_references:partition_cases")
with sqlite3.connect(":memory:") as db:
    db.executescript("""
        CREATE TABLE events(id INTEGER PRIMARY KEY, region TEXT, item TEXT);
        CREATE TABLE items(id INTEGER PRIMARY KEY, external_code TEXT UNIQUE);
        CREATE TABLE others(id INTEGER PRIMARY KEY, serial TEXT UNIQUE);
        INSERT INTO items VALUES (11, 'alpha');
        INSERT INTO others VALUES (22, 'beta');
        CREATE VIEW targets AS
            SELECT id, external_code AS ref FROM items UNION ALL SELECT id, serial FROM others;
    """)
    for rows in [[], [('A', None)], [('A', 'alpha'), ('A', 'alpha'), ('A', 'beta'),
                                   ('B', None), ('C', 'beta'), ('C', None)]]:
        db.execute("DELETE FROM events")
        db.executemany("INSERT INTO events(region, item) VALUES (?, ?)", rows)
        for join, sql in [("INNER", inner), ("LEFT", outer)]:
            reference = f"""SELECT e.region, COUNT(DISTINCT t.id) FROM events e
                {join} JOIN targets t ON e.item = t.ref GROUP BY e.region ORDER BY e.region"""
            expected = db.execute(reference).fetchall()
            actual = db.execute(sql).fetchall()
            assert actual == expected, (join, rows, expected, actual)
print("Passed grouped identity partition checks for inner and left joins")
