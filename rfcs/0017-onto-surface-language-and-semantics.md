# RFC 0017 .onto 表层语言与核心语义收敛

- 状态：草案
- 范围：`ontoc` 语法与降级、`onto` 维度与 `const_slots` 局部证明、`daric` 字面量 `term` 物化绑定，以及 `.onto` 对外精简视图
- 关联：为 [RFC 0016](0016-unified-symbol-knowledge-discovery.md) 的知识发布、语义助手（VA）与 Agent-LSP 提供统一的源语言底座

## 1. 问题与动机

对 [ic.onto](../onto_ic/ic.onto)（`4,146` 行）的盘点表明，现有 `.onto` 语法叠加了多轮过渡表达，导致建模心智负担重、源语言与对外视图割裂：

- **可查询集合割裂**：`dataset`（`43`）、`subset`（`12`）、`unionset`（`13`，含 `of Trait` 与 `via Rel` 两形态）和 `extension`（`1`）各自占用顶层语法，单表 Trait 视图甚至被迫绕写“单臂 `unionset` + 假 `subset`”
- **`sum type` 惯性过重**：前 `1,935` 行（占全文 `47%`）被 `87` 个 `domain`、`72` 个 `default codec`、`18` 个 `codec` 与 `6` 块桥接 `enum_map` 占据；语义概念被迫复制出 `39` 份 `*Unknown`、`23` 份 `*Normal`，并依赖字符串切前缀还原短名
- **扁平 `groupable` 表达力不足**：逐列布尔位无法表达复合分组键，也无法表达“依赖前置维度才成立”的局部唯一身份（例如 `kind` 与 `id_in_kind`）
- **修饰语与基数写法分散**：`policy`、`sortable`、`private`、`derive`、`unit`、`metric`、`allow` 另起多行重复字段名并抢占关键字；字段可空与角色基数混用 `Text?`、`Option(T)` 与 `One` / `Optional` / `Many0` / `Many1`

因为本次改动影响面较大，本 RFC 先完整固化 `.onto` 新语言契约与语义边界，再分阶段迁移实现。

## 2. 语言总览

收敛后的 `.onto` 只保留 **6 个顶层构念**与 **2 条正交通用规则**：

| 层次 | 构念 | 对外是否暴露 |
| --- | --- | --- |
| 顶层语义 | `term`（原子字面量与纯语义并集）、`trait`、`dataset = table / subset / unionset / extend` | 暴露语义面（剥离物理列、表达式、`codec`、`_` 私有） |
| 顶层实现/绑定 | `domain`（引用 `term` + `codec` + 局部顺序 + 跨列 nominal 边界）、`impl`、`relation` | 隐藏实现体；只暴露关系结果（字段允许的 `term`、Trait 实现关系、对称 `role`） |
| 表内结构 | 字段（`from "col"` 或 `= expr`）、`measure`、`grain(...)`、`assert`（`unique` / `determined_by`） | 暴露（不含 `_` 私有项） |
| 通用规则 | `_` 前缀 = 私有；`@attr(...)` = 能力、维度、键角色与展示标注 | 除 `_` 外全部按精简 `.onto` 片段直出 |

上述收敛配合下文的死语法清理（退场 `concept`、顶层 `order`、`identity`、`classify`、内置量纲样板 `unit`、`candidate_key`、`reference_only`、`subject ... determines`、`private`、`derive`、`policy`、`sortable` 及表尾 `dimension` 语句），可将 `.onto` 核心关键字从 `50+` 个缩减至约 `18` 个。

## 3. 统一 `dataset` 声明与基数后缀

### 3.1 `dataset A = <构造器>`

类比 `type A = struct { ... };`，所有可查询集合统一归口到 `dataset`，使源语言与 `dari_inspect` 精简视图天然同构：

```onto
dataset NETWORK_DEVICE = table "EntNetworkElementView" {
    @filter @orderable @dimension
    id: Text from "id";
    _type_id: Text from "typeId";
    @filter @dimension
    device_class: DeviceClass? from "classification" using DeviceClassWire;
    @filter
    ip_address_ipv4: IpV4? = ipv4(ip_address);

    grain(id);
};

dataset PON_OLT = subset PON_DEVICE where classification == Olt;

dataset ALL_DEVICES = unionset of AbstractDevice {
    member NETWORK_DEVICE, PON_DEVICE, COLLABORATION_DEVICE, SERVER_DEVICE, STORAGE_DEVICE;
};

dataset DEVICE_EXT = extend DEVICE from "tbl_ext" on (id = device_id) {
    @filter
    rack_no: Text? from "rackNo";
};
```

