# RFC 0016 统一的符号级知识发布与发现体系

- 状态：草案（已吸收 review-100、双柱架构与一等 `term` 共识）
- 范围：`ontoc` / `onto` 发布契约、`.onto` 唯一真理源、`daric` 期望类型 `term` 绑定，以及消费侧「语义助手（VA）+ 面向 Agent 的 LSP」边界
- 替代关系：逐步替代 RFC 0005 中的 `ontology-knowledge-data-v1` / `v4` / `v5` 链路，并收拢 `dari #8`（RFC 0001）所描述的公开符号发现视图

## 1. 问题与动机

当前内核（`StaticModel` 与 `onto` 证明体系）已经收敛为编译期单一真理源，但外层的知识发布与发现仍保留了多代演进的历史叠层。因为缺乏统一的符号级发布契约，同一份模型被迫跨多层重复序列化、转换与拼接，直接影响了制品体积、概念清晰度与 Agent 发现效率。

基于 `onto_ic/ic.onto`、`generated.telora` 与 `dari_ic.wasm` 的实测盘点显示以下五个根因：

- **重复序列化与六层运行期转换**：在 [generated.telora](../onto_ic/src/generated.telora) 中，`MODEL_STATIC` 仅 `215 KB`，而 `MODEL_CONTRACT`（`447 KB`）、`MODEL_KNOWLEDGE_JSON`（`1,041 KB`）及已空置的 `MODEL_UNION_FIELDS_JSON`（`5 B`）合计接近本体核心的 7 倍；知识图从约 `1,248` 个真实独立词元膨胀至 `3,028` 条事实（仅 `Field` 与 `Dimension` 就双存 `878 × 2`）；消费侧 `dari-model` 与 `dsh-plugin-dari` 共 `31` 个文件、约 `5,301` 行 TS，运行期依次经历 `fetchWasmGcKnowledge`（独立 Worker）→ `data-v1` 展开为 `v5` → 降级拆解为 `v4` 建图 → 删回 `v5` → `point-knowledge` 拍平节点表 → `dari-info-contract` 二次拼接
- **双套坐标系统**：底层知识图沿用 `node-member-uri-v1`（例如 `datasets/SERVER_KPI#measures/cpu_usage`、`types/ic%3A%3AHealthStatus/values/Healthy`），而 DARI 与编译器已统一为公开符号，迫使 [guided-tools.ts](../../dari/packages/dsh/dsh-plugin-dari/src/guided-tools.ts) 维护大量 `URI <-> canonicalTypeIds <-> publicSymbol` 双向翻译，并把两套 ID 同时暴露给 Agent
- **领域知识多处散落且 `term` 被困在 `domain` 里**：中文标签与说明分散在按物理表键控的 `source_catalog.json` 与 `knowledge_term_mappings.json` 中，模型语义重命名后极易脱钩；同时 `ic.onto` 中的 87 个 `domain` 有 38 个只是不同物理表的状态/健康度编码容器，迫使语义概念被复制出 39 份 `*Unknown`、23 份 `*Normal` 并依赖 `shortVariantName` 切前缀还原，发现层还强迫记住 `AlarmSeverity::Critical` 并混杂 `Entity`、`Field`、`TimeRole`、`BusinessLink`、`DimensionGroup`、`MeasureGroup`、`AbstractDataset`、`UnionSet`、`VirtualSubDataset` 等历史名词
- **VA 提示词切词损毁且职责不清**：现行 VA 注入总计 `34.7 KB`（`renderWholeVocabulary` `10.4 KB` / 963 个切碎英文词 + `renderVocabularyHints` `24.3 KB`），不仅把 `cpu_usage` 等语义清晰的 `snake_case` 原词切碎，还存在 `va_vocabulary.traits = 0` 的漏提缺陷；同时禁止 VA 给出数据集、成员与关系建议，迫使主 Agent 额外绕行 `dari_kg_discover` → `dari_kg_info` → `dari_kg_routes`（典型 4 至 5 跳）
- **与 `.onto` 编译期单一真理源脱节**：知识发布仍由独立的 [compile_model.mjs](../scripts/compile_model.mjs)（`1,344` 行 JS）单独拼装，不共享 `ontoc` 静态表，导致 `?Trait`、结构化 impl guard 与预计算继承角色表无法自动同步到发现层

