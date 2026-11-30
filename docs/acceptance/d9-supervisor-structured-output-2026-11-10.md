# Supervisor structured_output 缺失排查与修复

最新实际结果：已按用户明确授权记录到真实错误引用值，纠正后成功取得并持久化 `structured_output`，任务进入等待选题，见[具体引用值与真实成功记录](d9-supervisor-reference-values-2026-11-10.md)。下文各阶段的失败与限制保留为历史现场。

2026-11-10，Asia/Shanghai。按用户要求检查 SDK 配置、工具可见性、权限 hooks 和结果生成。本轮没有调用真实供应商 API，没有调整业务库、实际 `.env` 或任务预算。

## 定位结果

本项目固定 SDK 为 `@anthropic-ai/claude-agent-sdk@0.3.311`，原配置通过 `agent: 'supervisor'` 指定主 Agent，同时设置其 `agents.supervisor.tools=['Agent']`。`outputFormat` 已传入，SDK 会转成 `--json-schema`；`allowedTools` 虽包含 `StructuredOutput`，指定主 Agent 的工具清单仍会将它排除。

使用真实安装的 SDK 与原生 CLI，连接本地 loopback 模拟 Anthropic Messages API，记录实际请求工具名和 SDK 结果字段，得到以下对照：

| 配置                                                  | API 请求提供 StructuredOutput | SDK 最终有 structured_output     |
| ----------------------------------------------------- | ----------------------------- | -------------------------------- |
| 原主 Agent 仅有 Agent                                 | 否                            | 否                               |
| 仅在全局 tools 添加 StructuredOutput，主 Agent 不变   | 否                            | 否                               |
| 主 Agent tools 改为 Agent、StructuredOutput，全局不变 | 是                            | 是                               |
| 主 Agent 修复后，先提交错误榜单引用再提交正确引用     | 是                            | 是，错误调用先被 PreToolUse 拒绝 |

这确认了原配置存在可复现的工具可见性缺陷，足以解释已观察的缺失字段。修复仅将主 Agent 的工具清单改为 `['Agent', 'StructuredOutput']`，不增加网页、文件、Shell 或其他业务能力；保留宿主 Schema 和语义校验、输出次数、租约、预算及发布约束。

本地 API 使用固定响应，因此证明的是 SDK 配置与结果生成链路。尚未重新验证真实 DeepSeek 是否会正确选择工具并产生符合业务契约的内容；不能把离线成功当作供应商联调通过。

## 安全诊断

新增 `SupervisorSdkTraceSchema` 及运行时观察器，保存初始化工具分类、助手内容块类型、停止原因分类、最终结果字段白名单、结果 subtype、StructuredOutput 请求／允许／拒绝次数，以及 stderr 错误分类。未知名称归为 `other`，原文、工具输入、凭据和原始 stderr 不保存。

成功时写入会话 metadata；失败时附在 `structuredOutputDiagnostic.sdkTrace`，沿现有严格私有错误协议保存至失败步骤。语义校验和权限拒绝不因为诊断而重试或放行。SDK 对 bare allowedTools 的提示通过 PreToolUse 主动校验覆盖；真实 SDK 回归已验证错误榜单引用确实被拒绝。

## 复现及验证

```sh
node --import tsx --test agent/src/supervisor-sdk.test.ts
```

该测试只连接本地模拟 API，使用假的模型凭据、临时 SDK 配置及固定任务上下文，不读取业务库或真实模型密钥。覆盖原配置、仅全局修改、修复配置，以及拒绝后纠正四种情况；另有诊断脱敏测试。已纳入 `npm test`。

本轮全工作区类型检查、198 项测试、13 项隔离 PostgreSQL／HTTP 执行集成测试、契约一致性、全工作区构建、变更文件 lint／格式检查通过。临时 PostgreSQL 容器在完成后删除。

原真实验收任务仍为失败现场，不进行付费重试或清零预算；累计保守预占保持 125000 Token／1 元，原始两次模型调用记录保留。服务自动加载本次修复，实际供应商验证需另行安排。

## 修复后真实验证（后续用户授权）

用户随后明确授权追加最多 0.10 元，仅验证一次；同一任务累计预算上限改为 1.10 元、Token 上限改为 137500，保留历史预占记录和 SDK 0.10 美元会话上限。预算调整与审计在事务及表锁下完成，预算不可变触发器在提交前恢复启用，未修改旧迁移或触发器函数。

新增一次真实 Supervisor 会话，对应第三次 attempt `4b3301ad-59ca-4bae-9fa5-f1a8cbec8c4c`。结果为 `SUPERVISOR_TOKEN_LIMIT`，未取得 SDK 最终结果或采用任何输出。诊断确认：

- 初始化工具列表已有 `Task`、`StructuredOutput`。
- 助手消息出现 `thinking`、`tool_use` 内容块类型。
- StructuredOutput 请求 1 次、允许 0 次、拒绝 1 次。
- 最终结果字段列表为空，result subtype 为 null，随后因 Token 上限停止。