- **统一字段来源**：物理直映用 `from "col"`，派生与脏值清洗用 `= expr`（淘汰独立的 `derive` 关键字），清洗后的数值列可直接配合 `measure` 与 `@allow(...)` / `@additive(...)`
- **统一量纲类型与内置免声明**：直接写 `Percent?`、`Watts?`、`Milliseconds?`、`Megabytes?`，逐步收敛 `Real? ... unit Megabytes` 混写；平台内置量纲（`Bytes`、`Megabytes`、`Days`、`BitsPerSecond`、`PacketsPerSecond` 等 `15+` 项）默认可用，无需每份 `.onto` 重复写样板 `unit ...;`（仅自定义新量纲时声明）

### 3.2 统一后缀基数 `T` / `T?` / `T*` / `T+`

字段可空性与角色基数统一采用同一套后缀标记，淘汰 `Option(T)` 与 `One` / `Optional` / `Many0` / `Many1` 混用：

| 基数 | 统一写法 | 字段含义 | 角色含义 |
| --- | --- | --- | --- |
| `1` | `T` | 非空单值（如 `id: Text;`） | 必有唯一目标（`role site: SITE;`） |
| `0..1` | `T?` | 可空单值（如 `alias: Text?;`） | 零或一个目标（`role uplink_site: SITE?;`） |
| `0..*` | `T*` | — | 零或多个目标（`role alerts: ALERT*;`） |
| `1..*` | `T+` | — | 至少一个目标（`role members: DEVICE+;`） |

Trait 可选窄化继续保留前缀 `?Trait`（如 `narrow(?WithFan)`），与 DARI 既有语法保持一致。

## 4. `term`（字面量类型与语义并集）与列绑定 `domain`

将纯语义的 `term` 与列上的值域/编码契约 `domain` 彻底解耦：

- **`term`（全局一等、纯语义、零解释）**：原子 `term` 既是值也是单元素字面量类型（Literal Singleton Type）；并集 `term` 统一表达复合语义值域与分类层次（`Fault <: Online`、`OltNode <: AccessNode`）；两者均不携带 `codec` 与 `ordered`
- **`domain`（列绑定的局部值域契约）**：只引用已有的一等 `term`（不再拥有或复制它们），确定列的合法集合范围、局部顺序 `ordered`、默认 `codec`（支持 `codec Text identity;` 消除同名样板，列上可用 `using` 覆盖）以及跨列互比的 nominal 身份；单列一次性值域也可直接写在字段上作为匿名局部值域（不参与跨列 `==` 直比），需要复用编码/顺序或跨列直比时再抽为具名 `domain`

```onto
@zh("紧急") @aliases("严重", "P1") term Critical;
@zh("警告") term Warning;
@zh("正常") term Normal;
@zh("故障") term Fault;
@zh("未知") term Unknown;
@zh("离线") term Offline;
@zh("在线可用") term Online = Fault | Normal;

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
    @filter @dimension
    is_online: Bool = status is Online;
    @filter @orderable @time_dimension
    occurred_at: Instant from "occurredAt";
    grain(id);
};
```

表达式绑定、语义并集与比较规则如下：

- **字段与字段比较（`e1 == e2`）**：必须绑定同一具名 `domain`（nominal）；即使 `AlertLevel` 与 `FanHealth` 都引用 `Critical`，也拒绝两列直比
- **运算符边界（`is` 与 `==`）**：原子 `term` 使用 `==` / `in`（`status == Fault`、`status in [Fault, Normal]`）；语义并集 `term` 必须使用 `is`（`status is Online`，编译期展开为 `status in [Fault, Normal]`），也可直接用于列或 `domain` 值域组合（`status: Online | Offline` 展开为 `{Fault, Normal, Offline}`）；拒绝 `status == Online`，避免把语义并集误解为存储的单个原子值
- **立即数物化与严格子集检查（`L <: E`）**：表达式中的原子或并集 `term` 立即数作为字面量类型 `L`，向与之比较的期望 `domain` `E` 物化（覆盖 `e == Critical`、`e in [Critical, Warning]`、`e is Online`、`case_when` 分支、Trait 常量 `= Normal`）；当且仅当 `L <: E` 时合法，并继承 `E` 的类型身份与该列绑定的 `codec`（统一覆盖物理字段、`using` 转换、常量映射与派生表达式，不再依赖 `slot_field_id`）；例如某列值域仅含 `Normal | Offline` 时，`status is Online` 在编译期报错并指出缺失的 `Fault`，不做隐式求交放行
- **与派生列互补**：当业务需要按“在线/离线”分组（如 `group_by(is_online)`）或表达跨列、表级差异判据时，可在 `dataset` 或 `trait` 上定义派生列（例如 `is_online: Bool = status is Online;`）
- **无解诊断**：缺少期望 `domain` 时不得按声明顺序猜测；`L </: E` 时报告目标 `domain`、允许的 `term` 并集及缺失成员
- **标称标量兼容**：现有 `term BatchCode: Text;`（名义标量 newtype）靠 `: Base` 与字面量 `term Critical;` 语法可区分；过渡期兼容保留，后续可按需另设独立关键字

