# RFC 0016 统一的符号级知识发布与发现体系

- 状态：草案（已吸收 review-100、双柱架构、一等字面量 `term` 与列绑定 `domain` 共识）
- 范围：`ontoc` / `onto` 发布契约、`.onto` 唯一真理源、`daric` 期望类型 `term` 绑定，以及消费侧「语义助手（VA）+ 面向 Agent 的 LSP」边界
- 替代关系：逐步替代 RFC 0005 中的 `ontology-knowledge-data-v1` / `v4` / `v5` 链路，并收拢 `dari #8`（RFC 0001）所描述的公开符号发现视图
- 关联：源语言与对外精简视图语法统一遵循 [RFC 0017](0017-onto-surface-language-and-semantics.md)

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

- **单一公开符号坐标**：工具输入、输出与诊断只认 DARI 公开符号（如 `ic::ALL_DEVICES`、`ic::SERVER_KPI.cpu_usage`、`ic::WithFan`、`ic::Critical`、`ic::Online`）；校验层将局部名解析为完整符号后统一回显可复制的 DARI 名称，错误模块前缀不得靠截取末段纠错
- **`term` 与 `domain` 职责正交**：`term` 是全局一等、纯语义的字面量类型与并集（`term Fault;`、`term Normal;`、`term Online = Fault | Normal;`），不碰 `codec`；`domain` 是绑定在列声明上的局部值域契约，通过引用已有的一等 `term` 确定该列的合法集合范围、局部排序 `ordered`、默认 `codec`（列上可用 `using` 覆盖）以及跨列互比的 nominal 身份，不再“拥有”或复制 `term`，也不进入 VA 发现词表
- **双版本标识分离**：执行兼容标识 `contract_id` 与目录内容版本 `catalog_revision` 各自独立计算，互不误导缓存

## 3. `.onto` 权威标注、双版本与 Term 绑定规则

### 3.1 `.onto` 内联标注与独立 `catalog_revision`

为保证所有领域知识唯一来源于 `.onto`，允许在 `dataset`、`trait`、`relation`、`term` 及成员声明前通过 `@zh`、`@doc`、`@aliases` 注解内联可选的非语义标注（语法与 [RFC 0017](0017-onto-surface-language-and-semantics.md) 一致）：

```onto
@zh("服务器性能采样")
@doc("服务器周期性 CPU、内存与功耗采样指标")
@aliases("服务器指标", "主机 KPI")
dataset SERVER_KPI = table "ServerDeviceKPI" {
    @zh("服务器 CPU 利用率")
    @doc("整机周期平均 CPU 使用率")
    @filter @orderable @allow(mean, max)
    measure cpu_usage: Percent? from "cpuUsage";
};
```

- **单源维护**：`zh`、`aliases` 和简短 `doc` 随 `.onto` 声明内联；更长的自然语言说明与文档注释协调，避免同一段文字在注释、`doc` 与外部目录重复维护；确有独立翻译流程时再额外提供按公开符号键控的覆盖文件并检查悬空引用
- **双版本分离**：`contract_id` 仅反映执行、类型与证明语义；`catalog_revision` 由公开目录内容哈希生成。只修改一项中文别名时，`catalog_revision` 与 VA 骨架缓存必须刷新，而 `contract_id`、类型、证明结论及 SQL + bindings 保持完全不变

### 3.2 一等字面量 `term` 与列绑定 `domain`

在 `.onto` 中，纯语义的 `term` 与列上的值域/编码契约 `domain` 拆为两个正交层次：

