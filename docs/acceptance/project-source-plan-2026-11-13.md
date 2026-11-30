# 显式资料双路径验收（2026-11-13）

用户确认：1A 首版仅 B 站／小红书；2A 仅语音转写及文字分析；3A README 失败必须暂停，允许重试／手动粘贴。保留资料打包、历史记录、创作审核及人工批准。

## 结果

- 不提供补充资料：程序取得 README，跳过自主 Research，实际完成 Content 与 Review，进入待人工批准状态。
- 提供补充资料：只处理提交文本／视频，禁止关键词搜索、自主寻找其他视频及画面分析。
- 单条视频失败可以重试、跳过或仅用 README，成功转写 ID 与正文保留，恢复不重复获取成功项。
- README 失败暂停；手动补交恢复同一尝试，既有补充文本保留。局部读取超时保持真实失败记录，交由上层暂停。
- 分析失败保留原文，重试不重新抓取 README。无分析 Token 用量时，实际 README 请求仍正确记账。
- 超过 30 万字符、4,000 段的转写完整保存；仅分块送入分析模型，后续创作／审核使用定位证据。
- 取消后拒绝迟到采用，不产生创作。旧的正文清单、补交、并发登记、DNS 配额回退和不可变性约束保持通过。

## 验证

- Shared 52 项、Agent 226 项、Backend 41 项单元测试通过。
- `scripts/research-execution.test.mjs`：27 项真实本机 HTTP／隔离 PostgreSQL 集成测试通过，其中 9 项覆盖新路径。
- `tests/e2e/research.spec.ts`：4 项 Chromium 测试通过，覆盖选择、幂等未知结果恢复、资料输入、平台限制、README 补交、冲突保留草稿、跳过失败项和历史版本限制。
- Shared／Agent／Backend／Frontend 构建、API 契约检查、E2E TypeScript 检查及本次修改文件 ESLint 通过。
- 后端及 Agent 健康接口正常。

媒体和模型边界使用固定离线结果，数据库／HTTP／授权校验及 Content → Review 调度均真实执行。此次未重新执行业务任务或验证新的真实平台下载；现有 Agent 工具测试包含本机 Whisper 转写。

没有业务数据库迁移，没有修改业务任务历史、账号资料或发布状态。页面刷新后可使用新入口；失败任务需要用户选择新资料方式并重新执行。

设计说明见 [显式项目资料与内容生成](../architecture/project-sources.md)。页面验收截图：`artifacts/project-sources-readme-ui.png`。