## 5. 维度、键与数据公理断言

取消扁平的列级 `groupable` 以及表尾单独的 `dimension` 语句，回到“单列角色标在列上，跨列约束与数据公理留在表尾”的极简结构：

- **`@dimension`（独立维度）**：标在字段上，表达 `required = {col}`，覆盖绝大多数单列分组场景
- **`@dimension(p1, ...)`（受限与对称复合维度）**：标在字段上，表达依赖 `required = {col, p1, ...}`——既表达不对称子维度（如 `id_in_kind` 依赖 `kind`），也可通过互指自然表达对称复合维度（如 `@dimension(lon_grid) lat_grid` 与 `@dimension(lat_grid) lon_grid`）；静态求 `required` 时只做单步集合取并，避免互指递归
- **`@time_dimension`（时间维度）**：`@dimension` 的时间特化，天然授权精确时刻分组与 `time_bucket(col, Hour | Day | Month[, tz])` 分桶；可选 `@time_dimension(min: Day)` 限制最细合法分桶粒度；单时间维度（或 `grain` 中的时间列）默认即 `latest(...)` 主时钟，多时间维度时可标 `@time_dimension(primary)` 指定，消除独立的 `time_roles` 平行元数据
- **表尾跨列结构只保留两类**：
  - `grain(k1, k2, ...);`：最细行身份，隐含 `grain -> 全列`；整组 `grain` 可作为分组键，但其单个分量不会自动获得独立分组权；当除 `@time_dimension` 外只剩一个 `grain` 键时自动推导为观测主体，多键时可显式标 `@subject`
  - **`assert <断言>: <目标>;`**：声明物理表本身不强制、由建模者向证明器保证且可在真实库上自动核验的数据公理
    - `assert unique: (a, b), c;`：单列与联合唯一性统一写法（淘汰 `candidate_key` 与冗余 `@unique`）
    - `assert determined_by(res_id): device_name, parent_id;`：函数依赖断言——冒号右侧各列由 `res_id` 唯一决定（也支持复合左部 `assert determined_by(kind, id_in_kind): owner_site;`），因果方向清晰，淘汰 `subject(...) determines(...)`

```onto
dataset ITEM = table "tbl_item" {
    @filter @dimension
    kind: KindA | KindB from "kind";

    @filter @orderable @dimension(kind)
    id_in_kind: Text from "idInKind";

    @filter @dimension(lon_grid)
    lat_grid: Int from "latGrid";

    @filter @dimension(lat_grid)
    lon_grid: Int from "lonGrid";

    @filter @orderable @time_dimension
    ts: Instant from "ts" using UtcRfc3339Millis;

    _ori_res_id: Text from "oriResId";

    grain(kind, id_in_kind, ts);
    assert unique: _ori_res_id;
    assert determined_by(kind, id_in_kind): lat_grid, lon_grid;
};
```

### 5.1 统一局部证明规则与 `const_slots`

在 `onto` 中，`group_by(G)` 收敛为唯一一条局部检查：

> `G` 中的每个分组槽位 `c`，都必须存在一条覆盖它的 `grain`、`@dimension`、`@dimension(p1, ...)` 或 `@time_dimension` 声明，且该声明要求的前置集合满足 `required(c) ⊆ fd::closure(G ∪ const_slots, fds)`。

