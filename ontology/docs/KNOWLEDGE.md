# 模型知识契约

模型发布领域知识事实：稳定身份、描述、关系、逻辑类型、值和已声明业务约束。
工具用法、请求语法、检索方法和 Agent 工作流由消费方负责。宿主收集完整图，并可向 Agent 暴露紧凑投影。

## WasmGC RPC 发布与纯数据描述符

IC 通过 `ontology::publication` 从同一准备结果发布模型知识、类型与查询契约。
WasmGC 制品通过模型 RPC 方法提供元数据：

- `knowledge`：返回 `{knowledge, polymorphic_references, abstract_dataset_unions, virtual_subdatasets, relation_paths}`，其中 `knowledge` 为纯数据信封 `{knowledge_contract:"ontology-knowledge-data-v1",data}`
- `contract`：返回公开符号、数据集/成员/关系/类型契约、纯数据 `codec_descriptors` 与行证据目标，供宿主一次性装配本地只读索引与查询检查器

模型侧不嵌入任何 JavaScript 源码字符串。宿主调用 `knowledge` RPC 后，直接在本地 TypeScript 中依据 `data` 构图并生成 `{ graph, vocabulary }`。

最终 graph 使用 `ontology-knowledge-v5` 图结构，含 facts 和 items。vocabulary 每项为 `{key,kind,name,doc,aliases,owner,ownerValue}`，供消费方词汇发现使用。宿主验证词条身份及唯一性，外部展示文件可补充说明和别名。验证错误直接拒绝加载，成功结果按模型及外部展示身份缓存。

## 最终知识事实
每条独立事实为 `{key,value,references,reference_sites}`。独立根为 Dataset、Entity、Type；字段、角色、维度、指标和值域成员作为所属根的内容发布；关系通过顶层描述表交换。references 连接独立根，reference_sites 记录内容中的精确引用位置。
消费方必须校验契约与引用闭合，再从事实派生成员导航、语义链接和反向链接；展示条目不授予查询权限。

Entity 表达独立业务身份，Dataset 表达来源、粒度与时钟。Role 以完整身份映射关联 Dataset 与 Entity。
DimensionGroup／MeasureGroup 和绑定用于模型内部复用，发布时将语义展开到 Dataset 的维度和指标内容。关系保留完整端点信息，由插件生成来源 Dataset 的 peers/by 导航。具体地址以输出 key 为准。

Int、Float、Bool、String 及内置 Option、Array、Dict 不生成类型节点，也就没有其反向链接。
类型字段内联表达，例如 `Array(Option(Dict(types/<业务类型地址>)))`；其中具名业务类型的引用仍保留。
领域 newtype、领域枚举保留节点。Dataset 行记录和 Entity 身份记录内联展开；独立领域记录通过 `@knowledge_policy::independent_type()` 声明。
仅当领域类型显式允许反向导航，且拥有封闭或半封闭的已知成员时，才生成从类型到使用位置的反向连接。
源编码取值清单保存在对应维度的 `canonical_values` 中，不产生具名 Type。领域 enum 的成员编码来自 variant property，同一份声明支撑 transform 与知识发布。

运行期不重跑准备或发现。宿主直接通过 WasmGC `knowledge` / `contract` RPC 获取发布事实，并可从 `<model>.knowledge-items.json` 补充名称和文档。

## 字段与关系的一致性

以下划线开头的私有字段从知识描述符的 `fields` 中移除。它们承载的公开别名、本地化文本和说明归入数据集的 `member_notes`，按成员类别和 ID 关联。维度、度量或关系引用私有字段时，对应的 `field_name`、`from_key` 或 `to_key` 为 `null`。复合粒度含私有字段时，`grain` 整体发布为空数组，避免用部分键推断唯一性。

字段的 `type` 保留业务逻辑类型，`storage_type` 保留物理标量表示，`nullable` 单独描述可空性。具名类型及 Reference 继续参与引用闭合；物理列的 String／Int／Float 不替代业务类型。单位从逻辑类型继承，显式字段单位与类型一致。维度与度量仍独立发布各自的查询能力。

字段角色由完整身份及 Reference 映射、enum 值域和样本声明派生，并合并显式称谓／分类／指标标注。它们提供知识用途，不授予查询权限；完整 Role 的 parts 同时保留，单个复合身份分量不被当作完整身份。

Relation 的 `source_names` 记录来源定义名称，不创建额外的路径或查询符号。canonical 关系的正反向基数、端点、连接键与 guard 保持独立可读；来源追溯与遍历语义分别表达。
