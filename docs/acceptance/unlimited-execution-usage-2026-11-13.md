# 取消执行 Token 与花费硬限制

2026-11-13（Asia/Shanghai），按用户要求移除任务累计 Token、任务人民币估算费用、Agent 会话 Token 及 SDK 美元预算硬限制，保留用量/费用记录与已有历史。

## 执行行为

- 新任务的 `ExecutionLimits.maxTokens`、`maxCostMicrosCny` 为 null。新 Agent 配置的 `maxSessionTokens`、`maxBudgetUsd` 及私有执行请求的 `maxTotalTokens` 为 null，表示不限额。
- 为读取历史配置和旧私有请求保留数值字段的解析，但运行时不再依据它们拒绝调用、停止会话、拒绝结果结算或阻止重新授权。实际用量超过旧预占金额也不会单独触发失败。
- Supervisor、Research、Content、Review 和结构化模型工具不传 SDK `maxBudgetUsd`，不按累计 Token 中断。Token 观测继续记录，trace 的 `tokenObservation.limit` 为 null。
- 生产模型调用不再预占一笔虚拟预算；实际已知用量按版本化人民币单价记账，未知用量保留 unknown 标记。累计历史、旧预占和计价版本不清零，不将 SDK 美元估算当作人民币账单。
- 调用次数、工具次数、超时、轮数、格式纠正次数、单次输出长度、取消、授权、租约与审批约束继续生效。
- 下列旧环境变量停止参与配置，已从 `.env.example` 移除：`TASK_BUDGET_MAX_TOKENS`、`TASK_BUDGET_MAX_COST_MICROS_CNY`、`AGENT_SESSION_MAX_TOKENS`、`AGENT_SESSION_MAX_BUDGET_USD`。现有 `.env` 无须修改，这些旧值被忽略。

## 验证

- `npm test`：287 项通过（5 项工程检查、50 项共享、34 项后端、198 项 Agent）。原生 SDK 回环测试证明超过旧 Token 数值仍能完成格式纠正和交付；Content/Review 也覆盖高用量和微小旧预算值被忽略。
- 隔离 PostgreSQL 集成测试共 107 项通过：任务控制 75 项、Research 执行/授权 25 项、独立 Agent 服务 7 项。
- 研究整链在累计超过旧 10 万 Token 和 1 元阈值后仍返回 `ready_for_extraction`，费用和 Token 正确入账。历史任务已超预算仍可重新授权，历史计数不清零；调用次数上限、取消及迟到结果保护继续验证。
- 契约生成一致性、全工作区类型检查、构建、修改文件 ESLint/Prettier 与 diff 空白检查通过。前端构建仍有既有的大于 500 kB bundle 提示。
- 从实际本机环境读取配置确认五处预算均为 null；实际后端 `/api/ready` 和 Agent `/health` 均返回 200，现有 watcher 已加载新代码。

本次没有数据库结构变更，无须新增迁移；未改写业务库历史、重置预算账本或重新执行用户失败的任务。集成验证只使用隔离库、回环 SDK 与固定用量，不调用真实付费模型。
