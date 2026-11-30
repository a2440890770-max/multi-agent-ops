# D1 接口与页面交付

2026-11-17：新增 [Langfuse 接入设计与实施计划](observability-langfuse.md)。经核实 Langfuse Cloud 自 2026-11-16 起切换为 v4-only 并移除 legacy ingestion，接入只能走 OTLP + JS SDK v6；方案为在 agent 父进程埋点（SDK 子进程 env 白名单不变）、一次 run 一个 trace、固定 100% 采样、默认关闭、内容默认不上送但保留每步 API 调用次数与 Token 计数（评估用，业务页汇总、Langfuse 下钻）、上报失败落盘可补报、Langfuse 不记成本。决策已确认，仅完成设计与核对，代码、迁移、配置和依赖均未修改。

2026-11-13：已接入[本机发布浏览器会话](../architecture/publisher-browser.md#后端与页面接入)：受鉴权打开/关闭/状态/检查接口、登记版本及会话隔离、数据库幂等/审计、管理员和运营页面。用户最新确认仅检查登录状态，无需主页链接；真实账号页面适配尚待联调，自动提交仍未实现。见[会话接入验收](../acceptance/publisher-browser-session-2026-11-13.md)。

2026-11-13：新增[抖音图文浏览器发布设计](douyin-browser-publication.md)。用户确认本机 Playwright、专用可见浏览器及持久化登录态、首版无附加发布设置、提交后持续跟踪公开发布结果；首轮账号后续提供。文档细化素材快照、完整策划批准、独立授权、提交防重、会话接管及重启核实；新增发布能力尚未实现或真实验收。

2026-11-10 更新：Research 执行链与最小页面已完成接线及离线验证，见[验收与启用方案](../acceptance/d9-research-execution-2026-11-10.md)。业务迁移与真实付费调用尚未执行。

2026-11-09：已实现 D9 三个研究命令的共享契约和原子事务，并新增 `0015_d9_research_commands`。用户确认“旧补交资料需重新提交”“补查只选最新报告已有问题”。正式入口保持关闭，Research 实际分派/报告入库和页面接线仍待后续；新增迁移仅在临时测试实例验证，未应用业务库。见[实现与验收记录](../acceptance/d9-research-commands-2026-11-09.md)。

2026-11-09：新增 [D9 研究接口与事务设计](d9-research-api-transactions.md)，明确“选题＋授权、新 attempt＋新授权、资料提交＋补查授权”的原子命令、scope、幂等与锁序、授权消耗、资料存储缺口、报告提交及离线验收用例。仅完成设计文档，业务代码、配置和数据库未修改，新增接口未实现或验收。

2026-11-09：[D9 选题与研究授权决定记录](d9-selection-research-authorization.md)已整理本次用户确认的候选清洗、初次授权、失败重试、文本研究、补资料和单轮官网访问范围；新增功能仍待实现，不能与既有 Supervisor 接线验收混同。

> 2026-11-06 需求已修订为 [PRD V1.1](../product/PRD-V1.1.md)。本目录仍保留 V1.0 的微博场景设计/实现记录，热榜展示与选择、选后文本/视频研究、抖音图文策划、成品图片上传预览及浏览器发布尚需同步；不能将旧契约或旧验收当作新流程已经完成。

> 历史记录（2026-11-08，已由 2026-11-16 的 Research Skill 迁移取代）：用户当时确认 [GitHub 项目研究 Skill](../../agent/skills/github-project-research/SKILL.md) 的分析方法与六个必需章节；已迁入 Agent 包并接入宿主预加载，版本 `1.0.0`。本次未运行测试或真实模型验收。当前活动清单与权限边界见[Research Agent 架构](../architecture/research-agent.md)。

2026-10-27，设计初稿，待共同评审；业务 AC 未验收。

2026-10-28 已同步[最终七项技术选型](../architecture/stack-decisions.md)：保留 Session / ops_session / 8 小时；业务 ORM 为 Drizzle + pg + SQL 迁移，记忆嵌入改用 OpenAI 1536 维，业务/记忆库同实例隔离。页面仍为预览，登录和业务 Memory Manager 尚未实现。

已在本地整合远程 `main` 的 D2 模型、搜索和 Mem0 技术验证入口。D1 页面/契约继续保留；D2 验证组件尚未接入业务工作流。整合来源与检查结果见 [本地整合记录](../architecture/local-integration-2026-10-27.md)。

1. [接口契约说明](api-contract.md)：权限、并发、防重、错误、超时、审计、AC 与关键请求示例。
2. [逐项接口参考](api-reference.md)：由共享操作目录生成，包含方法/路径、请求字段校验、响应、角色、状态和转换。
3. `shared/src/domain.ts`、`api.ts`、`contracts.ts`、`responses.ts`：稳定类型、请求结构、操作目录；响应 Schema 从 TS 自动生成。
4. [页面设计说明](page-design.md)：页面路由、布局草图、字段来源、按钮规则、异常状态与刷新行为；`frontend/src/pages` 为可导航骨架。

输入基线为 [核心对象设计](domain-model.md) 与 [状态转换表](state-transitions.md)，从用户提供的两份本地文档保留入库。PRD 已同步“批准与点击发布分开”及已批准未发布可保存后失效旧批准的规则。

运行 `npm run dev` 后打开 `/tasks` 查看设计；`/` 继续进行真实服务健康检测。`/tasks/task-demo` 支持状态与异常场景预览；所有预览数据和身份切换均不产生业务副作用。`GET /api/v1/openapi.json` 可读取完整机器契约。业务占位接受结构校验后的合法请求返回 501，不能用于实际任务、登录或发布。

`npm run contract:generate` 同步响应 Schema 和逐项参考；`npm run check` 检查生成物、格式、类型、后端测试及构建；`npm run test:e2e` 验证浏览器导航、锁定与冲突展示。设计评审和真实业务验收分别记录，不把占位测试通过等同于 AC-01—AC-14 通过。

2026-10-28 选型同步后验证：`npm run check`（契约一致性、格式、Lint、类型、后端 5 项、Agent 21 项及全部构建）通过；`npm run test:e2e` 的 5 项浏览器测试通过。新 OpenAI 配置尚未做真实账号/中文召回验收，不能沿用旧 Ollama 报告。

2026-10-28 契约评审修复：批准响应包装改名为 `ApprovalResult`，领域记录保留 `Approval`，接口 JSON 结构不变；重新生成响应 Schema、请求/响应类型和接口参考。生成器拒绝不同类型占用同一个 Schema 名称，并直接读取源码生成，避免旧编译产物阻塞类型改名。新增 3 项回归测试，验证公开 OpenAPI 的 200/201 批准响应、非法记录拒绝及独立领域记录；`npm run check`（后端 8 项、Agent 21 项）和 5 项浏览器测试通过。
