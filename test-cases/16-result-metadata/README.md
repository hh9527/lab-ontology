# 16 · 结果元数据与 tree! 消费

13 对、26 份稿件。每对查询完全相同。按 [清单](expected.json) 独立检查查询证明、消费端静态诊断及 SQL 与绑定。未执行用例。无需展示或数据库。

## 来源和边界

本机没有 ~/ws/dataseer，参考 ~/ws/dari/docs/LANGUAGE.md 中 top 与 fit_to_view 契约、~/ws/dataseer-ic/tests/feature-link.mjs 和 feature-proof.mjs 的榜首及同名字段用例，以及 ~/ws2/dataseer-ic/vendors/lab-ontology/daric/src/scalar.telora 的 member。此处采用独立 depot 模型。

| 消费位置 | total_count | fetched_count | has_boundary_tie |
|---|---|---|---|
| 有边界探测的 top 表 | Int | Int | Bool |
| fit_to_view 视口 | Int | 不提供 | 不提供 |
| 带探测证据的可选榜首 | 不提供 | 不提供 | Bool |
| 解包后的行 | 仅按实际投影列解析 | 同左 | 同左 |

total_count 用于精确总体，特别检查分组前后口径。fetched_count 属于具体表结果。并列指入榜边界两侧的业务键相等，稳定次键不参与判定。不要把“前 N 内有任意并列”当成“边界并列”。

静态验收检查证明发布的属性类型、计数口径、探测行数及业务键集合。SQL 可将计数合并或分开，West 等常量可安全编码或绑定。参数必须归属对应语句。不能靠静态分析判定实际总数或是否真的有并列，亦不校验运行时标注。反例只改消费位置，若先在查询阶段报错则应记录阻塞。sql 为 null 表示整稿拒绝，查询对照见 query_control。

| 义务 | 放行 | 拒绝 | 归因 |
|---|---|---|---|
| 视口总数与已取条数 | [正例](ok-viewport.dari) | [反例](reject-viewport.dari) | 视口有精确总数，各组件取数上限不同，没有统一 fetched_count。 |
| 总数为非空 Int | [正例](ok-viewport-if.dari) | [反例](reject-viewport-if.dari) | 总数须先比较，不能直接充当 Bool。 |
| 视口与榜单的区别 | [正例](ok-viewport-tie.dari) | [反例](reject-viewport-tie.dari) | 视口没有榜单边界并列属性。 |
| 分组总数 | [正例](ok-group-total.dari) | [反例](reject-group-total.dari) | n 是每组的列，不能作为整个视口的总数。 |
| 表结果的 fetched_count | [正例](ok-table-count.dari) | [反例](reject-table-count.dari) | 已取条数为 Int，不可直接作为条件。 |
| 表结果的计数属性 | [正例](ok-table-total.dari) | [反例](reject-table-total.dari) | points 属于每行，不能从整张表直接读标量。 |
| 边界并列标志为 Bool | [正例](ok-tie.dari) | [反例](reject-tie.dari) | 并列标志是 Bool，不能作为数字与零比较。 |
| 元数据不进入投影列 | [正例](ok-tie-column.dari) | [反例](reject-tie-column.dari) | 表级标志不属于行，Table 列只能选择已投影字段。 |
| 可选榜首与解包行 | [正例](ok-optional.dari) | [反例](reject-optional.dari) | 标志归属榜首结果，解包后只有投影列。 |
| 别名保留榜首证据 | [正例](ok-alias.dari) | [反例](reject-alias.dari) | 别名沿用原结果的边界证据，解包行不继承该标志。 |
| 可选行的属性边界 | [正例](ok-optional-count.dari) | [反例](reject-optional-count.dari) | 可选榜首没有表级 fetched_count。 |
| 无探测证据的可选行 | [正例](ok-unique.dari) | [反例](reject-unique.dari) | 业务排序键本身唯一，未签发边界探测证据的可选行不能读取并列标志。 |
| from(depot::BIN as b)
  |> filter(b.aisle == "West")
  |> project({key:b.id, points:b.score, has_boundary_tie:b.aisle})
  |> order_by(desc($.points))
  |> top(3, asc($.key)) | [正例](ok-collision.dari) | [反例](reject-collision.dari) | bin_stock 先按 aisle_txt = West 过滤，输出 bin_key、stock_score，按 stock_score 降序、bin_key 升序。榜单取前三并探测第 4 行，边界比较只用 points；key 只负责稳定次序。将 aisle_txt 作为同名文本列单独输出。 |

unique 的前提是唯一排序未发布边界证据。若编译器改为显式发布常假凭证，应先核对语言契约。collision 刻意让表属性与文本列同名，诊断必须区分两个作用域。
