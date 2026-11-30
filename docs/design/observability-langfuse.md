# Langfuse 接入设计与实施计划

2026-11-17 评审稿。仅设计与核对，**未修改业务代码、数据库、配置或依赖**；本轮不落实现。结论依据 PRD-V1.1 §4.8、AC-10/AC-11/AC-13，以及仓库现状与 Langfuse v4/v6 官方文档核实（见文末参考）。

**决策记录（2026-11-17，已与需求方确认）**：一次 run 一个 trace；采样固定 100%；Langfuse 只记 Token 不记成本；失败/中断不要求可点击链接（留痕 + 可补报）；内容档位默认 `none`，但必须带"每步 API 调用次数与 Token"计数；评估汇总在业务页面看、Langfuse 只做单次下钻；Cloud 项目尚未创建，先用本地假 OTLP 接收器验收。剩余未决见 §15。

## 0. 结论摘要

1. **走 OTLP（Langfuse v4 数据模型），不走旧 ingestion API。** Langfuse Cloud 已于 2026-11-16 切换为 v4-only 并移除 legacy ingestion（官方 changelog："Nov 16, 2026: Legacy APIs, features, and ingestion removed"），接入口只能是 `${LANGFUSE_BASE_URL}/api/public/otel`。
2. **只新增 JS 侧依赖组**：`@langfuse/otel@6.1.1`、`@langfuse/tracing@6.1.1`、`@langfuse/client@6.1.1`（peer：`@opentelemetry/api ^1.9`、`@opentelemetry/sdk-trace-base ^2.0.1`）与 `@opentelemetry/sdk-node`，装在 **agent** 包，不进 backend/frontend。Node 24 满足 v6 的 `>=22` 要求。
3. **埋点在 agent 父进程**，不在 Claude Agent SDK 子进程。理由：`agent/src/model-config.ts:45-83` 的 `runtimeVariables` 白名单 + `createEgressEnvironment()` 只给子进程注入网络/运行时变量，`LANGFUSE_*`/`OTEL_*` 本就不会进入子进程；父进程已通过 `for await` 消费 SDK 消息（`agent/src/agents/supervisor/runtime.ts:281-330`），足以还原 LLM 轮次与工具调用。这样同时避免把密钥注入子进程、避免改动 egress 策略。
4. **粒度：一次 agent 运行 = 一个 trace**（root span 在 agent 内创建），`session.id = taskId` 让同一任务/实验的多个 trace 在 Langfuse 里成组；attempt 级链接取该 attempt 首个已上报 step 的 trace。备选"一个 attempt 一个 trace"的 v2 方案见 §4.3，只有需要"失败也有链接"时才值得做。
5. **默认关闭，内容默认不上送。** `LANGFUSE_TRACING_ENABLED=false` 时行为与当前完全一致；内容采集分 `none|redacted|full` 三档，默认 `none`（只发 ID、版本、Token、耗时、工具名、错误码），等 PRD 数据范围确认（PRD-V1.1.md:435 开放问题）后再提档。
6. **上报失败不影响业务**（AC-11）：agent 侧短超时 `forceFlush` + 自建失败 spool，backend 只在业务事务里写 `trace_id`/上报状态，绝不在事务内 `await` 网络；补报用独立命令重放 spool。
7. **评估指标的权威口径留在 backend**：需求方要用"每次任务的各个步骤 API 调用次数 + Token"评估 agent。调用次数与费用已有权威记账（`task_execution_calls` 每行一条模型/搜索调用，含 `chargedTokens`/`tokensKnown`，插入点 `backend/src/execution-control.ts:247`），业务页面按 attempt/step 汇总；trace 根 span 只冗余写同一组计数（`apiCalls`/`toolCalls`/`tokens`）便于 Langfuse 侧交叉核对，两边口径必须在验收时对齐，Langfuse 不作为统计主源。
8. **成本口径不搬进 Langfuse 当账**：只传 `usageDetails`（Token），不传 `costDetails`（Langfuse 成本按 USD/其价格表推导，与 `TASK_MODEL_PRICING_*` 的 CNY 保守估算不是同一口径）。业务成本仍以 backend 记账为准，避免 AC-10 要求的"未知成本不伪记为零/不重复统计"被 Langfuse 侧数字污染。

## 1. 需求对照

| 需求来源                 | 要求                                                                                   | 本设计响应                                                                                                                                                                              | 验收方式                                                           |
| ------------------------ | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| PRD-V1.1.md:252-259 §4.8 | 任务/尝试/步骤/研究授权/候选/选择/模型/工具/记忆/策划版本/审核/素材/发布操作可关联回查 | trace 根 span `metadata` 写 `taskId/attemptId/stepId/inputSnapshotId/runId`，`session.id=taskId`；研究分派、工具调用作为子 span；版本字段（prompt/toolPolicy/config/skills）进 metadata | 单条 trace 能反查 attemptId 与 stepId                              |
| 同上                     | 同任务可有多个 Trace                                                                   | 每次 agent 运行独立 trace，`session.id` 聚合；实验 arm 用 tag `experiment:<id>` 同组                                                                                                    | 在 Langfuse Sessions 视图看到同任务多条 trace                      |
| 同上                     | 记录各轮研究模式、耗时、错误、实际配置、Token、可获得成本                              | generation span 带 `usageDetails`；run span 带 `durationMs`、错误码、config 版本；研究分派 span 带研究模式/授权 ID                                                                      | trace 内可见 token 合计与错误                                      |
| 同上                     | 未知成本标记未知，不伪记为零，避免重复统计                                             | 不写 `costDetails`；metadata 写 `costBasis='none'` 或 `sdk_estimate_usd`；CNY 保守估算只留在 backend `execution_cost_*`                                                                 | 抽查 trace 不出现 0 成本，业务成本表不变                           |
| 同上                     | 控制台展示摘要及 Cloud 链接，Cloud 权限独立配置                                        | API 返回 `traceUrl`（无密钥，仅有 projectId），前端按钮直接打开；Langfuse 账号独立，不复用业务角色                                                                                      | 点击可达；业务角色不自动获得 Cloud 访问                            |
| 同上                     | 上报前排除密钥、平台凭据、不必要个人信息                                               | `mask` + 白名单字段；不采集 prompt 正文/system prompt/页面原文/记忆正文/stderr；不写 `user.id`                                                                                          | 抓包与导出 JSON 检查无 `sk-`/`pk-`/`Bearer`/`ANTHROPIC_AUTH_TOKEN` |
| AC-10                    | 可追溯且密钥不进入界面和 Cloud                                                         | trace URL 只含 projectId + traceId；PK/SK 只在 agent env                                                                                                                                | 前端 bundle/HTML 与 Langfuse payload 均无密钥                      |
| AC-11                    | 观测故障留痕，不改业务状态、不重复抓榜/研究/发布                                       | spool + `observability_state` 列；上报失败仅记录，不改任务/尝试状态、不触发重跑                                                                                                         | 断网演练：任务照常完成，状态列显示 failed                          |
| AC-13                    | 对照实验可比较                                                                         | 同一实验按 arm 打 tag，指标口径与 `execution_calls` 记账一致                                                                                                                            | 实验页按 arm 汇总                                                  |
| api-contract.md:153      | history/sourceRefs/scores.source/traceUrl 中无密钥/内部推理                            | 同上；trace 内不写推理过程（thinking 文本），只写分类与计数                                                                                                                             | 抽查                                                               |
| PRD-V1.1.md:381          | 本期不新增自建 Langfuse                                                                | 只接 Cloud；base URL 可配，不引入 compose/自托管                                                                                                                                        | 部署清单无新增服务                                                 |

## 2. 现状事实（实现基线）