```onto
// 1. term：全局一等、纯语义、零解释（无 codec 与 ordered）
@zh("紧急") @aliases("严重", "P1") term Critical;
@zh("警告") term Warning;
@zh("正常") term Normal;
@zh("故障") term Fault;
@zh("未知") term Unknown;
@zh("离线") term Offline;
@zh("线下站点") term OfflineSite;
@zh("光线路终端节点") term OltNode;
@zh("光网络单元节点") term OnuNode;

@zh("在线可用") term Online = Fault | Normal;
@zh("接入节点") term AccessNode = OltNode | OnuNode;

// 2. domain：局部值域契约，只引用已有的一等 term，绑定在列声明上
domain AlertLevel = Critical | Warning | Normal ordered {
    codec Text { Critical = "P1"; Warning = "P2"; Normal = "OK"; }
}

domain FanHealth = Critical | Fault | Normal | Unknown {
    codec Integer { Critical = 3; Fault = 2; Normal = 1; otherwise Unknown; }
}

dataset ALERT = table "tbl_alert" {
    @filter @orderable @dimension
    level: AlertLevel from "severity";
    @filter @dimension
    status: Online | Offline from "status" using StatusWire;
};
```

该划分同时守住语义严谨性与工程可落地性：

- **显式语义身份**：同一个语义概念只声明一个原子 `term`（如 `ic::Critical`、`ic::Offline`）；业务含义确实不同的概念必须在顶层显式声明为不同 `term`（如 `Offline` 与 `OfflineSite`），禁止通过切前缀或中文相同隐式合并
- **`domain` 不再拥有 `term`**：全局 `term`（原子与并集）均不携带 `codec` 与 `ordered`；`domain` 只引用已有的一等 `term`，负责列的合法集合范围、局部 `ordered`（顺序即声明序，不污染全局原子 `term`）、默认 `codec`（列上可用 `using` 覆盖）与跨列互比的 nominal 身份；单列一次性值域也可直接在字段上声明匿名局部值域（不参与跨列 `==` 直比）
- **收敛现有 `ic.onto`**：当前 `690` 条 `domain` 内枚举迁移为原子 `term` 与具名并集 `term`，同时 `domain` 退化为引用关系；语义确实同义的重复 `*Normal`、`*Unknown` 收敛，语义有别的显式命名，逐步退场 `shortVariantName` 切前缀启发式

### 3.3 `daric` 表达式物化与字段类型匹配

现有 [query_bind.telora](../daric/src/query_bind.telora) 中的 `resolve_enum_bare_term` 从 `slot_field_id` 查询底层枚举映射，在 Trait `using` 转换、常量映射或派生表达式后可能与结果类型不一致。后续统一采用“**字段持绑定 `domain`、立即数按期望 `domain` 物化**”规则：