为允许 `filter(kind == KindA) |> group_by(id_in_kind)`（以及 `subset` 或传递 FD 锁定 `kind` 的场景）安全放行，在 `RelFeatures` 中局部维护 `const_slots: Array(Int)`（即空左部函数依赖 `∅ -> s`），严禁回看执行计划：

| 算子 | `const_slots` 局部维护规则 |
| --- | --- |
| `Scan(ds)` | 纳入 `subset` 等值谓词锁定的槽位 |
| `Filter` | 纳入等值 `s == lit`、单元素 `s in [lit]`、`s is null` 及 `And` 两侧并集；`Or` 只保留两支交集；`Not` 不新增 |
| `Narrow` | 必选窄化可纳入常量映射字段与单臂等值守卫 |
| `NarrowOptional`（`?Trait`） | 撤销可选 Trait 新增字段的常量性（未实现行补 `NULL`，会形成多值） |
| `Associate` | 内连接保留左右并集；左外连接只保留左侧，撤销右侧 `const_slots` |

## 6. `measure`、`@attr` 注解与 `_` 私有规则

- **显式 `measure`**：标记为 `measure` 的列进入归约与连接贡献证明体系（未声明 `@allow(...)` 等同暂未授权任何归约）；`@metric(...)` 退回为跨表共享指标的可选语义标签，无需再重复抄写字段名
- **统一 `@attr(...)` 装饰器**：所有能力与展示标注均走 `@ident(...)` 语法，不抢占真实字段名关键字（如 `alias`、`order`、`filter`、`metric`、`doc`）

| 注解 | 适用对象 | 含义 |
| --- | --- | --- |
| `@filter` / `@filter(eq, ne, ...)` / `@filter(-null)` | 字段、`measure` | 过滤能力授权（支持能力组减法替代罗列 `filter_*`） |
| `@orderable` | 字段、`measure` | 排序能力授权（沿用现有语义） |
| `@dimension` / `@dimension(p1, ...)` | 字段 | 独立维度（`required = {col}`）或受限子维度（`required = {col, p1, ...}`） |
| `@time_dimension` / `@time_dimension(min: Day)` / `@time_dimension(primary)` | `Instant` / `Date` 字段 | 时间维度，自带 `time_bucket` 分桶授权与可选主时钟标记 |
| `@ref_only` | 字段 | 仅作引用键（淘汰 `reference_only` 关键字） |
| `@subject` | 字段 | 可选显式观测主体标记（单非时间 `grain` 键时自动推导） |
| `@allow(mean, min, max, sum)` | `measure` | 显式允许的归约操作 |
| `@additive(axis1, ...)` | `measure` | 允许相加的可加轴 |
| `@metric(name)` | `measure` | 跨表同义指标归组标签 |
| `@zh("...")` / `@doc("...")` / `@aliases("...", ...)` | 任意公开声明 | 非语义展示与检索标注（不参与证明与 SQL 生成） |

- **清理无操作死语法**：`ontoc` 中原本直接跳过的 `concept`、顶层 `order`、`identity` 与 `classify` 四类声明直接退场
- **`_` 前缀即私有**：取消独立 `private` 关键字与 `@private`；凡以 `_` 开头的字段（如 `_ori_res_id`、`_is_physical_port_guard`、`_raw_capacity`）与顶层辅助声明（如 `_NETWORK_CPU_OWNER_SET`），仅对 `.onto` 内部可见，自动被 DARI 查询拒绝且不进入公开视图；`impl ... where ...` 守卫引用 `_` 私有列时，对外只标注为条件实现而不泄漏私有列名

## 7. `trait` / `impl` 与 `relation` / `role` 边界

- **`trait` 公开、`impl` 隐藏映射体**：顶层 `trait Xxx = { ... };`（或 `trait Xxx { ... };`）直接公开；`impl Aaa for Bbb [where ...] { ... };` 的字段改名、`using` 与常量赋值均不暴露，只对外双向暴露 `Aaa <-> Bbb` 的实现关系及无条件/守卫状态
- **`relation` 留在内部、对外只暴露 `role`**：顶层 `relation` 保留在 `.onto` 内部以承载复合键、优先级与守卫；对外在两侧 `dataset` 卡片对称暴露 `role <name>: Target[?|*|+]`、守卫与联合臂覆盖（`mapped` / `absent` / `unmodeled`）
- **顺手清理 3 项历史噪声**：关系名改为可选（仅被 `via` 引用时必须命名）；合并 `roles(none, none)` 的重复声明；关系 `where` 守卫里的魔法字符串（如 `"ne.category.fatap"`）逐步替换为具名 `term`