- **执行主链**：`backend/src/agent-task-executor.ts:780-930` 组装 `AgentRunCheck` → `client.runSupervisor/runEditorial` → 同一事务写入 `metadata.modelUsage` 计价（`:874-879` 写 `executionCalls.sdkSessionId`）、`structuredOutputDiagnostic`（`:866-872` 写 `executionSteps.runtimeMetadata`）。trace 元数据必须插在同一事务点，避免"上报成功但业务没落库"。
- **attempt 创建**：`backend/src/task-execution-service.ts:433`（任务执行）、`backend/src/research-command-service.ts:394`（研究命令）。
- **映射层占位**：`backend/src/execution-model.ts:42`（attempt `traceUrl: null`）、`:95`（step `traceUrl: null`）。
- **契约已有字段但无来源**：`shared/src/domain.ts:197`（ExecutionAttempt.traceUrl）、`:480`（AgentStep.traceUrl）、`:599`（Experiment.traceUrl）；`shared/src/schemas/review.ts:77` 与 `shared/src/schemas/research.ts:113` 已有 `traceId: id.nullable()`，当前 `agent/src/agents/shared/editorial-workflow.ts:182,314` 恒为 `null`、`agent/src/agents/research/workflow.ts:463,1242` 写的是 `request.runId`（调用 ID，不是 Langfuse trace ID）——语义需要在本期统一。
- **前端占位**：`frontend/src/pages/Workspace.tsx:85` 禁用按钮"Langfuse 详情待接入 ↗"；attempt/step 展示在 `frontend/src/pages/TaskExecution.tsx:377` 起。
- **配置预留**：`.env.example:110-113` 已列 `LANGFUSE_PUBLIC_KEY/SECRET_KEY/BASE_URL`，注释明确"当前不会自动上传 Trace"。
- **数据库**：`backend/src/schema.ts:458`（execution_attempts）、`:588-626`（execution_steps）、`:1487-1517`（task_execution_calls）均无 trace 列；迁移已到 `backend/drizzle/0030_content_handoff.sql`。
- **子进程边界**：`agent/src/model-config.ts:45-83` 白名单；`agent/src/egress-environment.ts` 只影响子进程代理，**父进程网络不受影响**（这是父进程可直连 Cloud 的前提）。
- **健康/契约校验**：agent HTTP 服务是原生 `node:http`（`agent/src/service.ts:380-470`，非 Fastify），可直接读请求头；`backend/src/agent-client.ts:88-104` 在 `post()` 里统一构造 headers，加 trace 头只有一处改动。
- **仓库状态**：基线 `f8a32e4`，工作区已有大量未提交修改；本设计不触碰这些文件。

## 3. 技术选型与不采用的路径

| 路径                                                                                         | 结论                 | 原因                                                                                                                                       |
| -------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `@langfuse/tracing` v6 + `@langfuse/otel` v6（OTLP/HTTP，`x-langfuse-ingestion-version: 4`） | 采用                 | Cloud 已是 v4；v6 自动带 v4 头，默认 gzip、批量导出、mask、exportMode 可调                                                                 |
| 旧 `POST /api/public/ingestion`                                                              | 不用                 | Cloud 自 2026-11-16 起 v4-only，legacy ingestion 已移除                                                                                    |
| 自托管 Langfuse                                                                              | 不用                 | PRD 明确本期不新增自建；且 v6 要求服务端 ≥ v4.59.0                                                                                         |
| `@arizeai/openinference-instrumentation-claude-agent-sdk` 自动埋点                           | 不用（至少 v1 不用） | 需在 SDK 子进程内生效并出网；当前子进程 env 白名单 + egress 代理会拦截；且自动埋点会整包上报 prompt/工具结果，违反"数据范围待确认"的默认档 |
| 在 backend 内建 OTel trace                                                                   | 不用                 | 业务事务与观测网络耦合；backend 也没有运行时长/轮次信息，trace 会变成"空壳"                                                                |
| Langfuse Prompt Management / Datasets / Evaluators                                           | 不用                 | 本期只做可观测性，prompt 版本仍以仓库内常量与 `configVersion` 为准                                                                         |

版本与平台约束：`@langfuse/*` v6 需要 Node ≥ 22（仓库 `.nvmrc` 24.14.0、engines `>=24.14.0 <25`，满足）；仅支持 OTLP/HTTP（JSON/protobuf），不支持 gRPC；Cloud 与自托管 v4 的 OTLP 端点均为 `/api/public/otel`。

## 4. 架构与数据流

### 4.1 组件图

```
backend (Fastify/Drizzle)                     agent (node:http, 父进程)                Langfuse Cloud
  ├─ 派发 run ────────── HTTP ───────────────▶ service.ts
  │   (attemptId/stepId/runId)                  ├─ 打开 trace（root span: agent.run）
  │                                             ├─ for await SDK message ── llm/tool 子 span
  │                                             ├─ research 子运行 ──────── research.dispatch
  │                                             ├─ 关闭 span + forceFlush ─ OTLP/HTTP ──▶ /api/public/otel
  │◀──── run 元数据 {trace:{id,url,state}} ─────┘
  ├─ 事务写 execution_steps.langfuse_trace_id / trace_url / state
  └─ API 返回 traceUrl ──▶ 前端 "Langfuse 详情 ↗"
```

### 4.2 v1：agent 生成 trace

- 每次 `runSupervisor` / `runEditorial` 调用创建一个 root span（`startObservation('agent.run', ..., {asType:'agent'})`），trace ID 由 OTel 生成。
- root span 关闭后取 `span.traceId`；trace URL 优先用 `new LangfuseClient().getTraceUrl(traceId)`（`@langfuse/client`，异步，内部按 API key 解析 projectId，避免重复配置）。该调用可能触网（首次解析 projectId 后会复用），失败/超时时回退拼 `${LANGFUSE_BASE_URL}/project/${LANGFUSE_PROJECT_ID}/traces/${traceId}`，两者都不可用则只回传 `id` 不回传 `url`。
- 运行结束返回 `metadata.trace = { id, url, exportState }`；`exportState` 来自 `forceFlush()` 结果（默认最多等 `LANGFUSE_EXPORT_WAIT_MS=2000`，超时记 `failed` 但不影响结果）。
- backend 在既有的结果事务里写 step 行；attempt 行补 `trace_id/trace_url`（取该 attempt 首个 root step 的值，后续不覆盖）。
- 缺点：进程崩溃、SDK 抛错、Cloud 不可达时拿不到 trace ID，UI 只能显示"未生成"。`exportState=failed` 的 spool 记录可用于补报。

### 4.3 v2（可选，仅当需要"失败也有链接"）

- backend 在创建 attempt 时生成 `traceId`（32 hex）并持久化，通过 `traceparent` 头（`00-<traceId>-<spanId>-01`，spanId 可用固定占位，Langfuse 文档明确支持用假 spanId + `parentSpanContext` 关联外部 ID）传给 agent；agent 每个 run 用 `parentSpanContext` 挂到同一 trace。
- 代价：同一 trace 内会出现多个 root 级 observation（各 run 之间不嵌套），Langfuse 时间线可读但树不完整；且需要给 `AgentRunRequest`/`EditorialRunRequest` 或 client 头加传递通道。
- 建议：先按 v1 上线，等 AC-11 演练证明"失败也要能点开链接"再评估 v2。

### 4.4 为什么不是"一个 attempt 一个 trace"（v1 即按 run 切分）

- run 之间在 agent 侧是独立 HTTP 调用，跨调用共享一个 root span 需要持久化 spanId 并处理"root 不存在"的展示问题；
- PRD 只说"同一任务可以有多个 Trace"，未要求 attempt 内单 trace；
- 每 run 一个 trace 时，`durationMs`、Token、错误天然落在 trace 根上，对照实验（AC-13）按 run 比较更直接。
- UI 侧：attempt 的链接指向首个 step 的 trace，并附"按任务查看全部轨迹"，task 页用 `session.id=taskId` 聚合。

