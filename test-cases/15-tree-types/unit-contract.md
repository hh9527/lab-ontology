# 待确认 · 单位标签相同是否足以共轴

以 [ok-units.dari](ok-units.dari) 为对照。下面仅将第二项的来源改为长度，两个显示标签仍写 kg。保留投影别名可以排除按名称猜测量纲的实现。

```dari
data rows = query! {
  from(depot::READING as r)
  |> project({key:r.id, gross:r.mass, tare:r.height})
  |> order_by(asc($.key))
  |> top(5)
};
answer tree! {
  Answer [
    MultiBarChart(data = rows, spec = {category: $.key, metrics: [{value: $.gross, label: "毛重", unit: "kg"}, {value: $.tare, label: "皮重", unit: "kg"}]})
  ]
};
```

若要求指标共轴时量纲相容，应在第二个指标处拒绝，说明 Centimeters 与 Kilograms 不相容。若 unit 只是自由展示文本，标签比较无法证明模型量纲相容。当前 display.telora 的 metric 与 chart 路径会比较声明的标签，尚未通过运行确认整条路径的行为。此探针不进入正式通过率。
