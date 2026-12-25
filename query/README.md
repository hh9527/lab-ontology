# query! 编译单元

`src/compiler.ts` 的 `compileQuery(source, start, model, bindings)` 可独立编译一段 `query!`。`start` 和返回的 `end` 是原文 UTF-16 偏移，`end` 指向闭合大括号之后。模型诊断使用的字节位置由 `source.ts` 换算。

`bindings` 按名字提供类型和可选静态值。动态参数保留到执行时填充。只有列类型的外部数据不能充当远端查询来源。返回的 `binding` 包含结果类型、参数化计划、参数表达式和结果约束，`dependencies` 保存局部求值依赖。`references` 与 `warnings` 供编辑器使用。错误包含源位置。

整份文档由宿主识别宏入口，调用 `parseQuery`，再通过 `composeRemotePlans` 与 `createQuerySession` 复用同一编译逻辑。会话保存上游查询来源及原始意图。`into_one`、`into_opt` 和完整表格需要新证明时，使用同一模型重新检查。`model.ts` 编码请求，核对模型契约、原始输入摘要和消费步骤。Telora 模型负责裁决并生成执行计划。

前端只依赖 Node 内置模块。随宿主打包时使用伞仓锁定的同级源码。跨仓回归在 `dari` 目录执行 `just test-query ../lab-ontology/dist/ontology_ic.wasm`。