## 5. Span 设计

| span 名称                                | 类型       | 来源位置                                                        | 关键属性                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------- | ---------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent.run`                              | agent      | `agent/src/service.ts` run 分支包裹                             | `session.id=taskId`、`trace.name='agent.run'`、tags `mode=agent`（或 `mode=mock`）、`role=supervisor` 或 `role=content` 或 `role=review`；metadata：`taskId/attemptId/stepId/inputSnapshotId/runId/attemptNo/experimentId?/configVersion/promptVersion/toolPolicyVersion/researchVersion/skills`；input 仅在 `full` 档写入（截断 8KB） |
| `sdk.session`                            | span       | `agent/src/agents/supervisor/runtime.ts` 建会话后               | metadata：`maxTurns`、`model`、`tools[]`、`outputFormat=json_schema`；不含 prompt                                                                                                                                                                                                                                                      |
| `llm.turn`                               | generation | `agent/src/agents/supervisor/runtime.ts:286-300` assistant 消息 | `model=message.model`、`usageDetails={input,output,cache_read,cache_creation,total}`、`completionStartTime`；input/output 仅 `full` 档；按 `message.id` 去重（与现有 `observedUsage` 同键，取最大值）                                                                                                                                  |
| `tool.<toolName>`                        | tool       | assistant 消息里的 `tool_use` 块                                | `tool_use.id`、`parentCallId`；`input` 仅记字段名与字节数，`output` 仅记状态/错误码；工具名走白名单（研究工具 + MCP 媒体工具 + Agent）                                                                                                                                                                                                 |
| `tool.Agent`（子 agent 子树根）          | agent      | 外层 assistant 的 `Agent` 工具调用                              | 与其它工具同源，但类型为 `agent`；其子树承载该子 agent 自己的 `llm.turn` / `tool.*`，`metadata.agent` 取 `task_started.subagent_type`（如 `research`）                                                                                                                                                                                 |
| `research.dispatch`                      | agent      | `agent/src/agents/research/workflow.ts` 入口                    | `authorizationId`、研究模式、`parentToolUseId`；子 span：`research.search`、`research.analyze`                                                                                                                                                                                                                                         |
| `output.validate`                        | span       | `agent/src/agents/supervisor/runtime.ts` structured output 校验 | `attempts`、`diagnostic.code`（已有诊断结构）                                                                                                                                                                                                                                                                                          |
| `editorial.content` / `editorial.review` | span       | `agent/src/agents/shared/editorial-workflow.ts`                 | `revisionRound`、`configVersion`、`contentId/reviewResultId`                                                                                                                                                                                                                                                                           |
| `export.flush`                           | span       | 关闭时                                                          | `exportState`、`durationMs`、`spooled`                                                                                                                                                                                                                                                                                                 |

子 agent 嵌套（2026-11-17 实测）：SDK 默认只把子 agent 的工具块回传父进程；传 `forwardSubagentText: true` 后，子 agent 的 `assistant`（thinking/text/tool_use）与 `user`（tool_result）消息会带 `parent_tool_use_id` 流入主消息流，`usage` 也在其中。runtime 据此把子 agent 的轮次与工具挂到对应 `tool.Agent` 的 span context 下（`parentSpanContext`），不改变采集内容——仍然只发 ID、模型、Token、工具名与成败。该开关只在开启观测时传，关闭时不加，避免无谓的消息放大。

采集原则（默认 `none` 档）：

- **只发**：ID、角色、版本号、模型名（`deepseek-v4.1-flash`）、Token 数、耗时、重试/错误码、工具名、`observationErrors` 计数、`turns`。
- **不发**：system prompt、用户任务正文、研究页面原文、候选/文案正文、记忆正文、SDK stderr、CLI 原始日志、`thinking`/reasoning、任何密钥或 cookie。
- `redacted` 档：以上正文脱敏后按白名单字段发送（手机号/邮箱/URL token/长数字串替换）；`full` 档需在 PRD 数据范围确认后显式开启，且仍经过 `mask`。
- 关闭 `mediaUploadEnabled`（默认 true），防止 base64 图片/音频被自动抽取上传。

计数指标（评估 agent 用，`none` 档也必须有）：

- 根 span `agent.run` 的 metadata 冗余写：`apiCalls`（本次 run 的 `llm.turn` 数，= 模型请求数）、`toolCalls`（`tool.*` span 数）、`researchDispatches`、`tokens: {input, output, cacheRead, cacheCreation, total}`、`durationMs`、`turns`、`observationErrors`。
- 每次 `llm.turn` 自带 `usageDetails`，因此在 Langfuse 里可以直接看到"哪一次调用、多少 token、多久"，但**别再在 trace 里重新聚合成本**（见 §11）。
- 业务页面的"每步调用次数/Token"来自 `task_execution_calls`（一次 `kind=model|search` 调用一行）与 `metadata.modelUsage`，不依赖 trace 是否上报成功——Cloud 挂掉时评估表仍然完整，这也是 AC-11 的要求。

代码草图（仅示意放置点，不是最终实现）：

```ts
// agent/src/service.ts（run 分支内，仅当 observability.enabled）
const run = tracer.startRun({ taskId, attemptId, stepId, runId, role });
const result = await (options.run ?? runSupervisor)(context, { ...runOptions, trace: run });
const flushed = await run.finish({ state: result ? 'completed' : 'failed' });
send(200, AgentRunResponseSchema.parse({ ..., result: { ...result, metadata: { ...result.metadata, trace: flushed } } }));
```

```ts
// agent/src/agents/supervisor/runtime.ts consume 循环内
options.trace?.session(sessionId, base.model);
for await (const message of session!) {
  if (message.type === 'assistant') options.trace?.turn(message); // 内部按 message.id 去重
  if (message.type === 'result') options.trace?.result(message);
}
```

## 6. 配置

新增（`.env.example` 在 110-113 行现有段落后追加，注释写清"关闭时零网络行为"）：

| 变量                                            | 默认                            | 归属                          | 说明                                                                                                                      |
| ----------------------------------------------- | ------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `LANGFUSE_TRACING_ENABLED`                      | `false`                         | agent                         | 总开关；false 时不建 provider、不导出、不 flush                                                                           |
| `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY`   | 空                              | **仅 agent**                  | 缺失且 enabled=true 时启动失败（fast fail），不静默降级                                                                   |
| `LANGFUSE_BASE_URL`                             | `https://cloud.langfuse.com`    | agent（后端只用于回退拼链接） | 区域不同则改这里；不得带路径/查询                                                                                         |
| `LANGFUSE_PROJECT_ID`                           | 空                              | agent / backend（可选）       | 回退拼接 `${base}/project/${id}/traces/${traceId}`：agent 侧用于 `getTraceUrl()` 失败，backend 侧用于历史数据回填；非密钥 |
| `LANGFUSE_TRACING_ENVIRONMENT`                  | `development` / `production`    | agent                         | Langfuse environment 过滤                                                                                                 |
| `LANGFUSE_RELEASE`                              | git commit 短号                 | agent                         | 便于按版本比较                                                                                                            |
| `LANGFUSE_CAPTURE_CONTENT`                      | `none`                          | agent                         | `none` / `redacted` / `full` 三档                                                                                         |
| `LANGFUSE_EXPORT_WAIT_MS`                       | `2000`                          | agent                         | 单次运行结束等待 flush 的上限；超时记 `failed`，不抛错                                                                    |
| `LANGFUSE_FLUSH_AT` / `LANGFUSE_FLUSH_INTERVAL` | `20` / `5`（秒）                | agent                         | 沿用 SDK 语义                                                                                                             |
| `LANGFUSE_SPOOL_DIR`                            | `artifacts/observability/spool` | agent                         | 导出失败落盘目录；与 `MEM0_HISTORY_PATH` 一样纳入备份说明                                                                 |
| `LANGFUSE_SAMPLING_RATE`                        | `1`（已确认固定 100%）          | agent                         | 0-1；实验期固定为 1，避免 arm 间样本不均；配置项保留，但不在本期调低                                                      |
| `LANGFUSE_RETENTION_DAYS`                       | `30`                            | agent / backend（展示）       | 仅用于前端"明细可能已过期"的判断；本地摘要不受影响（§16.1）                                                               |
| `LANGFUSE_CAPTURE_LEVELS`                       | 空（=none）                     | agent                         | 按级别开正文：`L2,L3` 等；非空时要求审批记录，否则启动失败（§16.2）                                                       |
| `LANGFUSE_CAPTURE_APPROVED_BY` / `..._AT`       | 空                              | agent                         | PRD 数据范围审批留痕；缺一不可（§16.2）                                                                                   |
| `LANGFUSE_HTTPS_PROXY`                          | 空（回退 `HTTPS_PROXY`）        | agent                         | 仅 trace 出网使用；与 `AGENT_EGRESS_PROXY` 互不影响（§16.3）                                                              |
| `LANGFUSE_STRICT_STARTUP`                       | `false`                         | agent                         | true 时 canary 失败即启动失败；默认 warn + 落 spool                                                                       |
| `LANGFUSE_SPOOL_MAX_MB`                         | `200`                           | agent                         | spool 上限，超限丢最旧并计 `spoolDropped`（§16.3）                                                                        |