## 2. 顶层架构与设计原则

新体系建立在两条核心支柱之上：

- **`.onto` 是所有领域知识的唯一权威源**：结构、继承、Trait/守卫、角色、枚举、量纲，以及 `zh` / `aliases` / `doc` 全部唯一来源于 `.onto`；外部物理表目录文件退出领域知识发布路径，`domain-defaults.md` 等现场业务口径归入独立手册层并注明来源
- **知识发现分为两半：语义助手（VA）+ 面向 Agent 的 LSP**：
  - **语义助手（VA）**：概率性语义导航，从自然语言问句出发，阅读 `.onto` 编译出的完整不切词骨架，直接给出 `datasets` / `traits` / `members` / `roles` / `terms` 建议与潜在口径歧义
  - **面向 Agent 的 LSP**：确定性静态事实与编译器级服务（符号点读 / hover、精确反查 / references、意图路由 / navigation、基于当前查询上下文的诊断与补全），同时服务主 Agent 与编辑器 LSP，并充当 VA 建议的确定性门禁

各层职责遵循以下不可突破的边界：

> `ontoc` 发布模型事实，证明算子根据输入特征和自身语义推导查询事实，VA 提出语义建议。三者共享符号身份和静态模型知识。发现工具不得通过回看查询语法、历史计划或特定查询形状重建证明。

其余原则如下：

- **单一公开符号坐标**：工具输入、输出与诊断只认 DARI 公开符号（如 `ic::ALL_DEVICES`、`ic::SERVER_KPI.cpu_usage`、`ic::WithFan`、`ic::Critical`）；校验层将局部名解析为完整符号后统一回显可复制的 DARI 名称，错误模块前缀不得靠截取末段纠错
- **全局一等 `term`，局部 `domain`**：`term` 直接作为顶层一等语义公民（如 `ic::Critical`、`ic::Offline`、`ic::PonOlt`），不再躲在 `domain` 后面；`domain` 退回为附着在字段上的局部值域、排序与编码约束（可命名复用，但不拥有 `term`，也不充当全局发现命名空间）
- **双版本标识分离**：执行兼容标识 `contract_id` 与目录内容版本 `catalog_revision` 各自独立计算，互不误导缓存

## 3. `.onto` 权威标注、双版本与 Term 绑定规则

### 3.1 `.onto` 内联标注与独立 `catalog_revision`

为保证所有领域知识唯一来源于 `.onto`，允许在 `dataset`、`subset`、`unionset`、`trait`、`relation` 及成员声明附近内联可选的非语义标注（`domain` 的 `term` 已支持 `zh`）：

```onto
dataset SERVER_KPI from "ServerDeviceKPI"
  zh="服务器性能采样"
  doc="服务器周期性 CPU、内存与功耗采样指标"
  aliases=["服务器指标", "主机 KPI"]
{
  cpu_usage: Percent? from "cpuUsage"
    zh="服务器 CPU 利用率"
    doc="整机周期平均 CPU 使用率";
}
```

- **单源维护**：`zh`、`aliases` 和简短 `doc` 随 `.onto` 声明内联；更长的自然语言说明与文档注释协调，避免同一段文字在注释、`doc` 与外部目录重复维护；确有独立翻译流程时再额外提供按公开符号键控的覆盖文件并检查悬空引用
- **双版本分离**：`contract_id` 仅反映执行、类型与证明语义；`catalog_revision` 由公开目录内容哈希生成。只修改一项中文别名时，`catalog_revision` 与 VA 骨架缓存必须刷新，而 `contract_id`、类型、证明结论及 SQL + bindings 保持完全不变

### 3.2 一等 `term` 与局部 `domain`

在 `.onto` 中，`term` 提升为顶层一等声明，自带 `zh`、`aliases`、`doc` 与可选分类层次 `of`；局部 `domain` 只引用已有的一等 `term` 来描述某类字段的允许取值、局部排序与物理 wire 编码：