## 8. 源语言与对外精简视图对照

源语言（`.onto`）：

```onto
@zh("紧急") term Critical;
@zh("正常") term Normal;
@zh("故障") term Fault;
@zh("离线") term Offline;

domain NodeState = Normal | Offline {
    codec Text { Normal = "UP"; Offline = "DOWN"; }
}

dataset ROUTER = table "tbl_router" {
    @filter @orderable @dimension id: Text from "router_id";
    @filter @dimension status: NodeState from "status";
    _flag: Text from "flag";
    grain(id);
};

dataset ALL_NODES = unionset of BaseNode {
    member ROUTER, SENSOR;
};

relation ALL_NODES.id -> ALERT.node_id optional roles(alerts, owner_node);
```

对外精简视图（`dari_inspect` 与编辑器 LSP Hover 共用，剥离物理表列、`codec`、`_` 私有与 `impl` 映射体）：

```onto
dataset ALL_NODES = unionset(ROUTER, SENSOR) {
    // support traits BaseNode, ?WithFan;
    role site: SITE;          // mapped: ROUTER, SENSOR
    role uplink_site: SITE?;  // mapped: ROUTER | absent: SENSOR
    role alerts: ALERT*;      // mapped: ROUTER | unmodeled: SENSOR

    @filter @orderable @dimension id: Text;
    @filter @dimension region: Text; // conditional[ROUTER]
    @filter @dimension status: Normal | Offline;

    grain(id);
};
```

值域折叠规则：成员数 `<= 10` 时直接展开为 `Normal | Offline`；超过 `10` 项时保留具名折叠（如 `manufacturer: Manufacturer?; // 118 terms`），避免撑爆单张 `dataset` 卡片。

## 9. 兼容性、迁移路径与验收判据

因存量 [ic.onto](../onto_ic/ic.onto) 与 `163` 条能力用例规模较大，迁移采用**新旧语法双轨并存、分阶段切换**：

1. **阶段 A（`ontoc` 表层语法与降级）**：在 `ontoc` 支持 `dataset A = <构造器>`、`= expr`、`@attr(...)`（含 `@ref_only`、`@subject`）、`_` 前缀私有、`T` / `T?` / `T*` / `T+` 与 `assert unique: ...;` / `assert determined_by(...): ...;`，内置量纲免声明，退场 4 个无操作死语法（过渡期保留旧语法解析兼容）
2. **阶段 B（一等 `term` + 列绑定 `domain` + `daric` 物化）**：实现原子/并集 `term` 与引用 `term` 的 `domain`（含 `codec ... identity;`）；在 `daric` 落地立即数物化（`L <: E`）与同具名 `domain` 字段直比规则，兼容旧 `ic::Domain::Term`
3. **阶段 C（`grain` / `@dimension` / `@time_dimension` 与 `const_slots`）**：在 `onto` 实现 `const_slots` 局部传递表与统一分组证明（含对称互指 `@dimension` 的单步 `required` 取并），并接入证明预言机与变异测试（重点覆盖 `?Trait`、`LEFT JOIN` 右侧与 `Or` 分支的 `const_slots` 撤销）
4. **阶段 D（存量模型收敛与 RFC 0016 对接）**：分批迁移 `ic.onto`（保留 `237` 题参考卷与 `163` 条能力用例全绿），再由 RFC 0016 的 `ontology-catalog-v1` 直接输出精简 `.onto` 视图并退场旧语法

验收门槛：

- 现有 `163/163` 能力套件与 `237/237` 参考卷（SQLite 与 UQL）零回归
- 新增最小反例覆盖：`@dimension(p)` 缺前置拒绝、对称互指 `@dimension` 单列拒绝与成对放行、经 `filter` / `subset` / `assert determined_by(...)` 锁定前置放行、`@time_dimension(min: Day)` 拒绝过细分桶、`?Trait` / `LEFT JOIN` / `Or` 撤销 `const_slots`、`_` 私有字段与顶层辅助集合拒绝访问、立即数物化 `L <: E` 放行与 `L </: E` 拒绝、并集 `term` 用 `==` 拒绝（必须用 `is`）、列值域缺少 `Fault` 时 `status is Online` 编译期拒绝并报告缺失成员、共用原子 `term` 的不同 `domain` 字段直比拒绝