约束：

- PK/SK **不出现在** 前端 bundle、API 响应、日志、trace URL；`getTraceUrl()` 只含 projectId。
- backend `.env` 读取只在 `backend/src/config.ts` 增 `observability: { url fallback }`，不读 PK/SK。
- 与 `AGENT_EGRESS_PROXY` 的关系：父进程不走 `createEgressEnvironment`；若部署环境只允许经代理出网，需要把 Cloud 域名加入代理放行，或按文档把 `HTTPS_PROXY` 注入 agent 进程（这是部署项，不是代码项，写进验收清单）。

## 7. 数据模型与迁移（`0031_observability_traces`）

```sql
ALTER TABLE execution_attempts
  ADD COLUMN langfuse_trace_id text,
  ADD COLUMN langfuse_trace_url text,
  ADD COLUMN observability_state text NOT NULL DEFAULT 'disabled',
  ADD COLUMN observability_error text,
  ADD COLUMN observability_attempted_at timestamptz;

ALTER TABLE execution_steps
  ADD COLUMN langfuse_trace_id text,
  ADD COLUMN langfuse_trace_url text,
  ADD COLUMN observability_state text NOT NULL DEFAULT 'disabled',
  ADD COLUMN observability_error text,
  ADD COLUMN observability_attempted_at timestamptz;

CREATE INDEX execution_steps_langfuse_trace_idx ON execution_steps (langfuse_trace_id);
```

- `observability_state`：`disabled | pending | exported | failed | spooled`；`pending` 用于"run 已派发但结果未回"。
- attempt 行：`trace_id/url` 取该 attempt **首个** root step 的值（`ON CONFLICT`/`COALESCE` 式写入，后到的 step 不覆盖）；`observability_state` 取该 attempt 内最差状态（failed > spooled > pending > exported > disabled）。
- 迁移只加列/索引，默认值让历史行自动为 `disabled`，回滚为 `DROP COLUMN`（无数据改写）。遵循仓库现有"仅临时测试实例验证、不直接改业务库"的做法，验收记录里注明未应用业务库。
- `task_execution_calls` 不新增列：`sdkSessionId/sdkToolUseId` 已足够把 call 与 trace 内的 tool span 对上（tool span 的 `tool_use.id` = `sdkToolUseId`）。

## 8. 契约与 API 变更

`shared/src/schemas/agent-service.ts:188-214` 的 `SupervisorRunResultSchema.metadata` 与 `shared/src/schemas/editorial-execution.ts:30-39` 的 `EditorialRunResponseSchema.metadata` 增加**可选**字段（保持向后兼容，旧 agent 响应仍可解析）：

```ts
trace: z.strictObject({
  id: z.string().regex(/^[0-9a-f]{32}$/),
  url: z.url().nullable(),
  exportState: z.enum(['exported', 'failed', 'skipped']),
}).optional();
```

- `shared/src/schemas/research.ts:113`、`shared/src/schemas/review.ts:77` 的 `traceId` 语义改为"Langfuse trace ID（32 hex，可为 null）"：`editorial-workflow.ts:182,314` 由 `null` 改为真实 traceId，`research/workflow.ts:463,1242` 由 `request.runId` 改为真实 traceId（调用 ID 仍在 `execution`/`request.runId` 里可查）。
- `ExecutionAttempt.traceUrl`、`AgentStep.traceUrl` 类型为 `string | null`。`Experiment.traceUrl` 取该实验任一分组的轨迹链接。
- 生成物：`npm run contract:generate` 重新生成 `shared/src/generated/*` 与 `docs/design/api-reference.md`；OpenAPI 里 `metadata.trace` 为可选，不破坏已有客户端。
- 前端：`frontend/src/pages/TaskExecution.tsx:377` 的 attempt/step 行显示"Langfuse 详情 ↗"（有 url 时新窗口打开，`rel="noreferrer noopener"`；无 url 时按 state 显示"未生成/上报失败，可补报"）；`Workspace.tsx:85` 的禁用占位替换为同样逻辑的链接。
- 评估视图（已确认）：业务页在 attempt/step 上直接展示"调用次数（`task_execution_calls` 行数，按 `kind=model|search` 分列）/ Token（`chargedTokens`）/ 耗时 / 错误码"，与 trace 计数并列；Langfuse 链接放在同一区域做单次下钻，不做业务侧统计的替代品。attempt 汇总用 `metadata.modelUsage` 与 calls 表交叉校验，不一致时以 calls 表为准并记一次 `observationErrors`（便于发现漏记）。

## 9. 失败、重试与补报（AC-11）

时序（单次 run）：

1. 结构校验失败/取消/超时：span 以 `level=ERROR` + `statusMessage=<错误码>` 结束，仍尝试 flush；业务结果按原逻辑返回错误。
2. `forceFlush()` 带 `LANGFUSE_EXPORT_WAIT_MS` 超时：成功 → `exported`；超时/异常 → 把该 trace 的 spans 序列化为 OTLP JSON 追加到 `spool/<date>/<traceId>.json`，状态 `spooled`；**永不抛给业务**。
3. backend 只按返回的 `exportState` 落库；spool 是 agent 本地文件，backend 不改业务状态。
4. 补报：`npm run observability:backfill --workspace=agent`（新脚本）读取 spool，按原 traceId 重发 OTLP；成功后把对应 attempts/steps 的 `observability_state` 从 `spooled` 更新为 `exported`，失败保留并打印原因。补报不重建 trace、不重复调用模型。
5. 观测写入失败也不改 `execution_attempts.status`/`execution_steps.status`（与现有 `onEvent` 抛错只计 `observationErrors` 的语义一致，`agent/src/agents/supervisor/runtime.ts:154-162`）。

实现要点：自建 `SpanExporter` 包装 OTLP exporter（`LangfuseSpanProcessor({ exporter })`），在 `export()` 失败时拿到原始 `ReadableSpan[]` 再序列化——比事后拼 JSON 可靠，且能用 SDK 的序列化规则。注意：自定义 exporter 会绕过 Langfuse 的批量字节上限，需要在包装层补一个大小上限（如 900KB/批）。