```onto
term Critical zh="紧急";
term Major zh="重要";
term Offline zh="离线";
term OfflineSite zh="线下站点";
term PonOlt of PonElement zh="光线路终端";

// domain 是局部值域与编码信息，只引用一等 term，不再拥有或复制它们
domain AlarmSeverity = { Critical, Major, Minor, Warning };
domain FanHealthStatus = { Critical, Fault, Normal, Unknown };
```

该划分同时守住语义严谨性：

- **显式语义身份**：同一个语义概念只声明一个一等 `term`（如 `ic::Critical`、`ic::Offline`）；业务含义确实不同的概念必须在顶层显式声明为不同 `term`（如 `Offline` 与 `OfflineSite`），禁止通过切前缀或中文相同隐式合并
- **局部 `domain` 约束字段兼容性**：多个局部 `domain` 可以共同引用同一个一等 `term`（不同物理列也可把不同 wire 码映射到同一 `term`），但字段与字段比较仍受局部 `domain` 兼容策略约束，不能仅因共用 `Critical` 就允许把告警级别与风扇健康度直接比较
- **收敛现有 `ic.onto`**：当前 `690` 条 `domain` 内枚举去前缀后对应 `513` 个候选名称；迁移时将真正同义的重复 `*Normal`、`*Unknown` 收敛为一等 `term`，将语义有别的项显式命名，逐步退场 `shortVariantName` 切前缀启发式

### 3.3 `daric` 按局部值域绑定一等 `term`

现有 [query_bind.telora](../daric/src/query_bind.telora) 中的 `resolve_enum_bare_term` 从 `slot_field_id` 查询底层枚举映射，在 Trait `using` 转换、常量映射或派生表达式后可能与结果类型不一致。后续改为统一的“按局部期望值域解析 `term`”函数：

- **字段与 `term` 比较**：`==`、`!=`、`in` 列表与 `case_when` 分支均传入局部推导出的期望值域，校验 `term ∈ allowed_terms(expected_type)`（覆盖物理字段、`using` 转换、常量映射与派生表达式），不再依赖 `slot_field_id`
- **字段与字段比较**：仍按局部 `domain` / 类型兼容策略校验，共用一等 `term` 不自动赋予跨域列比较资格
- **匹配与诊断**：优先匹配一等 `term`（`Critical` 或 `ic::Critical`）；没有期望值域时不得按目录顺序猜测；未命中时报告目标允许的 `term` 列表
- **向后兼容**：过渡期 `ic::AlarmSeverity::Critical` 仍按“该局部值域内的成员 `term`”解析并校验归属（误用 `ic::FanHealthStatus::Critical` 到告警级别字段必须拒绝），现有 237 题参考卷零破坏

## 4. 统一发布契约 `ontology-catalog-v1`

由 `ontoc` 直接复用已解析的实现、继承、守卫、映射与角色表，发布单一紧凑的 `ontology-catalog-v1` JSON，替代旧的 `MODEL_KNOWLEDGE_JSON` 与空置的 `MODEL_UNION_FIELDS_JSON`。

### 4.1 条件性能力与 Trait 实现细分

单一扁平 `policy` 列表容易掩盖联合臂与守卫差异，因此将“可获得性”与“操作能力”拆成两个维度：

| 维度 | 回答的问题 | 取值 |
| --- | --- | --- |
| **字段可获得性** | 从当前主体经何种步骤可取得该值 | `direct` / `required_narrow` / `optional_narrow` / `partial` |
| **操作能力** | 在声明范围内可否过滤、分组、排序或归约 | `always` / `conditional`（附条件来源）/ `never`；缺失信息显式标注，不等同 `never` |

- `always` 仅承诺声明范围内的静态授权，仍须满足当前查询的粒度、连接与贡献等证明义务
- 指标继续保留 `explicit`、`forbidden`、`derived` 与 `undeclared` 等授权来源信息
- `traits[T].optional` 仅表达声明层面支持；对具体主体区分无条件实现、带守卫实现、部分子集实现与无实现，并明确 `narrow(?T)` 保留行且可能产生空值，字段非空不能充当实现成立的通用证据

