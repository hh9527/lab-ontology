# latest 观测聚合

模型将采样顺序附在数据集上。记录粒度需要包含唯一时间字段，其余粒度字段按声明顺序升序决胜。原始数值观测列、聚合授权和采样顺序齐备时，成员契约发布 `latest` 能力。查询通过 `call` 引用原始列，模型按需构造有类型的聚合，目录只发布原始成员。

```dari
from(ic::NETWORK_DEVICE_KPI as k)
|> connect(deny_none(k->device) as d)
|> group_by(d)
|> project({id:d.id, name:d.name, cpu:latest(k.cpu_usage), memory:latest(k.memory_usage)})
```

时间窗口和行筛选限定合格样本。聚合后筛选用于比较最新值。最新采样为空时保留空值，若只考虑有效值则在分组前过滤。按显式维度分组时投影分组键。完整采样行或自定义顺序用 `top_per`。

## 查询表示

`AggregateFunction::Latest` 是授权／语义标记，不是原生 SQL 聚合名。
`AggregateCall.latest` 是可选封闭规范 `LatestOrder {time: ColumnRef, ties: Array(ColumnRef)}`。
模型转换从数据集解析字段，并重新定位到请求的样本实例。

校验要求 Latest 必须有该规范，普通聚合则不得有。初版禁止 DISTINCT 和聚合局部 FILTER，因为它们会生成另行选择的总体，破坏共享行保证。
仍支持 Intent 行筛选。

排序规范不是任意 SQL 或开放窗口表达式。每个列必须属于参数的样本源、对计划可见，并通过标识符／绑定及派生列校验。
授权要求 `allowed_aggregates` 含 Latest，并在查询原有操作之外允许 Aggregate、Group、Order 和 Partition。
AST 与配置校验器必须检查排序列。

`aggregate_name` 不能输出 `latest(...)`。扁平标量子查询及排名键子查询保留普通聚合契约，初版显式拒绝这些位置的 Latest。
嵌套 EXISTS 聚合 HAVING 支持也暂缓，并有专门诊断。这些限制须明确记录，不能因扩展枚举而意外获得支持。

## 执行计划

分组前使用共享有序归约阶段，保证 SQLite 和 PG 等价。
不能对整个聚合输入使用 `top_per`，否则 Avg、Min、Max、Count 也会只作用于所选行。

1. 生成现有合格连接总体，保留分组、度量、排序和粒度所需列。
2. 在实际分组表达式（含隐藏身份分组）内按模型解析的时间和并列字段编号。同一样本节点的多个 Latest 值共享行号。
3. 对全部合格行分组，普通聚合保留原输入。数值 Latest 归约为 `MAX(CASE WHEN row_number = 1 AND sample_time IS NOT NULL THEN value END)`；仅一行可贡献值，选中 NULL 仍为 NULL。
4. 使用这些归约结果求度量谓词、聚合排序和上限。计算度量通过相同度量引用机制解析声明依赖。

内部 MAX 实现单行提取，不是度量发布的业务聚合；知识必须报告 Latest。

分组决定选择总体。仅按非唯一设备名分组，可能在多个同名设备中选一条样本。
逐设备问题需完整主体身份分组，引擎不能悄悄改分组来修复业务解释。

初版每个分组操作数接受一个 Latest 样本实例及同源普通聚合依赖，保持现有采样粒度证明并拒绝扩增行的连接。
独立采样总体需独立操作数或后续显式组合设计。原始 `top_per`、DISTINCT 及不支持的 `include_empty` 组合继续拒绝，不赋予隐式语义。

## 验收

`model_ic/tests/ic_model.telora` 覆盖三个方言的编译、顺序和同源聚合。Dari 的 `tests/latest.ts` 用 SQLite 验证并列、空值、混合均值、设备身份和阈值筛选。