- **字段与字段比较（`e1 == e2`）**：必须绑定同一具名 `domain`（nominal）；例如 `ALERT.level: AlertLevel` 与 `SITE.state: SiteState` 即使都包含 `Normal`，仍拒绝直接比较
- **并集 `term` 运算符边界（`is` 与 `==`）**：原子 `term` 使用 `==` / `in`（`e == Fault`、`e in [Fault, Normal]`）；语义并集 `term` 必须使用 `is`（`e is Online`，编译期展开为 `e in [Fault, Normal]`），并拒绝 `e == Online`，避免把语义并集误解为存储的单个原子值
- **立即数物化与严格子集检查（`L <: E`）**：表达式中的原子或并集 `term` 立即数作为字面量类型 `L`，向与之比较的期望 `domain` `E` 物化（覆盖 `e == Critical`、`e in [Critical, Warning]`、`e is Online`、`case_when` 分支、Trait 常量 `= Normal`）；当且仅当 `L <: E` 时合法，并继承 `E` 的类型身份与该列绑定的 `codec`（统一覆盖物理字段、`using` 转换、常量映射与派生表达式，不再依赖 `slot_field_id`）；缺少成员时编译期直接拒绝（不做隐式求交放行）
- **无解与歧义诊断**：没有期望 `domain` 时不得按目录顺序猜测；`L </: E` 时报告目标 `domain`、允许的 `term` 并集及缺失成员
- **向后兼容**：过渡期兼容旧 `domain X { term ... }` 与 `ic::AlertLevel::Critical` 写法，并校验归属（误用 `ic::FanHealth::Critical` 到 `AlertLevel` 字段必须拒绝），现有 237 题参考卷零破坏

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
| `datasets` | 公开符号（如 `ic::CURRENT_ALARM`） | `kind`（`table` / `subset` / `unionset`）、`parent` / `members`、`keys`、`time_fields`、`traits`、`roles`、成员（含绑定的局部 `domain`、展开后的允许原子 `terms` 与局部 `ordered`、单位、可获得性、操作能力及授权来源）、`zh` / `doc` / `aliases` |
| `traits` | 公开符号（如 `ic::WithFan`） | 字段签名（含绑定的局部 `domain` 与允许 `terms`）、`optional`、按实现者细分的守卫/映射状态、`zh` / `doc` / `aliases` |
| `roles` | `(from, role, to)` | 预计算角色与继承边，含方向、`reverse`、`card`、守卫、所需窄化与 `unionset` 分支覆盖缺口（区分 `mapped` / `absent` / `unmodeled`） |
| `terms` | 原子或纯语义并集 `term` 公开符号（如 `ic::Critical`、`ic::Online`） | `kind`（`atom` / `union`）、自身 `zh` / `aliases` / `doc`、`member_of`（原子所属并集）或 `members`（并集定义），以及反向引用 `used_by`（支持 `dataset.field` 与 `trait.field`） |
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
          "ordered": true,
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
      "fields": { "fan_health": { "domain": "ic::FanHealthStatus", "terms": ["ic::Critical", "ic::Fault", "ic::Normal", "ic::Unknown"], "ordered": false, "nullable": true } },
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
      "kind": "atom",
      "zh": "紧急",
      "member_of": ["ic::AlarmSeverity", "ic::FanHealthStatus"],
      "used_by": [
        { "dataset": "ic::CURRENT_ALARM", "field": "severity" },
        { "trait": "ic::WithFan", "field": "fan_health" }
      ]
    },
    "ic::Online": {
      "kind": "union",
      "zh": "在线可用",
      "members": ["ic::Fault", "ic::Normal"],
      "used_by": []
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

`dari_inspect` 与编辑器 LSP Hover 共享同一个轻量的 **`ontology-catalog-v1` → 精简 `.onto` 片段**渲染器（语法与 [RFC 0017](0017-onto-surface-language-and-semantics.md) 同构）：省略物理表列（`from "..."`）、`_` 私有字段、`codec` / wire 编码与原始 SQL，把可查询集合统一表达为 `dataset`，把导航角色内联写成 `role`（使用后缀基数 `T` / `T?` / `T*` / `T+`），把局部值域直接展开为一等 `term` 的并集：

```onto
dataset ALL_NODES = unionset(ROUTER, SENSOR) {
    // support traits BaseNode, ?WithFan;
    role site: SITE;          // mapped: ROUTER, SENSOR
    role uplink_site: SITE?;  // mapped: ROUTER | absent: SENSOR
    role alerts: ALERT*;      // mapped: ROUTER | unmodeled: SENSOR

    @filter @orderable @dimension id: Text;
    @filter @dimension site_id: Text;
    @filter @dimension region: Text; // conditional[ROUTER]
    @filter @dimension status: Normal | Offline;

    grain(id);
};

trait WithFan {
    // optional; impl: ROUTER (where flag == Active) | SENSOR (unimplemented)
    @filter fan_health: (Critical | Fault | Normal | Unknown)?;
    @filter fan_tier: Critical | Warning | Normal;
};

@zh("紧急") @aliases("严重", "P1") term Critical;
// used_by: ALERT.level, WithFan.fan_health, WithFan.fan_tier

@zh("在线可用") term Online = Fault | Normal;
```

折叠规则：成员数 `<= 10` 的值域直接内联展开（如 `status: Normal | Offline;`）；超过 10 个原子 `term` 时保留具名折叠（如 `manufacturer: Manufacturer; // 118 terms`）或折叠前 6 项加总数，并隐藏 `codec` 与物理列，避免撑爆单张 `dataset` 卡片。传输层仍保持结构化 `ontology-catalog-v1` JSON，供 VA 骨架、门禁校验、`dari_routes` 与 LSP 补全消费。

## 6. 实施顺序与分期路径

1. **阶段零（独立小模型契约基线）**：先建独立小模型，覆盖原子与纯语义并集 `term`（`Online = Fault | Normal`）、绑定不同局部 `domain` 但共用同一原子 `term` 的字段、语义有别的独立原子 `term`、不同权限联合臂、带守卫可选实现、`using` 转换与方向相反的角色；手写期望目录与拒绝原因，避免发布器和校验器共用同一错误假设
2. **阶段一（`lab-ontology` 一等 `term` + 列绑定 `domain` 发布与 `daric` 物化绑定）**：在 `ontoc` 实现原子/并集 `term`、引用一等 `term` 的 `domain`、`.onto` 内联标注与 `ontology-catalog-v1` 发布（含独立 `catalog_revision`）；在 `daric` 落地立即数物化（`L <: E`）与同具名 `domain` 字段直比规则、最小反例及声明顺序不变性测试；验证声明到目录无遗漏、目录到声明无虚构，暂保留旧 `knowledge` 入口与旧 `domain X { term ... }` / `Domain::Term` 兼容
3. **阶段二（`dari-model` 旁路实现 VA + Agent-LSP 与评测）**：实现轻量 `Catalog` 加载器、完整骨架 VA 提示词与确定性校验/注水器；在 237 题参考卷、中文口语改写、歧义题及无解题上评测（允许多条等价路径），记录首/续轮 token、延迟、缓存命中率、正确推荐、保留歧义、错误推荐与漏推荐
4. **阶段三（切换、对齐编辑器 LSP 与清理）**：切换插件与编辑器 LSP 至统一内核；逐项迁完 `telora-model.ts` 对 `MODEL_CONTRACT` 的消费者与等价断言后，再裁剪 `MODEL_CONTRACT` 并清理 `MODEL_KNOWLEDGE_JSON`、`MODEL_UNION_FIELDS_JSON`、`node-member-uri-v1`、`owned-knowledge`、`programmed-knowledge`、`published-knowledge`、`dari_kg_discover`、`dari_kg_search` 与 `ENABLE_KNOWLEDGE_SEARCH`

## 7. 验收门槛与观测指标

硬性正确性门槛：

- **SSOT 双向一致**：`catalog` 相对 `.onto` / `StaticModel` / `daric` 无遗漏、无虚构，覆盖继承、覆盖、空值映射与角色方向
- **`term` 物化与 `domain` 边界回归**：覆盖原子 `term` 与纯语义并集 `term` 向期望 `domain` 物化（`L <: E` 放行、`L </: E` 拒绝）、共用原子 `term` 的不同 `domain` 字段直比拒绝、独立原子 `term` 互不混淆、`using` 前后名称不同、常量字段无源 `fid`、兼容写法 `Domain::Term` 与跨域误用 `OtherDomain::Term` 拒绝，且交换声明顺序后结果或歧义诊断一致
- **双版本隔离**：只修改一项中文别名时，`catalog_revision` 与发现结果刷新，而 `contract_id`、类型、证明结论及 SQL + bindings 完全不变
- **VA 校验与路由边界**：符号真实性与结构合法性错误样本 100% 拦截，字段/term 冲突不静默改写；`dari_routes` 正确区分 `mapped` / `absent` / `unmodeled` 并标注扇出与贡献风险

观测目标（用于对比收益，不替代正确性门槛）：

- 制品体积（预计减少 `0.8` 至 `1.0 MiB`）、知识发现 TS 代码规模（参考目标 `<= 1,200` 行）
- 典型问数从发现到写稿的调用次数、冷启动、热态 P90 与 Worker 数量
- 稳定 RSS（与 `488.5 MiB` 既有基线对比时，须确认两端加载相同的发现工具与会话缓存）
