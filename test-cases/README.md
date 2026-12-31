# 独立的 Onto / Dari 能力用例

17 组，163 份 Dari 稿件，预期放行 101 份、拒绝 62 份。第 17 组另有 30 条静态规则向量，单独统计。数字是设计目标，未编译或执行。

第 15、16 组扩展到 tree! 静态类型与结果元数据。两组共 31 对正反例，查询本身均应通过。proof 表示整稿结论，query_proof 表示查询结论。具体规则见各组说明。

前 14 组单独使用本目录的 `depot.onto`，逐份读取同目录的 `.dari`。所有组均按独立模型验收。不同目录的同名模型互相独立，禁止合并。每份稿件只声明一个查询 result，时间窗口按需单独声明。无需数据库、样本数据、外部业务模型或展示层。

## 能力矩阵

点击组名查看预期清单，点击用例名查看原稿。＋ 表示应放行，− 表示应拒绝。一个义务可由两条放行查询对照，例如过滤发生在截取前后时，两者 SQL 的作用域必须不同。

| 组 | 放行 | 拒绝 | 证明义务与用例 |
|---|---:|---:|---|
| [01-dataset](01-dataset/expected.json) | 3 | 3 | 字段公开与物理映射 [＋physical](01-dataset/ok-physical.dari) [−missing](01-dataset/reject-missing.dari) [−private](01-dataset/reject-private.dari)<br>字面量转义 [＋literal](01-dataset/ok-literal.dari)<br>投影后的槽位可见性 [＋rename](01-dataset/ok-rename.dari) [−lost](01-dataset/reject-lost.dari) |
| [02-subset](02-subset/expected.json) | 4 | 1 | 父集与子集总体 [＋parent](02-subset/ok-parent.dari) [＋child](02-subset/ok-child.dari)<br>附加谓词不丢限制 [＋and](02-subset/ok-and.dari) [＋or](02-subset/ok-or.dari)<br>继承私有性 [−hidden](02-subset/reject-hidden.dari) |
| [03-extension](03-extension/expected.json) | 3 | 2 | 扩展来源与作用域 [＋base](03-extension/ok-base.dari) [＋added](03-extension/ok-added.dari) [−leak](03-extension/reject-leak.dari)<br>父集过滤与扩展列组合 [＋both](03-extension/ok-both.dari)<br>扩展私有性 [−private](03-extension/reject-private.dari) |
| [04-unionset](04-unionset/expected.json) | 4 | 1 | 分支多重性 [＋all](04-unionset/ok-all.dari) [＋ids](04-unionset/ok-ids.dari)<br>按臂换码与逻辑归组 [＋wire](04-unionset/ok-wire.dari) [＋group](04-unionset/ok-group.dari)<br>成员列隔离 [−member](04-unionset/reject-member.dari) |
| [05-trait](05-trait/expected.json) | 4 | 2 | 必需与可选能力对总体的影响 [＋common](05-trait/ok-common.dari) [＋required](05-trait/ok-required.dari) [＋optional](05-trait/ok-optional.dari)<br>能力授权前后 [−before](05-trait/reject-before.dari) [＋field](05-trait/ok-field.dari)<br>未知能力定位 [−unknown](05-trait/reject-unknown.dari) |
| [06-relation](06-relation/expected.json) | 6 | 2 | 缺失处理 [＋inner](06-relation/ok-inner.dari) [＋left](06-relation/ok-left.dari)<br>方向与角色 [＋reverse](06-relation/ok-reverse.dari) [−role](06-relation/reject-role.dari)<br>半连接基数 [＋exists](06-relation/ok-exists.dari) [＋anti](06-relation/ok-anti.dari)<br>自连接实例与别名 [＋self](06-relation/ok-self.dari) [−alias](06-relation/reject-alias.dari) |
| [07-dimension](07-dimension/expected.json) | 3 | 2 | 按操作授权 [＋filter](07-dimension/ok-filter.dari) [−restricted](07-dimension/reject-restricted.dari) [＋group](07-dimension/ok-group.dari)<br>函数依赖与分组载荷 [＋fd](07-dimension/ok-fd.dari) [−not-fd](07-dimension/reject-not-fd.dari) |
| [08-measure](08-measure/expected.json) | 4 | 3 | 指标授权 [＋avg](08-measure/ok-avg.dari) [−percent](08-measure/reject-percent.dari) [＋extrema](08-measure/ok-extrema.dari)<br>可加轴 [＋axis](08-measure/ok-axis.dari) [−time-sum](08-measure/reject-time-sum.dari)<br>连接贡献次数 [＋owner](08-measure/ok-owner.dari) [−fanout](08-measure/reject-fanout.dari) |
| [09-term](09-term/expected.json) | 5 | 3 | 多码、异码、补集 [＋multi](09-term/ok-multi.dari) [＋integer](09-term/ok-integer.dari) [＋other](09-term/ok-other.dari) [＋neq](09-term/ok-neq.dari)<br>术语归属 [−unknown](09-term/reject-unknown.dari) [−domain](09-term/reject-domain.dari)<br>名义类型 [＋nominal](09-term/ok-nominal.dari) [−different](09-term/reject-different.dari) |
| [10-units](10-units/expected.json) | 3 | 3 | 比较相容性 [＋compare](10-units/ok-compare.dari) [−mixed](10-units/reject-mixed.dari)<br>减法量纲 [＋diff](10-units/ok-diff.dari) [−bad-diff](10-units/reject-bad-diff.dari)<br>派生与投影传播 [−derived](10-units/reject-derived.dari) [＋rename](10-units/ok-rename.dari) |
| [11-time](11-time/expected.json) | 6 | 2 | 半开边界与时间编码 [＋epoch](11-time/ok-epoch.dari) [＋utc](11-time/ok-utc.dari)<br>窗口身份和别名 [＋two](11-time/ok-two.dari) [＋rename](11-time/ok-rename.dari)<br>分桶精度 [＋hour](11-time/ok-hour.dari) [＋day](11-time/ok-day.dari)<br>操作数类型 [−wrong](11-time/reject-wrong.dari) [−bucket](11-time/reject-bucket.dari) |
| [12-order](12-order/expected.json) | 5 | 1 | 完整行序 [＋unique](12-order/ok-unique.dari) [＋ties](12-order/ok-ties.dari)<br>过滤与切片次序 [＋before](12-order/ok-before.dari) [＋after](12-order/ok-after.dari)<br>连续上界 [＋twice](12-order/ok-twice.dari)<br>排序授权 [−private](12-order/reject-private.dari) |
| [13-null](13-null/expected.json) | 4 | 1 | 外连接改变可空性 [＋outer](13-null/ok-outer.dari) [＋inner](13-null/ok-inner.dari) [−unknown](13-null/reject-unknown.dari)<br>缺失策略与否定顺序 [＋false](13-null/ok-false.dari) [＋negated](13-null/ok-negated.dari) |
| [14-grain](14-grain/expected.json) | 2 | 3 | 复合粒度充分性 [＋both](14-grain/ok-both.dari) [−shelf](14-grain/reject-shelf.dari) [−instant](14-grain/reject-instant.dari)<br>非单射时间变换与归约 [−bucket](14-grain/reject-bucket.dari) [＋aggregated](14-grain/ok-aggregated.dari) |
| [15-tree-types](15-tree-types/README.md) | 18 | 18 | 组件输入、字段、图表、时间、单位、枚举、分支作用域 |
| [16-result-metadata](16-result-metadata/README.md) | 13 | 13 | 总数、已取条数、视口、边界并列、榜首解包和别名 |
| [17-uql](17-uql/README.md) | 14 | 2 | OneQuery 方言、时间、相关子查询、分页与 Pivot，另附 IR 和长度向量 |