## 10. 隐私、脱敏与权限（AC-10）

- **mask**：`LangfuseSpanProcessor({ mask })` 统一作用于 input/output 与 metadata 值；规则：`sk-[A-Za-z0-9]{8,}`、`pk-[A-Za-z0-9]{8,}`、`Bearer\s+\S+`、`ANTHROPIC_AUTH_TOKEN=...`、`cookie/session/token=`、手机号、邮箱、长数字串（订单号/平台 ID 可选）。mask 后仍为空则丢字段。
- **白名单优先于黑名单**：span 属性由固定构造器生成，禁止把请求对象/上下文整体塞进 `metadata`（避免新字段带出正文）。
- **不公开 trace**：不调用 `setTraceAsPublic()`/`setActiveTraceAsPublic()`（一旦公开不可撤销，且与"Cloud 权限独立配置"冲突）。
- **不写 `user.id`**：运营人员身份用已有的 `requestedBy` 留在 backend 审计里，trace 侧仅用 `session.id=taskId`；如确需归因，写 `metadata.actorHash = sha256(teamId+actorId).slice(0,12)`。
- **权限**：Langfuse 项目成员单独邀请；业务角色（owner/operator）不映射到 Cloud 权限；Cloud 项目的数据保留期按合同配置。

## 11. 成本口径

- 只写 `usageDetails`：`input`、`output`、`cache_read`、`cache_creation`、`total`（来自 `assistant.usage`，与 `agent/src/agents/supervisor/runtime.ts:286-300` 现有累加一致；`result.modelUsage` 作为根 span 汇总）。
- **不写** `costDetails`，并在根 span metadata 写 `costBasis: 'none' | 'sdk_estimate_usd'`、`pricingVersion: null`。原因：Langfuse 成本以 USD 记账并按模型价格表推导，而仓库成本是 CNY 保守估算（`TASK_MODEL_PRICING_VERSION`，见 `.env.example:121-124` 注释），两套口径混用会造成"重复统计/伪零成本"。
- 若将来要接 Langfuse 成本报表：只在 `TASK_MODEL_PRICING_*` 明确币种换算后，用 `costDetails` 显式写入并标注 `currency`，同时保留业务侧账本为主账。

## 12. 实施步骤与改动清单

| 阶段                       | 内容                                                         | 主要文件                                                                                                                                                                                                                        | 完成标准                                                                      |
| -------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| P0 配置与骨架              | 依赖、开关、config 读取、provider 注册、doctor、关闭态零行为 | `agent/package.json`、`agent/src/observability/{config,provider,redaction,doctor}.ts` 及同名 `.test.ts`、`.env.example`                                                                                                         | `LANGFUSE_TRACING_ENABLED=false` 时 `npm run check` 全绿、无新增网络调用/日志 |
| P1 supervisor 埋点         | run/session/turn/tool/validate span                          | `agent/src/agents/supervisor/{runtime.ts,types.ts}`、`agent/src/service.ts`                                                                                                                                                     | 单测：假 SDK 流 → 断言 span 树与 usage 去重                                   |
| P2 editorial/research 埋点 | content/review/research 子 span、traceId 语义修正            | `agent/src/agents/shared/editorial-workflow.ts`、`agent/src/agents/research/workflow.ts`                                                                                                                                        | review/research metadata.traceId 为 32 hex；无 request.runId 混用             |
| P3 回传与落库              | metadata.trace、迁移 0031、事务内写入、traceUrl 映射         | `shared/src/schemas/agent-service.ts`、`shared/src/schemas/editorial-execution.ts`、`backend/src/schema.ts`、`backend/drizzle/0031_*.sql`、`backend/src/agent-task-executor.ts:860-930`、`backend/src/execution-model.ts:42,95` | 任务完成后 attempt/step 行有 traceId/URL；事务失败时不留"孤儿 trace"状态      |
| P4 控制台链接              | attempt/step/experiment 链接与失败态展示                     | `frontend/src/pages/TaskExecution.tsx`、`frontend/src/pages/Workspace.tsx`、`backend/src/config.ts`                                                                                                                             | 有链接时可以跳转 Cloud，缺少链接时显示对应提示                                |
| P5 失败与补报              | spool、backfill 脚本、状态列、演练                           | `agent/src/observability/spool.ts`、`agent/package.json` scripts、`backend` 状态更新                                                                                                                                            | 断网/错密钥演练：业务完成、状态 `spooled`、补报后 `exported`，无重复 trace    |
| P6 数据范围提档（可选）    | `redacted`/`full` 档与 mask 规则验收                         | `agent/src/observability/mask.ts`、文档                                                                                                                                                                                         | PRD 数据范围确认后单独评审                                                    |

**P0 已完成（2026-11-17）**：

- `agent/src/observability/config.ts`：`readObservabilityConfig(env)` 纯函数校验；关闭态不要求密钥；开启态校验 pk/sk 形态、https、production 的 `PROJECT_ID`、`CAPTURE_LEVELS` 审批门；`buildTraceUrl()` 与 Cloud 链接格式一致。
- `agent/src/observability/provider.ts`：`createObservability(config)` 创建 `LangfuseSpanProcessor` + `NodeTracerProvider`，`setLangfuseTracerProvider()` 绑定 Langfuse SDK，注册 AsyncLocalStorage 上下文；`mediaUploadEnabled:false`；采样率 <1 时才装 `TraceIdRatioBasedSampler`；关闭时返回 `null`，不注册任何东西。
- `agent/src/observability/redaction.ts`：两道防线中的第二道。`maskSensitiveData` 递归替换 `sk-*/pk-*/Bearer/ANTHROPIC_AUTH_TOKEN/DEEPSEEK_API_KEY`，深度与数组长度设上限。
- `agent/src/observability/doctor.ts`：`npm run observability:doctor --workspace=agent`，发一条无业务数据的 canary，`exportMode=immediate`，随后用 `GET /api/public/v2/observations?traceId=…` 轮询确认可见并打印 Cloud 链接；PROJECT_ID 缺失时自动读 `/api/public/projects`。
- 测试 15 项：config 边界、mask、假 OTLP 接收器（路径/ingestion version/Basic Auth/body 无密钥）、doctor 成功与失败路径。
- 真实 Cloud 冒烟已通过（US 区，2026-11-17）：doctor 输出 traceId `a8841440ece1ba5a9c547db0de0df75d`、`observations 1`、链接可打开。
- 尚未做：spool/backfill（P5）与 editorial/research 埋点（P2）。

**P1 已完成（2026-11-17）**：

