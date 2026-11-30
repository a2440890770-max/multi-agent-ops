# Content / Review 原生 SDK 结果交接修复

2026-11-13，Asia/Shanghai。

## 故障及复现

任务 `491a2cad-b156-4def-be2e-c5f916947185` 的尝试 `cecb0f81-e83e-4327-9f83-4145009bd4fa` 于 19:37:39 进入 Content，19:38:49 以 `EDITORIAL_EXECUTION_FAILED` 失败。项目资料已成功采用，未保存策划，未进入审核。

使用该步骤冻结输入做了一次隔离真实模型复现：执行权检查使用本地空适配器，记忆服务使用不可用的隔离适配器，提交仅允许写入内存。Content 实际读取写作 Skill，`SubagentStop` 校验成功，随后 `PostToolUse` 交接失败，内存提交次数为 0。没有更新原任务、批准或发布。

随后使用项目固定版本 `@anthropic-ai/claude-agent-sdk@0.3.311` 及其原生 CLI，连接本地模拟 Anthropic 接口，稳定复现了具体机制：子 Agent 调用工具后，原生 Agent 回执 `content` 会包含 SDK 添加的 `<tools-used-before-summary>…</tools-used-before-summary>` 文本块和最终 JSON 文本块。旧代码把全部文本拼接后作为 JSON 解析；合法结果因此被 `ContentConfigurationError(CONTENT_RESULT_INVALID)` 拒绝，该异常又因 message 为中文而丢失 code，转成统一失败码。

修复前，新增原生 SDK 回归测试的 Content 场景失败，Review 无工具场景通过；修复后均通过。测试还明确确认：包含工具说明的原始回执仍不能直接被 `JSON.parse` 解析。

## 修复

- 在绑定子 Agent 的 `SubagentStop` 中保存已通过完整结构、事实引用和 Skill 加载检查的最终 JSON。
- `PostToolUse` 继续验证调用 ID、子 Agent ID 和完成状态，只把该结束钩子校验过的结果交给现有接收/提交适配器；不解析 SDK 的展示说明。
- 每次重新校验结束消息前清空旧结果，避免纠正失败后采用过期输出；缺少结束校验的回执无法提交。
- Content / Review 的已知契约及配置错误保留明确 code，附加现有严格契约支持的安全 SDK Trace。诊断不保存原始模型正文、stderr、异常文本或凭据。

## 验证

- `npm run test --workspace=agent`：232 项通过，包含原生 SDK 回归、缺失结束校验、纠正消息、过期结果拒绝、错误码及诊断脱敏。
- `scripts/research-execution.test.mjs`：28 项通过；使用独立临时 PostgreSQL 数据库、真实本机 HTTP 和离线提供商适配器，验证创作/审核至待批准及异常诊断落库。临时库和角色由测试清理。
- Agent 类型检查、构建及本次修改文件的 ESLint 检查通过。

修复后的验证使用原生 SDK + 本地模拟模型和离线业务集成，未再次调用真实模型生成完整策划。原失败任务及其执行尝试未自动重跑。