因此真实调用验证了工具已可见且模型会调用它，但没有验证通过最终结构化输出交付。此次记录只有拒绝次数，没有携带具体拒绝错误码或字段路径，无法进一步确定被拒绝的字段／引用原因。不能将其表述为真实结构化输出验收成功。

原任务累计保守预占为 137500 Token／1100000 微元（1.10 元），并非供应商实际账单；模型会话账本总计 3 条，本轮仅新增 1 条，没有进一步发起会话，没有 Research 授权或分派。现场保存在忽略目录 `artifacts/verification/research-live-2026-11-10/fixed-output-live-outcome.json`。

## 后续拒绝原因排查及诊断修补

用户要求排查该次拒绝原因后，再次只读核对失败步骤、已采用输出、审计及服务日志：步骤只有最终 `SUPERVISOR_TOKEN_LIMIT` 和一次拒绝计数，`validated_output`、result ID 均为空；审计只有尝试和调用状态，没有 `output_rejected` 的具体错误码。原会话临时目录已清理。因此不能恢复当次原始工具参数，也无法事后确定是结构字段错误、依据引用错误还是其他语义约束，不能用离线构造的错误替代真实证据。

已定位原因丢失的代码路径：共享决定校验将 Schema 失败压成通用错误码；Agent 验证包装器丢掉字段路径；PreToolUse 的 `output_rejected` 事件仅存于本次内存事件数组，HTTP 失败响应没有携带；最后 Token 超限成为最终错误，覆盖了可见的早期拒绝原因。

本次修补：先保留安全 Schema 错误字段路径，再做共享语义校验；语义错误记录固定错误码及相关字段路径。所有拒绝附在 `sdkTrace.outputRejections`，区分 schema／semantic／policy，随最终失败沿私有 HTTP 和后端步骤 metadata 持久化。数量和路径长度有限，错误码为白名单，不保存被拒绝值。Token 上限触发前还会记录 `tokenObservation`（本轮上限、已观测 Token 和唯一消息数），帮助区分额度不足与输出拒绝。

真实 SDK＋本地模拟 API 验证：`summary` 数字会记录 `SUPERVISOR_OUTPUT_INVALID`／`summary:invalid_type`；错误榜单引用记录 `SUPERVISOR_SELECTION_INVALID`／`hotListSnapshotId:semantic_mismatch`；模拟先拒绝后 Token 超限时，最终错误保留 Token 超限，同时此前拒绝仍完整保留。另以本地 HTTP 与隔离 PostgreSQL 验证这条诊断确实落库，未保存构造的错误引用值。以上均为离线模拟，不是上次真实拒绝原因的断言。

Agent 137 项测试、全工作区 200 项测试、14 项隔离执行集成测试通过，类型、构建、变更 lint／格式及契约一致性通过。本轮没有新的付费调用、预算调整或业务库写入；历史模型会话仍为 3 条，累计保守预占仍为 1.10 元。

## 新诊断下的一次真实排查（后续用户授权）

用户随后明确允许追加最多 0.30 元，将同一任务累计上限提高至 1.40 元、175000 Token，仅一次 Supervisor 排查。保留历史预占，SDK 会话上限仍为 0.10 美元。预算维护与授权审计同事务，原预算不可变触发器提交前恢复启用。

新增第四次 attempt `467019f1-007a-4569-8bef-2fd8c27a9b71`，本次仅新增一个真实 Supervisor 会话。真实诊断如下：

- StructuredOutput 共请求 3 次，前 2 次拒绝、第 3 次允许。
- 前两次拒绝码均为 `SUPERVISOR_REFERENCE_INVALID`，阶段 `semantic`，相关字段为 `basisRefs`、`warnings.relatedRefs`。这意味着这些集合中存在不属于允许上下文引用集合的引用；两个路径是该规则涉及的字段，不能据此断言二者同时出错，也没有保存具体被拒绝的引用值。
- 第 3 次调用通过 Schema 和宿主语义校验，证明该次工具参数已经符合当前输出契约与语义约束。
- SDK 最终 subtype 为 `error_max_budget_usd`，外层记录 `SUPERVISOR_SDK_FAILED`。因此 SDK 没有成功交付最终 `structured_output`；通过工具校验不等同于整个会话成功。
- Token 观察值为 21578，上限 37500，唯一消息数 3。本次最终停止原因是 SDK 的 0.10 美元估算预算，而非 Token 上限。SDK 美元估算不是供应商实际账单，也不通过汇率折算本任务人民币账本。

这次可以确定前两次输出的拒绝类别是依据引用语义错误；不能反推上一次未保存详情的拒绝必然也是同一原因。报告未采用，Research 未分派。本次结束后不再调用；同任务累计保守预占为 175000 Token／1400000 微元（1.40 元），历史模型会话共 4 条。现场在忽略目录 `artifacts/verification/research-live-2026-11-10/rejection-reason-live-outcome.json`。