- 挂载：`agent/src/server.ts` 启动时 `createObservability(readObservabilityConfig(process.env))` 并注入 service；SIGINT/SIGTERM 先 `service.close()`，再 `forceFlush()` + `shutdown()`，退出前把队列发完。
- 透传：`agent/src/service.ts` 的 `AgentServiceOptions.observability` 原样写入 `SupervisorRunOptions`，关闭时为 `null`，执行链路一条 span 都不建。
- 根 span：`agent/src/observability/run.ts` 的 `traceAgentRun(config, attrs, fn)`：`propagateAttributes` 写 traceName、`sessionId=taskId`、tags、metadata、environment，`startObservation(..., {asType:'agent'})` 后 `context.with(trace.setSpan(...))` 激活，确保子 span 落在同一条 Trace；句柄只暴露 `traceId`、`traceUrl`、`update()`。
- 子 span（`agent/src/agents/supervisor/runtime.ts`）：`sdk.session`（拿到 SDK session_id 后回填）；`llm.turn`（generation，按 `message.message.id` 去重、同 id 只更新取 max usage）；`tool.<name>`（assistant `tool_use` 与 user `tool_result` 按 `tool_use_id` 配对，只记 toolUseId/agent/是否报错，不记入参与结果）；`output.validate`（包住 structured output 校验与最终决策校验，失败写错误码）。
- 根 span 汇总：成功时写 `durationMs/turns/inputTokens/outputTokens/outputAttempts/researchDispatched/observationErrors/model/sessionId`；失败时 `level=ERROR` + `statusMessage=<错误码>`。
- 契约：`SupervisorRunResultSchema.metadata.trace`（可选 `{id,url}`，`id` 校验 32 位小写 hex），`npm run contract:generate` 已重跑。
- 测试：`agent/src/agents/supervisor/observability.test.ts` 用假 SDK 消息流 + 假 OTLP 接收器，断言根 span、父子关系、traceId 一致性、元数据与链接，并断言任务正文、模型正文、工具入参/结果与密钥都不出现在 payload；`npm test --workspace=agent` 333 项全绿，`npm run typecheck` 全仓通过。
- 开关：根 `.env` 设 `LANGFUSE_TRACING_ENABLED=true` 并重启 agent 即生效；关闭时行为与接入前完全一致。
- 尚未做：spool/backfill（P5）、editorial/research 埋点（P2）。

**P1.5 已完成（2026-11-17）：子 agent 嵌套**

- 实测（`agent/.probe-subagent.ts`，已删除）：默认只回传子 agent 的工具块；`forwardSubagentText: true` 后子 agent 的 `assistant`/`user` 消息带 `parent_tool_use_id`，`usage` 一并透出。
- `agent/src/agents/supervisor/runtime.ts`：`Agent` 工具调用建 `agent` 类型 span；子 agent 消息按 `parent_tool_use_id` 找到父 span，用 `parentSpanContext` 挂成子树；`task_started.subagent_type` 写入 `metadata.agent`；同一执行者相邻两轮之间关闭上一轮，得到逐轮耗时。
- 开关只在 `run`（观测开启）时传 `forwardSubagentText: true`；关闭时不传。
- 测试：`observability.test.ts` 增加子 agent 消息夹具，断言 `tool.Agent` 类型为 `agent`、子 agent 的 `llm.turn`/`tool.WebSearch` 的父 span 是 `tool.Agent`、`metadata.agent='research'`，且子 agent 正文/入参/结果不上送；`npm test --workspace=agent` 仍 333 项全绿。
- 仍缺：子 agent 内部的重试/失败详情（只有 `task_*` 生命周期与最终工具结果），以及 research 独立编排的 `research.dispatch`（P2）。

**P2 已完成（2026-11-17）：editorial 与 research**

- 契约：新增 `shared/src/schemas/observability.ts` 的 `TraceRefSchema`（32 位 hex + 可空 URL），在 `ContentAcceptedResult`、`ReviewMetadata`、`ResearchMetadata`、`EditorialRunResponse.metadata` 上加可选 `trace`；`contract:generate` 已重跑。
- agent：`agent/src/agents/shared/editorial-workflow.ts` 接受 `trace` 句柄，消费循环里建 `llm.turn`（按 `message.id` 去重、`metadata.agent` 区分主流程与子 agent）、`tool.<name>`（`Agent` 为 `agent` 类型）、`sdk.session` 收口；content 的装配结果保持原 metadata（`agent/src/agents/content/workflow.ts` 会用 `isDeepStrictEqual` 校验，多一个字段即 `CONTENT_RESULT_CHANGED`），review 的 `traceId` 写真实 Trace ID。
- agent：`agent/src/agents/research/workflow.ts` 的 `metadata.traceId` 由调用 ID 改为真实 Trace ID（无句柄时 `null`）；`agent/src/service.ts` 用 `traceAgentRun` 包住两条分支，`editorial.<kind>` 与 `research.run` 各成一条 Trace。
- backend：新增 `backend/src/observability-traces.ts` 的 `writeTraceColumns`，supervisor / editorial / research 三处共用；step 写自己的 Trace，attempt 只记首个，`failed/spooled` 不被覆盖。
- 修复：Langfuse 处理器的 `onEnd` 会先做异步脱敏，紧接着调用 `forceFlush` 可能看不到刚结束的 span（实测：只有根 span 的 editorial Trace 一个请求都没发出）；`agent/src/observability/provider.ts` 改为 flush 后等待 50ms 再补一次，避免最后一条 Trace 丢失。
- 测试：新增 `agent/src/agents/shared/editorial-trace.test.ts`（假 OTLP 接收器，断言根 span、traceId/URL、payload 无密钥与任务正文）；`npm test --workspace=agent` 334 项、backend 85 项全绿，typecheck 与 prettier 通过。
- 仍缺：research 的 dispatch 子调用（`createProductionResearch` 内部启动的子 agent）没有 root 句柄，`traceId` 记 `null`；P5 的 spool/backfill 未做。

**P3 已完成（2026-11-17）**：

- 迁移：`backend/drizzle/0031_observability_traces.sql` 给 `execution_attempts` 与 `execution_steps` 各加 `langfuse_trace_id`、`langfuse_trace_url`、`observability_state`（默认 `disabled`）、`observability_error`、`observability_attempted_at`，并为 `execution_steps.langfuse_trace_id` 建索引；`backend/src/schema.ts` 同步，`npm run db:migrate --workspace=backend` 已应用（applied 1）。
- 落库：`backend/src/agent-task-executor.ts` 在 supervisor 成功的同一事务里，把 `metadata.trace` 写进该 step 行；attempt 行用 `coalesce()` 只记录首个 Trace（后续步骤不覆盖），`failed/spooled` 状态不被降级回 `exported`。
- 接口：`backend/src/execution-model.ts` 的 `attemptModel` / `stepModel` 返回 `row.langfuseTraceUrl`，`ExecutionAttempt.traceUrl` 与 `AgentStep.traceUrl` 不再是恒 `null`。
- 控制台：`frontend/src/pages/TaskExecution.tsx` 每次执行显示"Langfuse 中查看本次执行轨迹 ↗"，每个步骤显示"该步骤轨迹 ↗"；agent 执行但关闭上报时显示"未开启轨迹上报"。
- 测试：`backend/src/execution-model.test.ts`（3 项：attempt 链接、未上报为 null、step 用自己的链接）；`npm test --workspace=backend` 85 项全绿，`npm run typecheck` 通过。
- 语义：本阶段 `observability_state=exported` 表示"已提交给 SDK 上报队列"，真实导出结果由 P5 的 spool/backfill 修正；上报失败不影响业务状态。
- 开关已置 `LANGFUSE_TRACING_ENABLED=true`（根 `.env`），重启 backend 与 agent 后新任务即产生 Trace 与链接。

配套文档：更新 `docs/design/README.md` 索引；新增 `docs/acceptance/langfuse-integration-<date>.md` 记录演练与"未应用业务库"说明。

## 13. 测试计划

- 单元：config 解析（开关/半配置/非法 URL）；mask 规则（各类密钥/PII/二进制/超长）；turn 去重（同 `message.id` 多次流式，取最大 usage）；spool 序列化/重放幂等。
- 契约：`metadata.trace` 可选性（旧响应仍解析）、traceId 正则、`contract:generate` 生成物一致。
- agent 服务：本地假 OTLP 接收器（`node:http`）断言路径 `/api/public/otel`、`x-langfuse-ingestion-version: 4`、Basic Auth、gzip、无 `sk-` 明文；关闭态断言"零请求"。
- backend：事务内写入失败/回滚时 trace 状态一致；attempt 状态取最差；`traceUrl` 为空/非空两种渲染。
- 浏览器验收覆盖任务执行与步骤的轨迹跳转，以及评测中心的 Cloud 项目入口。
- 真实 Cloud 冒烟（手动，具备 key 时）：`observability:doctor` 发 canary → v2 observations 查到 → 打印 trace URL 可打开；随后跑一次真实任务，确认 attempt/step 行有 URL 且不含密钥。
- 负向：错误密钥（401）、Cloud 超时、超大 span（截断）、并发 run 的上下文隔离（两个 run 同时跑，span 不串 trace）。

