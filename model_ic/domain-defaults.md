# IC 默认业务口径

本文是 IC 业务默认口径的唯一权威来源（SSOT）。用户明确指定的范围和统计对象优先。问句省略限定时，按下表理解。

| 用户说法 | 默认口径 |
| --- | --- |
| 设备、全量设备、设备列表、受管设备 | 默认使用 `from_union!(ic::AbstractDevice + ic::IsManaged, ic::ALL_DEVICES as d)`，覆盖网络、服务器、存储、光接入和协作设备。接入终端不参与维护，无源分光器属于非有源设备，两者均不计入。光接入域只含 OLT 和 ONU。 |
| 明确要求设备台账包含无源分光器 | 使用 `ic::ALL_DEVICES`，其中仍不含接入终端。两种范围均包含存储域的 FC 交换机，统计时只计一次。 |
| 设备在线、当前通信状态 | 查设备台账 `unified_status`。设备在线默认包含 `ic::DeviceStatus::Normal`（正常）和 `ic::DeviceStatus::Alarm`（告警）；仅当明确限定“仅正常在线（不含告警）”时只取 `Normal`；期间在线率是历史指标 |
| 设备状态异常 | 默认指 `unified_status != ic::DeviceStatus::Normal`（包含 `Alarm`、`Offline` 和 `Unregistered`）；明确只查告警或离线设备时分别取 `Alarm` 或 `Offline` |
| 网络设备的端口 | 默认指物理端口 `ic::NETWORK_PHYSICAL_PORT`。 |
| 网络设备单板 | 在 `ic::NETWORK_SLOT` 中按 `kind == ic::NetworkSlotKind::Board` 筛选 |
| 网络设备单板（明确含子卡） | 在 `ic::NETWORK_SLOT` 中按 `kind` 选取 `ic::NetworkSlotKind::Board` 和 `ic::NetworkSlotKind::DaughterCard` |
| 网络设备插槽分类 | `ic::NETWORK_SLOT` 的 `kind` 还区分风扇（`ic::NetworkSlotKind::Fan`）、电源（`ic::NetworkSlotKind::Power`）和未知类型（`ic::NetworkSlotKind::Unknown`），三者均不计入单板或子卡 |
| 网络接口、接口台账 | 查询网络接口台账（如全量接口列表、MAC 地址表）默认使用 `ic::NETWORK_PORT`（含物理和逻辑接口） |
| 接口流量、速率、带宽利用率等性能 KPI | 默认沿 `ic::relations::INTERFACE_KPI_OF_PHYSICAL_PORT` 限定物理端口 `ic::NETWORK_PHYSICAL_PORT`（`is_physical_port = true`）；明确要求含逻辑接口时改用 `ic::relations::INTERFACE_KPI_OF_PORT` |
| 当前告警、告警 | 默认只统计或列出活跃告警，排除已经清除的告警记录。 |
| 按资源域、网元类型查询或统计告警 | 默认使用告警自身登记的资源域和上报的网元类型。只有需要确认告警对应的具体设备、按设备身份去重或按台账属性筛选、统计时，才关联设备台账。 |
| 严重告警、主要告警 | 均指 `ic::AlarmSeverity::Major`（严重）。 |
| 日、周、月等自然周期 | 按客户端时区划界，每周从周一开始。“昨天、上周、上月”取完整的上一自然周期，区间从周期首日零点到下一周期首日零点，左闭右开。“最近 24 小时”按滚动窗口计算。 |
| 今天、本周、本月 | 统计已发生的告警、流量等实际值时，从当前自然周期首日零点统计到查询时刻，并注明截至时间。 |
| 当前端口 Down、设备离线、设备异常 | 按对象的当前状态判断。端口 Down 看端口运行状态，设备离线看设备在线状态；问“期间是否发生过”时，查指定窗口内的历史记录。 |
| 物理链路异常 | 默认包含 `ic::PhysicalLinkStatus::Fault`（故障）和 `ic::PhysicalLinkStatus::Offline`（离线），排除 `Normal`（正常）、`Unknown`（未知）和 `Unmanage`（未管理）；仅查“故障链路”时只取 `Fault` |
| 设备数、告警数、物理链路数 | 按所问对象的身份去重。同一台设备有 3 条活跃告警，计为 1 台告警设备、3 条告警。同一条物理链路从 A、Z 两端各查到一次，计为 1 条链路。 |

“端口运行状态为 Down 的有多少”要先确定计数对象。问端口数时按端口身份计数；问有多少台设备存在这样的端口时按设备身份去重。若两种理解都说得通，先确认数设备还是数端口。

## 告警图表配色

图表用色遵循电信行业惯例。红色用于明确表示紧急告警，其他场景应避免使用红色。

| 告警级别或状态 | 颜色 |
| --- | --- |
| 紧急 | 红色 |
| 严重（主要） | 橙色 |
| 次要 | 黄色 |
| 警告 | 蓝色 |
| 已清除 | 绿色或灰色 |

## 组件身份与宿主

`DISKS`、`FANS`、`POWER_SUPPLIES`、`POWER_SUPPLY_MODULES`、`CHASSIS` 和 `OPTICAL_MODULES` 各自在集合内用 `(resource_domain, component_id)` 识别组件。`component_id` 来自来源表的记录键，跨域可能重号。`device_id` 是可空的宿主设备引用，同一宿主上的多个组件分别计数。

按参照硬盘查同容量硬盘时，用 `component_name` 定位参照盘，按 `capacity`（MB）比较服务器盘和存储盘。仅当来源域和组件键都相同时才排除自身，保留同宿主的其他盘以及跨域同键的盘。`name` 是宿主名。

参照查询 `ref` 投影 `resource_domain`、`component_id` 和 `capacity` 后，候选盘 `d` 可用 `filter(exists(d.capacity, ref.capacity)) |> filter(!exists(ref))` 匹配容量并按完整身份排除参照盘。
