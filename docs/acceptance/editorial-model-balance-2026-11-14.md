# 创作修订工具失败与模型余额不足

2026-11-14，Asia/Shanghai。

## 现场与证据边界

任务 `9432dcfc-9beb-4c56-8ce5-400109e598a0`，第四次 attempt `1cc06762-b472-4653-b3af-9ac0b773e47c`，自 11 月 13 日 23:59:02 运行至 11 月 14 日 00:05:38。Research、初稿、第一轮审核、第一次修订和第二轮审核均已完成；第二次 Content 修订运行约 21 秒后报 `EDITORIAL_TOOL_FAILED`。两轮审核记录的 Prompt 均为 `review-d10-v4`，前次引用修复已被实际采用。第二次修订只允许调整页面 p8 的文案和画面建议。

原错误由 `PostToolUseFailure` 钩子统一产生，没有保存工具名称或底层错误，因此不能严格回溯原次调用的供应商状态码。

本次先用该 Content 步骤的冻结输入作隔离验证，执行权检查及提交均为内存适配器，未调用业务回调。该验证在 Supervisor 分派前已失败，没有提交结果。随后一次最小 SDK 请求明确收到 `API Error: 402 Insufficient Balance`；当前配置的模型服务已无法执行请求。该证据确认当前余额阻塞，但不是原次错误正文的恢复。

使用固定原生 SDK 和本机模拟模型接口，在子 Agent 阶段返回 402，确认其触发父级 Agent 的 `PostToolUseFailure`，正是旧代码映射为 `EDITORIAL_TOOL_FAILED` 的路径。

## 修复

- 在 SDK 标记为错误的 assistant 消息、SDK 错误结果异常及父级 Agent/Task 工具失败中识别 402/Insufficient Balance，保留 `EDITORIAL_MODEL_BALANCE_INSUFFICIENT`。普通模型正文不参与余额错误识别。
- 后端对新执行显示“模型服务 DeepSeek 返回余额不足（HTTP 402）”，提示补充余额后人工重新执行，不自动重试或另开会话。
- 私有诊断新增 `editorialToolFailure`，只保存固定工具类别、来源角色、是否中断及固定错误分类；不记录原始错误、参数、正文、凭据或 request_id。
- 修正子 Agent 启动前 `agent_id` 与 `childId` 同为 undefined 时误忽略失败的判断。已授权子 Agent 的普通可恢复工具失败继续交由该子 Agent 处理；未知身份及中断仍终止。

## 验证与现场保留

- Agent 全部 240 项、Shared 全部 54 项及真实本机 HTTP/随机独立 PostgreSQL 的全部 31 项集成测试通过，共 325 项。
- 原生 SDK 模拟接口覆盖父会话及子 Agent 的 402，均不提交、不重发；集成测试覆盖第二次修订余额耗尽，保留前两轮内容与审核历史，将明确错误及安全工具诊断持久化。
- Agent/Backend 类型检查、Agent 构建、接口契约一致性和本次文件的 ESLint/Prettier 检查通过。

原失败 attempt 与业务历史未改写、未重新执行；模型账户余额未变更。账户余额需由用户在模型服务平台补充后才能恢复真实执行。