## 14. 风险

1. **SDK 依赖体积与 Node 版本**：`@opentelemetry/sdk-node` 及其传递依赖较重；需锁定版本并与 Node 24 的 `--experimental-*` 无关（当前无 flags）。
2. **全局 TracerProvider 冲突**：目前 agent 无其他 OTel 使用方；若将来加数据库/HTTP 自动埋点，需统一 provider 并避免 `setLangfuseTracerProvider` 与全局 provider 混用。
3. **并发 flush 放大延迟**：`forceFlush` 是全 provider 级，会顺带 flush 其他 run 的 span；用 2s 上限兜底，必要时改用 per-run 自定义 exporter 队列。
4. **Cloud 出网**：部署若只允许经 `AGENT_EGRESS_PROXY` 出网，需放行 Cloud 域名，否则每次 run 都会 `spooled`（安全但脏数据）。写进部署/验收清单。
5. **数据范围**：默认 `none` 档下 trace 的复盘价值有限（无正文），需要在 PRD 数据范围确认后提档，否则会"接了但不好用"。
6. **URL 依赖 projectId**：`getTraceUrl()` 需要有效 API key；密钥轮换/项目迁移后旧 URL 失效（trace 保留，链接 404）。文档需说明。
7. **Langfuse 保留期/配额**：Cloud 计划可能限制保留天数与数据量，长实验可能丢早期 trace；与 PRD 的"可回查"存在冲突，需确认计划。

## 15. 决策与待确认

**已确认（2026-11-17）**：

| 事项       | 结论                                                          | 影响                                                           |
| ---------- | ------------------------------------------------------------- | -------------------------------------------------------------- |
| trace 粒度 | 一次 run 一个 trace；attempt 链接取该 attempt 首个已上报 step | 走 §4.2 v1，不做 §4.3 的 traceparent 透传；失败运行无链接      |
| 采样       | 固定 100%                                                     | `LANGFUSE_SAMPLING_RATE=1`；AC-13 的 arm 对比样本完整          |
| 失败链接   | 不需要；留痕 + 可补报即可                                     | 不新增请求头/契约字段；失败时前端显示"未生成/上报失败，可补报" |
| 成本       | Langfuse 只记 Token，不记成本                                 | 不写 `costDetails`；CNY 账本以 backend 为准                    |
| 内容范围   | 默认 `none`，但必须带每步 API 调用次数与 Token                | 计数来自 `task_execution_calls` + `modelUsage`，不依赖正文     |
| 评估视图   | 业务页面看汇总，Langfuse 只做下钻                             | P4 增加调用次数/Token/耗时列；trace 计数用于交叉校验           |
| Cloud 环境 | 项目尚未创建                                                  | 先用本地假 OTLP 接收器验收；建好后只改 `.env`                  |

**仍未决（阻塞"对真实 Cloud 验收"，不阻塞 P0–P3 实现）**：

1. **Cloud 项目、地区、保留期与成员权限**（PRD-V1.1.md:435）：机制见 §16.1；需要你给出 region 与保留期数字。
2. **正文数据范围**：机制见 §16.2；需要你确认开放到哪一级（L2/L3）并留下审批记录。
3. **出网放行**：机制见 §16.3；需要运维把 Cloud 域名加进放行单，否则每次 run 都会落 spool。

## 16. 三件外部设定的设计（不阻塞 P0–P3）

原则：Cloud 项目、数据范围、网络都当作**部署期配置**处理——代码只依赖"能力开关 + 自检命令"，不写死项目、地区、保留期；任何一项没就绪，行为是"关闭或降级并留痕"，不需要改代码。

| 外部事项  | 配置                                                                       | 自检                                          | 没就绪时的行为                                                  |
| --------- | -------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------- |
| 项目/地区 | `LANGFUSE_BASE_URL`、`LANGFUSE_PROJECT_ID`、`LANGFUSE_TRACING_ENVIRONMENT` | `observability:doctor` canary                 | 缺 key 且 enabled → 启动失败；region 错 → canary 报错并落 spool |
| 保留期    | `LANGFUSE_RETENTION_DAYS`（按合同填）                                      | 前端按天标灰                                  | 明细过期，本地摘要仍可查                                        |
| 成员权限  | Cloud 侧邀请，无业务角色映射                                               | —                                             | 打不开链接，业务与上报都不受影响                                |
| 正文范围  | `LANGFUSE_CAPTURE_LEVELS` + `LANGFUSE_CAPTURE_APPROVED_BY/AT`              | `observability:inspect`（本地看真实 payload） | 未审批却想开正文 → 启动失败                                     |
| 出网      | `LANGFUSE_HTTPS_PROXY`（回退 `HTTPS_PROXY`）                               | `observability:doctor`                        | 落 spool；超过上限丢最旧并计数                                  |

### 16.1 项目、地区、保留期与权限

**已实测（2026-11-17）**：region=US（`https://us.cloud.langfuse.com`），服务端 v4.81.0（≥ v4.59，满足 SDK v6），项目 `My Project` / `cmwkdhxms07hrad0d87abqjwk`，组织 `youguo's Organization`；canary span `facbf0e447b8d7f9268f0f4d29d592f1` 在 4s 内可被 v2 observations 查到，链接为 `https://us.cloud.langfuse.com/project/cmwkdhxms07hrad0d87abqjwk/traces/facbf0e447b8d7f9268f0f4d29d592f1`。结论：pk/sk、region、OTLP 路径与 ingestion version 4 均可用，代码侧只剩"按 env 读取 + 生成 URL"。

- **地区只由 `LANGFUSE_BASE_URL` 决定**：URL 统一经一个 `buildTraceUrl(base, projectId, traceId)` 生成，不写死 `cloud.langfuse.com`；换 US/EU 只改 env。
- **环境隔离**：staging 与 production 各一个 Cloud 项目；`LANGFUSE_TRACING_ENVIRONMENT` 标注来源。`enabled=true` 且 `environment=production` 但 `LANGFUSE_PROJECT_ID` 为空时拒绝启动——防止生产 trace 落进测试项目、也防止拼不出链接。
- **canary 自检（一条命令验证四件事）**：`npm run observability:doctor --workspace=agent` 发送 1 条 `observability.canary` span（无业务数据、`exportMode=immediate`），HTTP 2xx 即视为被接收（v4 返回的是 ingestion job，不含 `partialSuccess` 字段），随后用 `GET /api/public/v2/observations?fields=core,basic,usage&traceId=<id>` 复查可见性，一次覆盖：base URL/region、pk/sk、`x-langfuse-ingestion-version: 4`、出网。只在手动/CI 跑，不进请求路径，不产生业务 trace。
- **读 API 的坑（2026-11-17 实测）**：v1 `GET /api/public/traces/{id}` 已于 2026-11-16 移除，返回 410（提示改用 `GET /api/public/v2/observations?fields=core,basic,usage&fromStartTime=..&toStartTime=..`，支持 `traceId` + `limit` 过滤）；`GET /api/public/v2/traces/{id}` 是 404。任何"校验 trace 是否存在"的逻辑都必须走 v2 observations，不能走 traces 端点。
- **链接生成不依赖读 API**：`@langfuse/client@6.1.1` 的 `getTraceUrl(traceId)` = `${base}/project/${projectId}/traces/${traceId}`，projectId 由 `getProjectId()` 调 `GET /api/public/projects` 得到并缓存（实测该端点 200，返回 `data[0].id`）；失败时回退 env `LANGFUSE_PROJECT_ID`。
- **保留期用"本地永久摘要 + Cloud 明细"兜底**：`task_execution_calls`、`modelUsage`、上报状态永久留在业务库；超过 `LANGFUSE_RETENTION_DAYS` 后前端把链接标灰并提示"明细可能已过期，摘要仍可查"。这样 PRD 的"可回查"不依赖 Cloud 保留期，Cloud 只承担下钻。
- **换项目/换 region 不迁移历史 trace**：每行同时存 `langfuse_trace_id` 与 `langfuse_trace_url` 快照；链接优先用快照，快照缺失再按当前配置重拼；文档写明旧链接迁移后 404，历史以本地摘要为准。
- **权限不映射业务角色**：Cloud 成员按人邀请（独立账号体系），服务端 key 只在 agent env；backend 只读非密钥的 `LANGFUSE_PROJECT_ID` 拼链接。补一份 `docs/runbooks/langfuse-cloud-setup.md`：建项目 → 取 pk/sk → doctor → 配 env → 邀请成员 → 设保留期 → key 轮换（双 key 过渡 → doctor 复验 → 删旧 key）。

