# Supervisor 引用清单统一实现

2026-11-10，Asia/Shanghai。按用户确认，将引用规则固定在共享代码中，真实 ID 由当前上下文生成。Supervisor 提示版本更新为 `supervisor-d9-v3`。

## 统一规则

`shared/src/schemas/supervisor-validation.ts` 导出 `SUPERVISOR_FIXED_REFERENCE_PATHS` 和 `buildAllowedReferences(context, results)`。固定路径包括 `task.originalRequest`、`task.title` 以及已允许的账号描述、默认受众、默认语气和禁忌路径；运行时加入当前执行、榜单、候选、选题、输入资料、澄清、记忆、已选上下文及宿主采用的 Research 报告图中真实 ID。列表去重，生成函数不修改输入。

起始 SDK 消息在顶层提供 `allowedReferences`，与 `context` 和 `acceptedResearchResults` 同时传入。提示词明确要求 `basisRefs`、`warnings[].relatedRefs` 每项逐字选自该清单；上下文字段存在不代表路径可以作为引用。榜单快照字段填写实际榜单 ID。

Research 报告通过宿主校验后，原生 Agent 工具的成功返回同时提供新的完整 `allowedReferences`。新报告、结论及证据 ID 此时即可被 Supervisor 引用；原始报告或任务文本自行声明的引用清单没有权限效力。

引用校验器同样调用 `buildAllowedReferences`，权限集合沿用原规则。拒绝反馈提醒模型选择最新宿主清单，保留精确错误引用诊断；其他 Schema、语义、授权、预算及发布规则继续执行。HTTP 接口没有新增输入字段，模型不能提交自己的清单改变校验规则。

## 验证

- 已验证实际榜单／候选 ID 和固定路径被接受；本次真实失败的七种未列路径仍拒绝并保留原值。
- 已验证任务正文中的伪造 `allowedReferences` 不扩充宿主清单，重复引用来源去重且上下文不被修改。
- 已验证模型初始消息包含与校验器一致的清单；Research 成功后更新清单，新结论 ID 在工具返回和最终校验中一致可用。
- 全工作区 203 项测试、14 项隔离 PostgreSQL／HTTP 执行集成测试通过，包含真实 SDK＋本地模拟 API；类型、契约一致性、构建、变更文件 lint／格式检查通过。临时测试数据库容器已清理。

本轮没有付费模型调用，没有修改实际 `.env`、业务库迁移或任务预算。原任务仍为 `awaiting_selection`，模型会话账本仍为 5 条，累计保守计费仍为 1438270 微元（1.438270 元）。新版提示规则尚未单独做真实付费验收。

## 后续真实验证尝试

用户随后要求做一次 API 调用验证新版结构化输出。核对原任务仍剩余 0.161730 元、9912 Token 后，未追加预算；通过现有停止／重试命令结束旧等待选题尝试并保留历史结果，创建新版验证 attempt `fd73a835-9ba4-4e58-ab95-dc3960f6f439`。

本次在前置 XXAPI 热榜获取阶段遇到 `XXAPI_BUSINESS_RESPONSE_INVALID`，热榜步骤失败，尚未调用的 Supervisor 步骤被取消。该错误表示返回 JSON 的业务状态、数组或候选字段没有通过现有解析契约；记录不足以进一步区分具体响应字段，不能据此断言是额度、密钥或服务故障。

本次没有新增模型调用、没有 Research 授权、没有自动重试；因此尚未完成 `supervisor-d9-v3` 的真实模型验收。原任务当前为 `failed`，模型会话账本仍为 5 条，累计模型人民币保守计费仍为 1.438270 元，预算上限仍为 1.60 元。XXAPI 供应商费用仍按现有规则标记未知。现场：忽略目录 `artifacts/verification/research-live-2026-11-10/reference-catalog-v3-live-outcome.json`。