### 4.2 顶层表与紧凑结构

| 顶层表 | 主键 | 核心内容 |
| --- | --- | --- |
| `datasets` | 公开符号（如 `ic::CURRENT_ALARM`） | `kind`（`table` / `subset` / `unionset`）、`parent` / `members`、`keys`、`time_fields`、`traits`、`roles`、成员（含类型、局部允许的 `terms` 与可选 `domain` 引用、单位、可获得性、操作能力及授权来源）、`zh` / `doc` / `aliases` |
| `traits` | 公开符号（如 `ic::WithFan`） | 字段签名（含局部 `terms`）、`optional`、按实现者细分的守卫/映射状态、`zh` / `doc` / `aliases` |
| `roles` | `(from, role, to)` | 预计算角色与继承边，含方向、`reverse`、`card`、守卫、所需窄化与 `unionset` 分支覆盖缺口（区分 `mapped` / `absent` / `unmodeled`） |
| `terms` | 一等 `term` 公开符号（如 `ic::Critical`） | 自身 `zh` / `aliases` / `doc`、可选 `parent` 与反向引用 `used_by`（支持 `dataset.field` 与 `trait.field` 及局部 `domain` 名，避免被迫展开所有物理实现） |
| `units` | 单位短名（如 `MB`） | 所属量纲 `quantity`、底层标量 `base` 与 `convertible_to` |

紧凑结构示意如下（默认隐藏仅用于 SQL lowering 的物理表列与 wire 编码）：

```json
{
  "catalog_contract": "ontology-catalog-v1",
  "namespace": "ic",
  "contract_id": "<exec_contract_id>",
  "catalog_revision": "<catalog_content_sha12>",
  "datasets": {
    "ic::CURRENT_ALARM": {
      "kind": "table",
      "keys": ["alarm_sequence_number"],
      "time_fields": ["occurred_at"],
      "traits": [],
      "roles": ["main_device", "referenced_site"],
      "zh": "当前告警",
      "fields": {
        "severity": {
          "kind": "dim",
          "domain": "ic::AlarmSeverity",
          "terms": ["ic::Critical", "ic::Major", "ic::Minor", "ic::Warning"],
          "availability": "direct",
          "caps": { "filter": "always", "group": "always", "sort": "always" },
          "zh": "告警级别"
        }
      }
    }
  },
  "traits": {
    "ic::WithFan": {
      "optional": true,
      "fields": { "fan_health": { "domain": "ic::FanHealthStatus", "terms": ["ic::Critical", "ic::Fault", "ic::Normal", "ic::Unknown"], "nullable": true } },
      "impls": [{ "dataset": "ic::SERVER_DEVICE", "kind": "guarded", "guard": "has_fan == true" }],
      "zh": "风扇组件能力"
    }
  },
  "roles": [
    {
      "from": "ic::ALL_DEVICES",
      "role": "main_alarms",
      "to": "ic::CURRENT_ALARM",
      "direction": "forward",
      "reverse": "main_device",
      "card": "0..*",
      "coverage": { "mapped": ["ic::NETWORK_DEVICE", "ic::SERVER_DEVICE"], "absent": [], "unmodeled": [] }
    }
  ],
  "terms": {
    "ic::Critical": {
      "zh": "紧急",
      "used_by": [
        { "dataset": "ic::CURRENT_ALARM", "field": "severity", "domain": "ic::AlarmSeverity" },
        { "trait": "ic::WithFan", "field": "fan_health", "domain": "ic::FanHealthStatus" }
      ]
    }
  },
  "units": [
    { "name": "MB", "quantity": "ByteSize", "base": "Float", "convertible_to": ["KB", "GB", "TB"] }
  ]
}
```

### 4.3 `ontology/model` RPC 演进

- 新增 `catalog` 方法：返回 `ontology-catalog-v1`
- 废弃 `knowledge` 与 `union_fields` 方法（过渡期保留只读兼容）
- 暂保留 `contract` 供现有 [telora-model.ts](../../dari/packages/dari-model/src/telora-model.ts) 消费；待阶段三逐项清点并迁移 `quantity_units`、`types`、`datasets`、`cast_targets`、`relations`、`identity_lifts` 的全部消费者及等价断言后，再裁剪其中的重复目录内容