### 16.2 正文数据范围（先把"发什么"变成可审批的字段集合）

- **分级代替字符串开关**：每个 span 字段在构造器里标注级别——L0 密钥/凭据（永不上送）、L1 个人身份（默认哈希或丢弃）、L2 业务正文（任务、研究原文、候选、记忆）、L3 运营公开内容（已发布文案）。`LANGFUSE_CAPTURE_LEVELS=L2,L3` 决定上送集合；默认空 = `none`，与已确认决策一致。
- **两道 mask + 残留扫描**：构造时按字段类型脱敏（URL token、手机号、邮箱、长数字串），SDK `mask` 兜底；发送前再扫一遍 `sk-`/`pk-`/`Bearer `/`ANTHROPIC_AUTH_TOKEN`，命中则整字段丢弃并计 `redactionDropped`；脱敏后为空的字段不发。
- **审批闸门**：`LANGFUSE_CAPTURE_LEVELS` 非空时要求 `LANGFUSE_CAPTURE_APPROVED_BY` 与 `..._AT` 同时存在，否则 enabled 启动失败——把 PRD"发送真实业务数据前确定"变成代码约束，而不是口头约定。
- **先看后发**：`npm run observability:inspect --workspace=agent -- --last` 把"将要发送的 payload"脱敏后写本地文件，评审看实际字节再决定开档，全程不连 Cloud。
- **可解释性**：每条 trace 的 metadata 记 `capturePolicy={levels, maskVersion}`，档位切换后旧 trace 仍能说清当时发了什么。

### 16.3 出网

- **只从 agent 父进程出网**：目标是 `${LANGFUSE_BASE_URL}` 的 443，`POST /api/public/otel`，无入站。SDK 子进程完全不需要网络策略变更（它的 env 白名单本来就不含 `LANGFUSE_*`）。
- **不要把 `AGENT_EGRESS_PROXY` 指给 trace**：该变量是给 SDK 子进程的；trace 走 `LANGFUSE_HTTPS_PROXY`（回退 `HTTPS_PROXY`），并在 `NO_PROXY` 里排除内网地址，二者互不影响。
- **代理由我们自己的 exporter 处理**：既然要为 spool 写自定义 `SpanExporter`，就用 undici `ProxyAgent` 作 dispatcher 直接 POST，不依赖 OTel exporter 的代理行为（否则不同版本行为不一致，很难在验收里复现）。
- **启动降级链**：enabled 但 canary/连接失败时默认"warn + 继续（落 spool）"，只有 `LANGFUSE_STRICT_STARTUP=true` 才 fail fast（CI、生产变更演练用）。
- **spool 背压**：`LANGFUSE_SPOOL_MAX_MB`（默认 200）+ 按天轮转；超限丢最旧并累加 `spoolDropped`；状态接口暴露 `spooled / spoolDropped / lastError`，避免出网被堵时把磁盘写满还没人发现。
- **运维放行单**：域名、端口 443、`POST /api/public/otel`、来源仅 agent 主机；验收证据 = `observability:doctor` 输出 + 一条 canary trace 的链接。

## 17. 与自研执行记录的边界（去重结论）

原则：Langfuse 负责"过程"，PostgreSQL 负责"事实、钱和状态"。逐项对照本仓库实现后，真正与 Langfuse 重复的只有三类写入，已删除；其余记录不是观测副本，删了会破坏预算、计费或幂等，保留。

| 原记录                                                    | 本仓库位置                                                                   | 处理                 | 理由                                                                                                |
| --------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------- |
| 每步 SDK 消息分类诊断（`metadata.sdkTrace`）              | `backend/src/agent-task-executor.ts` 写入 `execution_steps.runtime_metadata` | **删除落库**         | 观测明细由 Trace 承担；agent 侧失败诊断仍保留在错误对象里，不落业务库                               |
| 每步 Supervisor 事件流（`metadata.events`）               | 同上                                                                         | **删除落库**         | 全仓无读取方；时间线与状态流转看 Trace                                                              |
| 页面上的完整调用列表（成功+失败）                         | `frontend/src/pages/TaskExecution.tsx`                                       | **改为只列失败调用** | 成功调用在 Cloud 里看；失败调用是业务异常审计，必须本地可见                                         |
| 每次调用的 token/费用台账（`task_execution_calls`）       | `backend/src/execution-control.ts`、`backend/src/execution-pricing.ts`       | 保留                 | 预算闸门（`Execution Budget Manager`）与 CNY 账本的唯一事实来源，异步上报的 Langfuse 不能做实时限额 |
| 工具授权校验用的 `toolName`/`sdkToolUseId`/`parentCallId` | `backend/src/research-execution-service.ts`                                  | 保留                 | 研究工具范围校验与重试幂等，属业务规则                                                              |
| 步骤耗时与 active 时长                                    | `execution_steps.duration_ms` / `execution_attempts.active_elapsed_ms`       | 保留                 | 预算的"有效执行时间"与页面进度                                                                      |
| 错误码与重试次数                                          | `execution_steps.error`、`execution_calls.error`、`retry_count`              | 保留                 | 自动重试与终止策略的输入                                                                            |
| 任务/审核/发布/预算状态                                   | `tasks`、`review_*`、`publication_*`                                         | 保留                 | 业务状态，PRD 明确不属于观测                                                                        |

判据：如果一条数据被业务逻辑读取（限额、重试、校验、状态机），它就属于业务库；如果只被人拿来看过程，它属于 Langfuse。按此判据，本仓库不存在"与 Langfuse 完全重复的完整日志表"——所谓自研观测，多数同时是预算与审计账本。

## 参考

- Langfuse JS/TS SDK v6 与 Trace URL：<https://langfuse.com/docs/observability/features/url>、<https://langfuse.com/docs/sdk/typescript>
- Langfuse v4（Cloud 2026-11-16 起 v4-only，legacy ingestion 移除）：<https://langfuse.com/changelog/2026-08-17-langfuse-v4>、<https://langfuse.com/docs/v4>
- Trace IDs & 分布式追踪（外部 ID 关联）：<https://langfuse.com/docs/observability/features/trace-ids-and-distributed-tracing>
- Claude Agent SDK 集成（本期不采用的自动埋点方案）：<https://langfuse.com/integrations/frameworks/claude-agent-sdk-js>
- 包类型定义（核实用例）：`@langfuse/tracing@6.1.1`、`@langfuse/otel@6.1.1` 的 `dist/index.d.ts`
