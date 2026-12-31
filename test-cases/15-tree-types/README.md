# 15 · tree! 静态类型与作用域

18 对、36 份独立稿件。每对的模型、查询、数据声明相同，差异只在 answer tree! 的消费位置。每份稿件独立绑定本目录的 depot.onto。全部是设计预期，未执行编译、SQL 或渲染。

## 验收方法

1. 先看 [清单](expected.json) 的 query_proof。所有查询都应能独立通过，按唯一键排序并显式限行，避免图表上界先失败。若模型、查询或语法先报错，该对记为阻塞。
2. proof 描述整个稿件的静态结论。正例同时检查 SQL 的字段来源、顺序、上界和绑定。允许等价的别名与子查询。反例的 sql 为 null，表示不交付整稿 SQL。编译器内部可以先生成查询，查询语义与 query_control 指向的正例相同。
3. 反例要求在树的绑定或类型阶段拒绝。at 取自 answer 中改动的片段。若错误由属性组合引起，可定位到对应属性或选项，但应明确指出冲突双方，不能仅提示组件无效。scope 单独考查名字绑定。无需比较诊断原文。
4. 不生成图像，不执行查询，不检查返回行和布局。若负例意外放行，先检查查询结果类型是否保留，再给消费该类型的局部规则补反例。

| 能力 | 应放行 | 应拒绝 | 拒绝原因 |
|---|---|---|---|
| UseValue 要求标量 | [正例](ok-value.dari) | [反例](reject-value.dari) | rows 是多行表，UseValue.ref 要求标量。 |
| Table 要求表 | [正例](ok-table.dari) | [反例](reject-table.dari) | total 为整数，不能提供表结构。 |
| 选择器只看投影后的列 | [正例](ok-field.dari) | [反例](reject-field.dari) | 原字段 shelf 已改名，当前可选列为 key 和 label。 |
| 图表数值映射 | [正例](ok-bar.dari) | [反例](reject-bar.dari) | label 是文本，柱高要求数值列。 |
| 散点横轴要求数值 | [正例](ok-scatter.dari) | [反例](reject-scatter.dari) | 散点图 x 不能使用文本列。 |
| 时间轴识别逻辑类型 | [正例](ok-axis.dari) | [反例](reject-axis.dari) | 时间轴需要 Instant，文本列没有时间语义。 |
| 时间格式适用列 | [正例](ok-format.dari) | [反例](reject-format.dari) | 时间格式只能用于 Instant 或 LocalDate。 |
| 时区要求名义类型 | [正例](ok-zone.dari) | [反例](reject-zone.dari) | 字符串不是非空 TimeZone。 |
| 缩放要求数值列 | [正例](ok-scale.dari) | [反例](reject-scale.dari) | 文本列不能做数值缩放。 |
| 多指标单位标签一致 | [正例](ok-units.dari) | [反例](reject-units.dari) | 第二个指标声明的单位与同轴第一个指标不一致。 |
| 同编码不同枚举域 | [正例](ok-enum.dari) | [反例](reject-enum.dari) | 两个术语都编码为 C，Dispatch 仍不能作为 StorageMode 的键。 |
| 展示标签要求文本 | [正例](ok-caption.dari) | [反例](reject-caption.dari) | 标签输出必须是 String，整数不能作为显示标签。 |
| 解包行后保留字段类型 | [正例](ok-row-format.dari) | [反例](reject-row-format.dari) | 行已解包，label 仍为文本，不能应用时间格式。 |
| Some 局部变量的作用域 | [正例](ok-scope.dari) | [反例](reject-scope.dari) | else 分支没有绑定 item。 |
| 区分可空字段和必填字段 | [正例](ok-option.dari) | [反例](reject-option.dari) | 解包外层记录后 stamp 为必填 Instant，不能再次匹配 Some。 |
| 条件要求 Bool | [正例](ok-bool.dari) | [反例](reject-bool.dari) | 整数不能充当布尔条件。 |
| 可空布尔不能直接分支 | [正例](ok-nullable-bool.dari) | [反例](reject-nullable-bool.dari) | 除法结果可能缺失，比较得到可空 Bool，分支要求非空 Bool。 |
| 报告和数据引用隔离 | [正例](ok-report.dari) | [反例](reject-report.dari) | rows 为数据表，UseReport.ref 必须引用 report 声明。 |

## 契约边界

- UseValue 可接收文本标量。数值映射用 BarChart、ScatterChart 和 Table.scales 单独检验。
- units 检查多指标的单位标签。另见 [底层量纲探针](unit-contract.md)，两边标签相同而物理量不同的情形尚待确认，不计入 36 份稿件。
- enum 的两个域使用相同的物理编码，防止错误地按底层文本判定兼容。option 分别验证外层无记录与有记录但字段为空。
