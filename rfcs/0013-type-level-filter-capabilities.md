# RFC 0013：类型级筛选能力声明与字段暴露策略

- 状态：设计草案
- 跟踪：[#182](https://github.com/hh9527/lab-ontology/issues/182)
- 关联：[#176](https://github.com/hh9527/lab-ontology/issues/176)、PR [#181](https://github.com/hh9527/lab-ontology/pull/181)
- 范围：ontology/src/quantity.telora、ontology/src/scalars.telora、ontology/src/groups.telora、icloud_model 业务类型与字段声明、对应测试与文档

## 动机

PR [#181](https://github.com/hh9527/lab-ontology/pull/181)（[#176](https://github.com/hh9527/lab-ontology/issues/176)）将字段筛选能力收口为五档能力类 `FilterCapability`（`None`、`Equality`、`Comparable`、`TextSearch`、`Ipv4Subnet`），并确立未标注视图属性的字段默认采用 `None`（Default Deny）。但该方案中，字段视图（`@g::view`、`@g::field_view`、`@g::exact`、`@g::numeric`、`@g::search`、`@g::epoch_millis`）与 `g::dimension_group` 仍需在每个绑定点重复声明类型自身已经决定的能力类。

这种重复声明带来两个问题：

1. 类型内在语义被拆散在两处：`quantity::Calculations` 声明在类型上，而 `FilterCapability` 重复声明在字段和维度组上，增加模型维护成本并存在声明漂移风险
2. 缺乏类型级单一事实来源（SSOT）：业务类型无法在定义处收紧自身的默认筛选能力，字段侧也缺少只表达“是否暴露／是否收紧为等值”的轻量策略原语

本 RFC 将内在筛选能力上收到类型层，使 `quantity::Calculations` 与 `FilterCapability` 共享类型级单一事实来源；字段与 Dataset 视图仅通过 `FilterExposure`（`None`、`Inherit`、`Equality`）声明查询暴露策略与投影权限。

## 类型级属性语法与推导规则

### `@quantity::filter_capability(FilterCapability)`

`ontology/src/quantity.telora` 定义类型属性 `FilterCapability` 与 `@quantity::filter_capability(FilterCapability)`（模块内别名 `@filter_capability(...)`），用于在类型定义处显式收紧内在筛选能力。校验规则如下：

- 单次声明：每个类型至多声明一次 `@quantity::filter_capability`，重复声明在准备期失败
- 只紧不松：显式声明的能力不得超出该类型的基准推导能力；对于 `newtype`，显式声明不得超出内层类型的推导能力
- 与 `quantity::Calculations` 一致：当类型（含继承自内层类型的 `newtype`）存在 `quantity::calculation_policy` 时，声明 `FilterCapability::Comparable` 必须同时包含 `Calculation::Compare`；缺少 `Compare` 时声明 `Comparable` 在准备期失败

### 内置标量类型声明

`ontology/src/scalars.telora` 为内置逻辑标量声明类型级筛选能力：

| 类型 | 物理表示 | 声明的 `FilterCapability` |
| --- | --- | --- |
| `Ipv4` | `String` | `Ipv4Subnet` |
| `EpochMillis` | `Int` | `Comparable` |
| `DateTimeUtc` | `String` | `Comparable` |
| `Date` | `String` | `Comparable` |
| `DateTime` | `String` | `Comparable` |
| `DateTimeTz` | `String` | `Equality` |
| `TimeZone` | `String` | `Equality` |

### `quantity::filter_capability_of` 基准推导规则

`quantity::filter_capability_of(ty)` 统一解析类型（含解包 `Ref` 与字段侧 `Option(T)`）的内在筛选能力：

| 类型类别 | 默认推导能力 | 补充约束与说明 |
| --- | --- | --- |
| `@s::entity_by` 与 `s::Reference` | `Equality`（复合 `struct` 身份为 `None`） | 单标量或单 `newtype` 身份默认支持等值比较；底层为多分量复合 `struct` 时推导为 `None` |
| `Int`、`Float` | `Comparable` | 若存在 `quantity::calculation_policy` 且不含 `Calculation::Compare`，自动收紧为 `Equality` |
| `Bool` 与 unit `enum` | `Equality` | unit `enum` 指全部 variant 均无 payload 的枚举 |
| 裸 `String` | `TextSearch` | `ontology/src/quantity.telora` 中的 `Text*` 量纲类型显式收紧为 `Equality` |
| 带 payload 的 `enum` 与复合 `struct` | `None` | 不包含字段级 `Option(T)` 外层可空包装解包后的内层 `T` |
| `newtype` | 继承内层类型能力 | 缺少 `Calculation::Compare` 时收紧为 `Equality`；若存在 `@quantity::filter_capability` 则按显式声明进一步收紧 |

说明：`ontology/src/quantity.telora` 中显式收紧为 `Equality` 的 `Text*` 量纲类型包括 `TextDegreesCelsius`、`TextMegabytes`、`TextDays`、`TextPercent`、`TextMegabitsPerSecond` 与 `TextGigabitsPerSecond`。

## 字段与 Dataset 暴露策略 API

### `FilterExposure` 与默认拒绝

`ontology/src/groups.telora` 引入字段与维度组的暴露策略枚举：

```telora
type FilterExposure = enum {
    None,
    Inherit,
    Equality
};
```

- `None`：仅允许投影，解析为 `FilterCapability::None`
- `Inherit`：直接继承 `quantity::filter_capability_of(value)` 或所属 `DimensionGroup` 的筛选能力上限
- `Equality`：将筛选能力收紧为 `FilterCapability::Equality`；若类型或所属组自身能力为 `None`，请求 `Equality` 在准备期失败

未标注任何视图属性的字段保持 Default Deny（既不开放投影也不开放筛选，等价于 `FilterCapability::None`）。

### 暴露与模板绑定接口

`ontology/src/groups.telora` 提供以下字段标注与模板绑定接口：

| 接口 | 含义 |
| --- | --- |
| `@g::expose(id, projectable, exposure)` | 按类型能力与 `FilterExposure` 发布字段维度并显式指定投影权限 |
| `@g::filterable(id)` | 发布可投影并继承类型筛选能力的字段维度，等价于 `@g::expose(id, True, g::FilterExposure::Inherit)` |
| `@g::filterable_field` | 沿用字段名发布可投影并继承类型筛选能力的字段维度 |
| `@g::project_only(id)` | 发布仅投影维度，等价于 `@g::expose(id, True, g::FilterExposure::None)` |
| `@g::filter_only(id)` | 发布仅筛选维度，等价于 `@g::expose(id, False, g::FilterExposure::Inherit)` |
| `g::dimension_group_from(id, value, projectable, exposure)` | 从 `value` 的类型级能力与 `FilterExposure` 派生共享 `DimensionGroup(Value)` |
| `@g::group_view(group, id, projectable, exposure)` | 将字段绑定到 `DimensionGroup`，支持 `Inherit` 或收紧为 `Equality`／`None` 与投影收紧 |

### 兼容辅助接口的上限约束

`@g::view`、`@g::exact`、`@g::exact_field`、`@g::numeric`、`@g::numeric_field`、`@g::search`、`@g::search_field`、`@g::epoch_millis`、`@g::field_view`（以及 `g::dimension_group` 与 `g::dimension`）继续保留用于兼容既有模型声明，但全部受类型级单一事实来源约束：

- 请求的 `FilterCapability` 不得超出 `quantity::filter_capability_of(value)` 返回的类型能力上限，超出即在准备期报错拒绝
- 绑定到模板时仍须满足组内能力与投影收紧规则（`group -> Equality -> None`）

## 裸 `String`／`Int` 标识与编码列的评估与迁移路径

### 原始 `struct(String)` 标识 newtype

`@s::entity_by` 标注的身份类型（例如 `DeviceById`、`CollaborationById`）由身份派生规则自动获得 `Equality`。但模型中存在一批直接封装原始字符串的独立 ID newtype（例如 `icloud_model/src/typed/` 中的 `CollaborationId`、`DeviceId`、`TenantId`、`ComponentId`，以及同类的 `PortId`、`SlotId`、`TerminalId`、`ServerId`、`ServerOriginId`、`LinkId`、`PonId`、`FcSwitchId`、`StorageId`、`SiteId`）。

由于这些类型本身未标注 `@s::entity_by`，若不附加类型级声明，会从内层裸 `String` 继承 `TextSearch`。因此这些裸 `struct(String)` 标识 newtype 统一在定义处补充 `@q::filter_capability(q::FilterCapability::Equality)`（`q` 为 `ontology::quantity`），使其在类型层即收口为等值比较。

### 裸 `String` 与 `Int` 字段的渐进迁移策略

在历史模型向纯业务类型演进的过渡期内，按以下策略处理仍直接使用裸 `String` 或裸 `Int` 的列：

1. 裸 `String` 维持 `TextSearch` 基准上限：保证描述性文本字段（例如 `icloud_model/src/typed/current_alarm.telora` 中的 `alarm_name`、`mename`、`moi`、`probablecause`、`affectedservice`、`additionalinformation`、`comment`、`tenant`、`originsystemname`、`region`、`raw_location`、`productname`、`moname`）通过 `FilterExposure::Inherit` 保持文本检索能力，不引发既有查询回归
2. 裸 `String` 标识／编码列显式收紧：`current_alarm.telora` 中尚未提升为具名类型的标识与编码列（如 `strext8`、`clearuser`、`ackuser`、`metype`、`originsystemtype`、`raw_domain`、`moc`、`mecategory`、`modn`、`commentuser`）在字段侧通过 `FilterExposure::Equality`（或兼容 `@g::exact`）收紧为等值筛选
3. 渐进提升为具名业务类型：后续模型治理逐步将上述裸 `String` 标识与编码列替换为带 `@q::filter_capability(q::FilterCapability::Equality)` 的具名 `newtype`、封闭 `enum` 或 `s::Reference`，使字段侧可直接采用 `FilterExposure::Inherit` 并消除裸类型歧义
4. 裸 `Int` 保持 `Comparable` 基准上限：序号、版本与普通整数字段通过 `Inherit` 保留比较能力，整型标识／编码列可按需在字段侧以 `FilterExposure::Equality` 收紧或提升为具名 `newtype`

## `dari-model/v3` 契约兼容性

本变更完全向后兼容 `dari-model/v3` 发布契约：

- `ontology/src/typed_query.telora` 与 `ontology/src/publication.telora` 发布的成员契约仍以 `filters: Array(edsl::FilterOp)` 呈现（由 `groups::filter_ops(member.filters)` 生成）
- 未标注暴露视图的字段保持 Default Deny，不发布可投影／可筛选成员（内部 `FilterCapability::None`）
- 知识图谱 `ontology.knowledge`、`codec_module` 与 `Member.filters` 算子集合与 PR [#181](https://github.com/hh9527/lab-ontology/pull/181) 保持等价，下游 DARI 执行器与插件无需改动

## 验收标准

1. 本体单元检查与测试：`telora -C ontology check --lib` 与 `telora -C ontology test` 全部通过，覆盖 `@quantity::filter_capability` 单次与只紧不松校验、`Calculation::Compare` 一致性、`quantity::filter_capability_of` 全类型族推导、`FilterExposure` 暴露与收紧、兼容辅助宏上限拦截及非法能力拒绝用例
2. `ic-model.wasm` 零差异契约等价性：使用 `scripts/compare-model-publications.mjs` 对比 PR [#181](https://github.com/hh9527/lab-ontology/pull/181) 基线制品与迁移后制品，确认 `abi_version`、`datasets`、`relations`、`types`、`ontology.knowledge` 与 `codec_module` 行为完全一致
3. 源码对账与知识检查：`node scripts/check-source-link.mjs` 通过
4. 业务与方言回归检查：
   - `icloud_model/tests/alarm-device-status.mjs` 通过
   - `scripts/check-icloud-kpi-comparisons.mjs` 通过
   - `scripts/check-uql.mjs` 通过