## 5. 双柱消费架构：语义助手（VA）+ 面向 Agent 的 LSP

### 5.1 语义助手（VA）

VA 在完整不切词骨架上运行，直接输出面向模型原语的结构化建议。在当前 `ic.onto` 规模下，骨架体量估算反而低于现行 `34.7 KB` 的切词提示（字节数仅反映传输规模，实际 token 与缓存收益在阶段二实测）：

| 骨架分区 | 内容规模 | 字符体量 | 说明 |
| --- | --- | ---: | --- |
| `datasets` + `members` | `51` 集合 / `878` 成员（保留 `snake_case`，`*` 标记度量） | `13.1 KB` | 标出 subset 父子关系 |
| `unionsets` | `13` 个联合集合及成员列表 | `0.8 KB` | 例如 `ALL_DEVICES` |
| `traits` + `impls` | `13` 个 Trait、字段签名及实现者（补齐现网 `0` 漏提） | `1.2 KB` | 标注实现状态与 `?Trait` |
| `roles` | 按主体分组的 `211` 条有向 `role->TARGET` | `6.5 KB` | 保留 `snake_case` 角色原词 |
| `terms` | 约 `513` 个一等 `term` + 中文（无 87 个 `domain` 壳） | `9.9 KB` | 例如 `Critical(紧急)`、`Offline(离线)` |
| `units` | `29` 个内置量纲单位 | `0.4 KB` | 例如 `MB`、`Percent`、`Watts` |
| **合计** | 完整语义与拓扑骨架 | `~31.8 KB` | 稳定排序并按版本键控缓存 |

- **缓存与拆分阈值**：骨架按 `catalog_revision` 稳定排序，缓存键包含模型身份、`catalog_revision`、语言与渲染模板版本；未来大模型拆分阈值优先按实际 token 预算确定，数据集数量仅作粗略参考
- **符号解析规则**：允许 VA 在明确 `namespace` 的骨架内输出局部名，由 LSP 校验层先解析为完整公开符号再核验归属；对外回显统一使用可复制的 DARI 名称，错误模块前缀直接拒绝，不得截取末段纠错
- **冲突不静默改写**：若 VA 给出的字段与 `term` 不匹配，保留冲突原因，并将 `catalog.terms` 反查命中列为独立候选（显式标明来自目录反查），避免把错误建议静默改写成看似权威的结论；歧义较多时按问题已有主体分组限流并支持展开

VA 的可靠性拆为三层分别验收：

| 层次 | 检查内容 | 验收方式 |
| --- | --- | --- |
| **符号真实性** | 存在、命名空间正确、版本一致 | 对虚构名、过期符号与错误前缀 100% 确定性拒绝 |
| **结构合法性** | 成员归属、角色方向、字段与 `term` 兼容 | 注入单项存在但组合错误的建议并要求 100% 拦截 |
| **语义相关性** | 是否贴合问题对象、时间范围、指标与业务口径 | 带人工标注的参考卷、中文口语改写及歧义/无解题评测 |

### 5.2 面向 Agent 的 LSP（与编辑器 LSP 同源）

LSP 层同时承载主 Agent 的确定性工具面与编辑器 LSP 的符号服务；涉及“当前查询特征下某个操作能否成立”时仍交由编译器权威回答，插件绝不维护第二套证明算法：