## 只校验证明与生成结果

- `expected.json` 按 file 关联原稿，obligation 给出主要证明义务。文件名不参与证明。
- accept 要求查询证明成立，能产生完整的 SQL 和对应 bindings。sql 字段给出语义断言，允许别名、引号、占位符样式和等价改写不同。核对列归属、谓词作用域、分支与连接次数、聚合粒度及排序截取顺序。隐藏辅助列不应改变公开输出。
- 参数按 SQL 占位位置核对来源、类型、编码和次序。不得残留内部参数标记，不得插入无关参数。recent 表示同一 now 往前 2 小时，history 往前 7 天。区间均为左闭右开，不要求实际求出当前时刻。
- reject 要求在指定义务上拒绝，不产生可交付 SQL 或绑定。at 是预期诊断覆盖的源码片段，reason 给出语义归因，不要求逐字匹配。若在更早阶段因无关语法、模型或未接入的算子失败，应记为阻塞，不能算负例命中。
- 只审查静态证明和生成物。无需执行 SQL、比对结果行、渲染展示或检查耗时与内存。清单是人工可读的验收契约，不含执行器或实测快照。

## 模型约定与边界

- 仓库和货架的 ID 仅在各自来源内唯一。两者的冷藏模式分别编码为文本 C 或 Z、整数 9。cold_view 是包含父集物理列及扩展列的视图，不假定视图已过滤冷藏条件。
- dimension 通过字段策略、分组和函数依赖表达。measure 通过 metric、calculations、allow 和 additive 表达。一次称重由货架和采样时刻共同确定。质量是快照，同一时刻可跨货架求和，不能沿时间相加。多个标签可能重复同一贡献，SUM(DISTINCT 数值) 也会合并不同货架的相等数值。
- 可选 Trait 保留未实现该能力的成员。不同名义 term 不能仅凭相同物理底型互比。补空后的未知谓词要求明确处理。这些是本套用例采用的目标契约，若语言规范另有决定，先评审契约再调整期望。
- 这是查询级能力验收。遇到失败时先把对应 obligation 化为生产者或消费者的局部反例，再回归该组。不要针对模型名、查询结构或特定 SQL 拼写放行。
- 当前未覆盖模型声明本身非法、跨单位自动换算、时区与夏令时、递归关系等能力。后续新增用例应说明新增的独立义务，优先提供只改变一个条件的对照。
