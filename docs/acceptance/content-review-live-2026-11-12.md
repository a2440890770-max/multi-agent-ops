# Content / Review 首次真实整链试跑

2026-11-12，Asia/Shanghai。用户要求调用一次真实 API 检查链路，并明确选择冻结榜单候选 `vercel-labs/agent-browser`。此次只授权一次选题研究操作及其后续自动创作/审核流程，沿用现有预算，不授权补充研究、整链重试、人工批准或发布。

## 结果：未通过

使用用户浏览器中现有的有效登录态，在原任务详情提交一次“选定并深入研究 vercel-labs/agent-browser”，前端显示“研究指令已接受并排队，授权将在实际分派时消耗”。数据库确认选题保存成功，并且 `research.project_selected_and_authorized` 审计恰好一条。

- 任务：`3c7c00c2-2548-4ad5-b7a7-b9ea9ce2113b`；执行尝试：`bce24f23-1983-4ecb-8099-3556f1fe4be0`。
- 本次新建 Supervisor 步骤：`387f9df6-384c-4aed-afd5-0659398f90fc`。
- 本次模型调用账本：`e04663f7-c33e-4feb-8b88-3f1c09cabb19`。
- 步骤于 19:52:44.726 开始，19:52:45.843 结束，耗时约 1.117 秒。
- 任务及步骤为 `failed`，错误码 `SUPERVISOR_SDK_FAILED`。
- Research 授权 `cce4be05-1ec3-4e58-86a0-8d944dec663a` 的 `consumed_at` 仍为空。
- Research / Content / Review 步骤数量均为 0，没有研究报告、策划版本或审核结果。此次只能证明业务 API 受理及执行器调用 Agent 服务，不能证明新增 Content / Review 的真实供应商链路已通过。

## 已有诊断及其限制

持久化安全诊断显示：SDK 已初始化，主工具清单含 Task 与 StructuredOutput；最终没有 structured_output，没有 StructuredOutput 工具调用，也没有输出引用拒绝。SDK resultSubtype 为 success，但执行入口仍走 SDK 错误分支；结合入口条件可推断该结果标记了 is_error。观察到一个 assistant 消息，用量计数为 0，stderr 分类仅为 other。

当前安全 Trace 只保存结果字段名、错误类别及结构化输出状态，没有记录供应商 HTTP 错误状态值或具体 SDK 错误信息。因此尚不能把本次故障确定归因于鉴权、网络、模型额度或工具兼容性。未追加模型调用来探测原因，也未改变源码或正式配置。

后续应先补足可脱敏的 SDK/HTTP 错误诊断并通过离线模拟 API 验证，再明确授权新的真实试跑。

## 预算与现场

本次调用用量未知，账本按原策略保留 92,859 Token 和 852,872 微元（约 0.852872 元）的预占，**不是供应商实际账单**。叠加该任务以前的调用，累计账本为 100,000 Token、869,812 微元；该任务 Token 额度已按保守策略占满。

没有重置预算、回退预占、恢复授权或自动重试。没有批准内容或触发发布。原服务保持运行。

私密现场保存于已忽略的 `artifacts/verification/content-review-live-2026-11-12/run.json` 和 `outcome.json`，含状态、调用与安全诊断，不含服务凭据或模型密钥。
