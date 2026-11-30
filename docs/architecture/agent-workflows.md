# Research 与 Content 的角色和执行入口

2026-11-15。固定角色指令、提示词组装、Agent 执行、后端事务分别维护；不将业务保存移入模型运行进程。

## 目录

```text
agent/src/agents/
  research/
    agent.md       唯一固定角色正文，按宿主阶段使用规则
    prompt.ts      加载正文、冻结指纹、组装阶段与材料
    definition.ts  SDK 定义、受限工具和原文清单 Schema
    workflow.ts    原文获取、分析、断点、结果验收及 SDK 获取适配
    skills.ts      获取 Skill 的读取和版本校验
    processing-skills.ts  分析/视频方法的读取
    media.ts       媒体服务适配
    analysis-failure.ts   分析错误分类
  content/
    agent.md       唯一固定角色正文
    prompt.ts      加载正文和版本
    definition.ts  SDK 定义、受限工具和策划 Schema
    workflow.ts    Content 执行入口、结果校验和提交
    skills.ts      写作 Skill 资源
    tools.ts       受控 Skill / 经验工具
  shared/
    editorial-workflow.ts  Content / Review 共用的 SDK 会话、钩子、取消与纠正
  supervisor/
    editorial-runtime.ts   仅将持久化步骤分派到 Content 或 Review

backend/src/
  research-execution-service.ts   原文登记、断点和研究结果事务
  editorial-execution-service.ts  内容版本、Review 排队和修订事务
```

## 调用关系

- 显式来源计划：service → research/workflow.runResearchWorkflow → 获取原文 → prompt.buildResearchAnalysisPrompt → 模型分析 → 校验与后端回调 → Content 交接。
- SDK 原文获取：service → research/workflow.createProductionResearch → Supervisor 原生 Research 分派；SDK definition 使用同一 agent.md，当前阶段为 collection，仅交付登记清单。
- Content：service → Supervisor 分派入口 → content/workflow.runContentWorkflow → shared/editorial-workflow → Content 结果验收与回调。
- Review：同一个分派入口选择 Review integration，使用同一共享 SDK 引擎；不复制第二套钩子和纠正逻辑。

## 提示词只有一个正文来源

Research 的 agent.md 只描述角色、职责、可用 Skill 和不能做的事，不重复 README 分析方法、处理步骤或输出字段。prompt.ts 传入当前阶段、任务、来源、适用 Skill 和材料；具体方法由 Skill 提供，输出结构由宿主 Schema 约束。workflow.ts 不再内嵌模型分析规则。动态 Schema、工具返回的纠正原因和业务错误仍由代码提供，不属于第二份角色正文。

README 分析在 `readme_analysis` 阶段使用宿主内置的精简任务说明，仅依据提供的正文片段；仓库取证由 DSH 通过宿主工具完成，不再注入 `github-repository-analyzer`。该 Skill 仅保留用于读取历史报告。`research-summarizer` 与 `github-project-research` 已退役，不进入活动 Skill 快照；原文获取和视频转写仍由独立受控流程处理。拆分文件不扩大搜索、源码读取、执行、发布或记忆写入权限，不把转写当作画面理解，不改变既有结果契约。

Content 的 agent.md 同样只保留角色、职责、可用 Skill 和不能做的事，保留写清项目机制与读者用途的目标，以及实际加载 Skill、标题限长和受控修订等要求；具体写作教程、分页细则和输出字段不在角色正文重复。两种角色的正文均在进程内冻结，版本包含正文 SHA-256。Research 后端授权使用与 Agent 相同的角色指纹；显式来源计划追加 `sources-v3` 标识。修改后不将新指令冒充旧授权，不改写历史快照或断点。

## 已移除的重复入口

- research/project-generation.ts、research/integration.ts、research/production.ts 合并到 research/workflow.ts。
- content/integration.ts 合并到 content/workflow.ts。
- supervisor/editorial-runtime.ts 的 SDK 引擎移到 shared/editorial-workflow.ts，原文件仅保留分派与既有导出兼容。

仓库内的调用、测试和验证脚本均使用新路径。构建会复制 Research / Content 的 agent.md，并删除上述已退休模块的已知 dist 产物；不留下仍可被误用的旧执行实现。开发命令监听各角色的 agent.md。部署需要重新构建并重启进程；SDK 仍接收代码组装后的 prompt 参数，不自动发现这些 Markdown 文件。

本次不改数据库表结构，不重跑任务、不批准或发布。真实模型对新提示词的表现需要另行运行验证。

## 验证

Agent 252 项、Backend 82 项、Shared 58 项及本地 HTTP / 随机隔离 PostgreSQL 集成 57 项通过，共 449 项。完整项目构建、接口契约和本批文件 ESLint / Prettier 检查通过。构建产物确认两种角色正文可加载、后端与 Agent 的 Research 指纹一致、旧源文件及其 dist 实现已移除。迁移前后的三份授权/结果适配函数体也通过 AST 对照，保持原有校验和提交行为。
