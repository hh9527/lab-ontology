# 17 · OneQuery UQL 静态验收

本组独立使用 depot.onto，显式选择 Uql 方言。只读代码后编写，未编译、执行、连接引擎或运行测试。这里的支持范围指源码分支和目标契约，不代表真实 OneQuery 已验收。

## 入口与底层需要分别检查

对照基线为 ~/ws/dataseer-ic/vendors/lab-ontology/ontology/docs/UQL.md、evaluations/uql-capabilities 以及 tests/uql-length.mjs。新实现以 ~/ws2/dataseer-ic/vendors/lab-ontology 为准。

- sql_ir/src/uql.telora 的专用渲染器覆盖标识符、时间桶、空值、参数重述、相关子查询、归约、窗口、排序与分页等。onto/src/sql.telora 另有 emit_query_ast 和 emit_sql_dialect。
- daric/src/query_bind.telora 调用 emit_sql_template。daric/src/surface_lower.telora 的 build_result 经过 adapt_sql_common 和 bind_query_params，Pivot 有专门的 Uql 分支。仅凭 sql_ir 支持某项语义，无法确认普通查询最终也走过该渲染器。
- 优先核对 ok-hour、ok-day、ok-epoch。onto/src/scalar.telora 的 emit_utc_bucket_sql 含 strftime 和 checked_millis。若最终 UQL 仍依赖这些 SQLite 或宿主函数，就记录方言发射缺口。在中间模板看到它们不能直接判定交付失败。
- 底层支持 UTC 时、日、月桶，Date 仅日、月。当前 Dari 的 time_bucket 绑定分支只识别 Hour 和 Day。不得将前端拒绝算作底层拒绝覆盖。地区时间桶还应验证时区参数在最终语句中的位置。

## 第一层 · 16 份 Dari 稿

[预期清单](expected.json) 含 14 条预期放行、2 条预期在查询入口拒绝。先看证明是否接受，再检查 UQL 结构和绑定。若模型或语法先失败，记录阻塞。正例允许语义等价的 SQL。不得用降级成 SQLite 或 PostgreSQL 的结果顶替。

| 稿件 | 能力 | 检查点 |
|---|---|---|
| [literal](ok-literal.dari) | 引号内问号 | bin_title 的比较值完整保留，文本内 ? 不占参数位置，单引号正确绑定或转义。 |
| [asc](ok-asc.dari) | 升序空值 | tag_text ASC NULLS FIRST，reading_key 稳定打破并列。 |
| [desc](ok-desc.dari) | 降序空值 | tag_text DESC NULLS LAST，reading_key 仍升序。 |
| [nth](ok-nth.dari) | 位置从 1 开始 | 在 bin_key 排序所在层 LIMIT 1 OFFSET 2，不能只发 OFFSET。 |
| [nth-zero](reject-nth-zero.dari) | 非法位置 | 索引必须为正，不得生成负 OFFSET。 |
| [empty-count](ok-empty-count.dari) | 空窗计数 | sample_ms 左闭右开，按 recent 两端毫秒绑定。无分组的直接 Count 归约按 UQL 空窗契约保证非空零，检查 COALESCE(count(...),0) 或等价保证。 |
| [mixed-clock](ok-mixed-clock.dari) | 两个时钟编码 | sample_ms 绑定 recent 的毫秒两端，ingest_utc 绑定 weekend 的 UTC 两端，按 SQL 出现顺序关联四个位置。不得直接把毫秒时间截断到秒。 |
| [page](ok-page.dari) | 数据与计数语句分离 | 数据与精确总数均保留 recent 半开窗口。分页参数仅在数据语句。分别核对两条交付语句的位置、绑定和 64000 字符限制。 |
| [epoch](ok-epoch.dari) | 时间桶 ts / Hour | 对 sample_ms 按 3600000 ms 向下取整，负纪元也须向下，不能依赖未发布的 checked_millis。 |
| [hour](ok-hour.dari) | 时间桶 received / Hour | 原生时间按 UTC 小时分桶，参考 time_floor(CAST(ingest_utc AS TIMESTAMP), PT1H)，周期为字符串，不能泄漏 SQLite strftime。 |
| [day](ok-day.dari) | 时间桶 received / Day | 按 UTC 自然日分桶，参考 date_trunc 的 day 单位，不能仅提取日号或使用 SQLite strftime。 |
| [week](reject-week.dari) | 时间桶 received / Week | 当前入口和 UQL IR 均不支持周桶，应明确拒绝，不得改作日桶。 |
| [semi](ok-semi.dari) | 相关存在性 | EXISTS 或等价半连接，相关键外层 bin_key = 内层 owner_key。右侧多次称重不得放大仓位计数。 |
| [anti](ok-anti.dari) | 相关存在性 | NOT EXISTS 或等价反半连接，相关键外层 bin_key = 内层 owner_key。右侧多次称重不得放大仓位计数。 |
| [partition](ok-partition.dari) | 分区排名 | ROW_NUMBER 按 owner_key 分区，sample_ms 降序、reading_key 升序，外层限制每区前二，不能用全局 LIMIT 2。 |
| [pivot](ok-pivot.dari) | 透视列全局编号 | 按小时和仓位归约。先选列再全局 DENSE_RANK，条件聚合打包三槽，检查空轴和重复坐标。按行分页，计数按选列后的不同小时。不能使用 json_group_array。 |

## 第二层 · 20 条局部规则

[IR 与提交格式向量](ir-cases.json) 的 input 是构造说明，不是可执行 SQL 或现成 AST。每条只验证一个局部规则。优先覆盖绑定顺序、备选相关键的正反存在性、分组时拒绝分发、空值安全对齐和聚合内条件。无法由当前 Dari 直接表达的情况留在这一层。

符号参数可在中间模板出现。纯位置绑定要求适用于已完成宿主参数解析、将交给执行器的 SQL。若只有模板和符号描述，检查命名引用能否解析，并将最终位置顺序标为尚未验证。检查同一语句的绑定，不把计数语句与数据语句的参数简单拼接。

## 第三层 · 10 条长度与绑定检查向量

[长度向量](length-cases.json) 以 sql 原文或 prefix + repeat 重复 times 次 + suffix 构造。statements 的 ref 指向同文件的向量。只测扫描、转义和长度，不要求将这些人工边界输入提交给数据库。

- 按现有 tests/uql-length.mjs 的审计规则，每条语句分别检查模板与模拟内联长度，二者均须 ≤ 64,000 Unicode 码点。它是仓库的交付检查口径，不能据此断言线上按相同单位计费或截断。
- 忽略字符串、引用标识符和注释内的问号。每个真实占位符消费一个参数，漏绑、多绑和引号未闭合均拒绝。模拟内联时字符串两端加单引号，内部单引号及反斜线双写。只模拟一次，不能再次扫描参数内容。
- 记录语句角色、绑定数、两种长度和超出量。不要输出实际敏感参数。满足硬上限后，才比较等价写法的长度。不要通过丢掉空值保护、稳定次键、计数条件或参数身份来缩短 SQL。
- 当前向量没有评估线上解析器、结果或性能。旧版已有的可执行参考语义和引擎回放不属于此次验收范围。
