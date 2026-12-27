# IC 领域边界

模型从现有数据库与来源目录出发，通过类型和 Property 表达允许的业务查询空间。

- 身份、Reference 与外置 Relation 表达指代与连接；名称字段不自动成为身份
- 关系基数与连接键分别声明，数据表有同名字段不构成连接证明
- 称谓、指代、分类、指标各自具有显式查询能力
- newtype 限定代数能力；样本统计由模型声明，物理数字类型不自动允许 Sum
- 原始值字段保留 wire 表达，分类计算字段保留具名业务值；排序单独授权
- 同一主体可在多个数据集承载属性；统计总体与聚合规则属于具体承载场景
- 没有唯一性证据的来源表可发布字段与主体知识，但不虚构 grain

[类型模型](TYPED_MIGRATION.md)说明入口与验收，[来源维护](SOURCE_REFRESH.md)说明事实来源及更新方法。

## 资源范围与接入身份

`ic::AbstractDevice` 是抽象设备类型，每台设备一行，`device_id` 全局唯一，`resource_domain` 表示设备所属的资源域。`ic::WithFan` 和 `ic::WithPower` 为设备提供附加能力，保留设备粒度。

`ic::CurrentAlarm::SOURCE` 按查询口径选择网元分类字段。

| 查询口径 | 字段 | 取值 |
|---|---|---|
| 网元大类原文 | `original_resource_category` | `MECATEGORY` 可空原值，精确筛选、投影或分组时可区分 `SystemService` 与 `system` |
| 网元二级分类原文 | `original_resource_type` | `METYPE` 原值，按具体网元类型筛选或分组 |
| 告警登记资源域 | `reported_resource_domain` | 由 `MECATEGORY` 归一得到，`SystemService` 与 `system` 均归入 `System` |

按设备台账口径统计时，关联设备并使用设备侧的 `resource_domain`。两处资源域共用 `ic::ResourceDomain`。

来源系统类型原文取 `original_source_system_type`，可按原文筛选和分组。来源系统分类 `classified_source_system_type` 使用 `ic::AlarmOriginSystemKind`。告警登记的设备类型 `classified_resource_type` 使用 `ic::AlarmResourceClass`，台账设备类型 `resource_class` 使用 `ic::ResourceClass`。告警登记的产品型号取 `reported_product_name`，查询当前型号时取对应设备台账的 `product_name`。

`ic::AbstractDevice::ALL` 覆盖网络、服务器、存储、光接入和协作五个域。存储设备包含 FC 交换机，单独查询时使用 `ic::StorageDevice::FC_SWITCH`。光接入全集包含无源分光器，`ic::AbstractDevice::MANAGED` 将光接入范围限定为 OLT 和 ONU。接入终端独立计数。

终端的 `access_device_id` 可指向网络和 PON 台账。模型用公开关系匹配各自的完整主键。只有唯一命中时，`access_target_id` 才能确定接入设备。用 `access_resolution` 核对原始引用为空、无命中、跨域歧义和唯一命中的数量。先按设备键确定排名，再按同一设备 ID获取指标，能保留缺采设备的入选资格。

## 观测与事实边界

| 对象 | 依据及边界 |
|---|---|
| 整机 CPU | `ic::DeviceCpuSample::ALL` 保留各来源的原始采样频率，以 `ts` 为观测时间，使用同一百分比类型。网络、服务器、PON 各有采样源，存储与 FC 共用采样源。仅纳入唯一匹配到台账主体的采样，单板观测独立发布 |
| 设备属性 | 采样关联的名称、IP、站点和状态取自当前台账。不能据此推断采样时刻的台账历史 |
| PON 当日不可达比率 | 保留采样时刻记录的当日指标。来源没有声明日内累计起点与分母 |
| 告警状态 | `T_CURRENT_ALARM` 的清除与确认分别由 `CLEARED` 和 `ACKED` 表达，数据集包含已清除和未清除记录 |
| 服务启动 | `service_start_time` 按 UTC 毫秒时间戳（`EpochMillis`）发布，表示服务启动时间，支持时间过滤与比较；它不等于设备投入使用时间，非空不能证明已录入投运时间 |
| 硬盘 | 硬盘台账分为 `ic::ServerDisk::SOURCE` 与 `ic::StorageDisk::SOURCE` 两张独立表，未指明来源或单侧按盘名落空时应检查两源；跨源容量比较使用 `capacity` 与 `total_capacity_mb`（同为 MB）。存储盘来源枚举 `disk_type` 同时包含 SAS、SATA、SSD、M.2 等类别，仅凭接口类型不能确定机械或固态介质 |
| 电源状态 | 电源部件分布在 `ic::NetworkSlot::SOURCE`（`function_type = Pwr`）、`ic::ServerPowerSupply::SOURCE` 与 `ic::StoragePowerSupply::SOURCE` 三源。健康状态 `unified_health_status` 中 `Fault`（2）仅表示故障，异常或非正常为排除 `Unknown`（0）与 `Normal`（1）后的其余状态（含 `Offline` 等）；存储电源另有独立运行状态轴 `running_status`（`Offline` 为 28） |

### 服务器功率

服务器整机 KPI 中，`system_power` 是设备功率采样值，`average_power` 和 `peak_power` 分别是来源上报的平均功率和峰值功率。来源未说明采样值是否为瞬时值，也未声明均值和峰值的统计周期。`ic::ServerPowerSupply::SOURCE` 的 `rated_power` 是电源模块的额定功率。四项单位均为瓦。

以 `k` 表示服务器整机 KPI。按设备计算指定窗口内的设备功率均值，先用 `k.ts` 限定窗口，再按设备分组计算 `avg(k.system_power)`。读取每条记录上报的平均功率，直接取 `k.average_power`。`avg(k.average_power)` 计算的是窗口内各条上报均值的平均值。

### 物理链路的无序设备对

`ic::PhysicalLink::SOURCE` 的 `link_ne_names` 配对声明启用了无序文本键。模型按二进制顺序将 A、Z 两端网元名称发布为 `physical_link_ne_low` 和 `physical_link_ne_high`。交换 A/Z 端得到同一对键。任一端名称为空时两列均为空。按名称统计设备对时，先筛掉端点名称为空或相同的链路，再用这两列分组并统计链路条数。

### 告警主设备关系的基数

六条主设备关系均从多条告警出发，按资源类别与租户限定目标。PON 和 FC 使用台账 ID，连接键覆盖目标粒度。网络、服务器和存储先按 ID 匹配，未命中时仅接受同租户唯一的序列号匹配。协作设备的实体身份为 ID，序列号允许为空，非空序列号在全表唯一。按序列号等值关联时，空值不参与匹配。六条关系的目标基数均为 Optional。

生成契约用于造数，六条关系复用已有的资源标识、租户和类别列，包含条件分支与优先匹配规则。它们只在查询模型中发布，避免把这些规则当成独立外键重复生成。公开基数由模型制品的关系契约验收。
