# Research 仓库分析使用 DSH

日期为 2026-11-17，实施依据见 [设计方案](../design/dsh-repository-analysis.md)。

仓库分析默认创建一个 DSH 0.2.2-rc.1 SDK 进程和一个会话。宿主一次发送精简任务说明、研究问题、证据要求和报告 Schema，DSH 自主选择目录、搜索、读取和报告时机。宿主通过插件注册 `repository_tree`、`repository_search`、`repository_read`、`repository_expand`、`repository_status`、`repository_report`、`repository_repair` 七个工具；报告在工具调用返回前校验，被拒绝后 DSH 在同一会话局部修正。

生产配置使用受控 sdk-minimal profile，只注册上述七个仓库工具，不加载文件系统、Shell、终端、MCP 资源或压缩插件，也不向 DSH 注入 `github-repository-analyzer` Skill。插件拦截模型请求并执行总请求上限，会话单独限制工具调用次数。宿主继续执行路径、commit、游标、读取额度、引用和报告校验；任务取消或超时后关闭进程和本机工具桥，清理临时会话。用量从 assistant/message 和 assistant/attempt 汇总，输入包含缓存读写，按 session 与事件序号去重，缺少供应商用量时标记 DSH_USAGE_INCOMPLETE。

仓库执行路径通过 DSH SDK 接口进行双向交互。Claude SDK 模型和结构化查询注入参数仅用于既有离线回归，业务请求没有选择旧执行器的配置入口；生产无模型注入时只走 DSH。Research 不再加载或选择 analyzer，README 技术分析改用宿主内置的精简说明。现有其他角色继续使用其各自执行路径。

已验证的结果如下。

- 真实 DSH 子进程连接本机模拟模型接口，连续执行多次工具调用。实际 HTTP 请求只暴露七个 repository 工具，并携带 thinking.type=enabled 和 output_config.effort=high。设置请求上限为一次时，第二次模型 HTTP 请求被阻止；设置工具次数上限时，超限调用被拒绝。
- 默认仓库分析路径经过扫描、源码读取、报告身份校验失败、同会话局部修正、严格脚本校验和材料登记，最终保存成功；报告接受后会话以 `host_report_accepted` 结束。
- 会话测试覆盖增量反馈、缓存输入记账、取消后释放等待与关闭进程。既有仓库回归覆盖引用、读取预算、局部修正和工作流交接。
- Agent 套件 334 项通过，其中 `dsh-session.test.ts` 3 项、`repository.test.ts` 31 项；`npx tsc --noEmit` 通过。

DSH 发布包及运行时 peer 包固定版本写入依赖清单和 lockfile。安装期间出现 mem0ai 的可选供应商 peer 版本约束警告，当前可运行图仍有这些版本警告；相关工作区回归用于检查现有调用路径。未来升级须重新检查依赖图。

本批验证使用本机模拟模型接口。生产模型的首次交付率、人工重跑次数、每份合格报告的成本和耗时尚待同一组真实任务对照，当前无节省比例结论。