| 工具 | 首要输出 | 必须守住的边界 |
| --- | --- | --- |
| `dari_discover` | 少量可复制公开符号、推荐依据、必要条件与歧义（经 VA + LSP 校验注水） | 明确区分 VA 推荐与目录反查补充，保留冲突原因 |
| `dari_inspect` | 批量声明详情（hover / references），支持直接点读 `dataset`、`trait` 或一等 `term`（如 `ic::Critical`），内联展示允许的 `terms`、能力来源、Trait 与角色覆盖 | 保留完整身份，默认隐藏物理表列与 wire 编码 |
| `dari_routes` | 有方向的候选路径，每跳含起点、角色、目标、方向、基数、守卫、覆盖缺口与所需窄化；整条路径标出潜在扇出、目标身份要求与待证明贡献条件 | 不提前承诺指标可聚合；计数意图优先低重复风险再比跳数；负向存在性显式区分 `unmodeled` 与 `absent` |
| `dari_help` | 独立保留，承载语言语法、操作范例、FAQ 与 `domain-defaults.md` 业务默认口径 | 注明口径来源，模型事实仍由 `catalog` 提供 |

## 6. 实施顺序与分期路径

1. **阶段零（独立小模型契约基线）**：先建独立小模型，覆盖两个局部 `domain` 共用同一一等 `term`、语义有别的独立顶层 `term`、不同权限联合臂、带守卫可选实现、`using` 转换与方向相反的角色；手写期望目录与拒绝原因，避免发布器和校验器共用同一错误假设
2. **阶段一（`lab-ontology` 一等 `term` 与编译发布 + `daric` 绑定）**：在 `ontoc` 实现顶层 `term`、局部 `domain` 引用、`.onto` 内联标注与 `ontology-catalog-v1` 发布（含独立 `catalog_revision`）；在 `daric` 落地按局部期望值域解析 `term` 的共享函数及 5 类最小反例与声明顺序不变性测试；验证声明到目录无遗漏、目录到声明无虚构，暂保留旧 `knowledge` 入口与 `Domain::Term` 兼容
3. **阶段二（`dari-model` 旁路实现 VA + Agent-LSP 与评测）**：实现轻量 `Catalog` 加载器、完整骨架 VA 提示词与确定性校验/注水器；在 237 题参考卷、中文口语改写、歧义题及无解题上评测（允许多条等价路径），记录首/续轮 token、延迟、缓存命中率、正确推荐、保留歧义、错误推荐与漏推荐
4. **阶段三（切换、对齐编辑器 LSP 与清理）**：切换插件与编辑器 LSP 至统一内核；逐项迁完 `telora-model.ts` 对 `MODEL_CONTRACT` 的消费者与等价断言后，再裁剪 `MODEL_CONTRACT` 并清理 `MODEL_KNOWLEDGE_JSON`、`MODEL_UNION_FIELDS_JSON`、`node-member-uri-v1`、`owned-knowledge`、`programmed-knowledge`、`published-knowledge`、`dari_kg_discover`、`dari_kg_search` 与 `ENABLE_KNOWLEDGE_SEARCH`

## 7. 验收门槛与观测指标

硬性正确性门槛：

- **SSOT 双向一致**：`catalog` 相对 `.onto` / `StaticModel` / `daric` 无遗漏、无虚构，覆盖继承、覆盖、空值映射与角色方向
- **`term` 绑定与局部 `domain` 回归**：覆盖跨局部 `domain` 共用一等 `term`（各字段分别合法、但跨域字段直比拒绝）、独立顶层 `term` 互不混淆、`using` 前后名称不同、常量字段无源 `fid`、兼容写法 `Domain::Term` 与跨域误用 `OtherDomain::Term` 拒绝，且交换声明顺序后结果或歧义诊断一致
- **双版本隔离**：只修改一项中文别名时，`catalog_revision` 与发现结果刷新，而 `contract_id`、类型、证明结论及 SQL + bindings 完全不变
- **VA 校验与路由边界**：符号真实性与结构合法性错误样本 100% 拦截，字段/term 冲突不静默改写；`dari_routes` 正确区分 `mapped` / `absent` / `unmodeled` 并标注扇出与贡献风险

观测目标（用于对比收益，不替代正确性门槛）：

- 制品体积（预计减少 `0.8` 至 `1.0 MiB`）、知识发现 TS 代码规模（参考目标 `<= 1,200` 行）
- 典型问数从发现到写稿的调用次数、冷启动、热态 P90 与 Worker 数量
- 稳定 RSS（与 `488.5 MiB` 既有基线对比时，须确认两端加载相同的发现工具与会话缓存）
