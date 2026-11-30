# 仓库分析 Skill 接入验收

日期：2026-11-16（Asia/Shanghai）。

新配置加载并冻结 github-repository-analyzer 1.0.0 及参考资料和脚本指纹。新授权默认 standard，显式资料计划可选 quick / standard / deep。旧结果保持可读；要求源码分析但仍使用旧配置的执行会明确要求重新开始，不降级为 README。

> 2026-11-16 后续迁移：上文记录的是 1.0.0 仓库分析接入验收。当前活动 Skill 已升级为 1.1.0，并默认用于宿主提供的 README 摘录；仓库扫描仅在冻结授权明确包含 `sourcePlan.repositoryAnalysis` 时执行。当前状态见[Research Agent 架构](../architecture/research-agent.md)。

输入新增独立仓库分析配置及读取预算。输出新增仓库文件材料、commit / 相对路径 / 行号证据、verificationStatus、仓库级分析、实际阅读预算，以及按 claim ID 交给 Content 的资料。没有完整 README 不再阻止新路径。未读文件不能成为证据，文档不能自动升级为源码验证，未知不生成正向事实。原文、分析缺口和失败信息分别保留。

## 已通过

- npm test：共享契约、后端和 Agent 全部通过；另有新增源码分析用例通过。
- 新增源码分析测试 8 项：跨文件调用证据、无 README、实际预算和报告保存、未读文件拒绝、硬上限、正式工作流交接、失败后保存原文、核心与非核心缺口、claimed / inferred / unknown 状态保护。
- Skill smoke tests：8 项全部通过，并检查 evals/evals.json 的三个场景。
- Research 真实 HTTP + PostgreSQL 集成套件：58 项全部通过，包括新版 Skill → 源码登记 → 结果保存 → API 回读 → Content → Review。最新默认授权行为又单独验证通过。每次使用新建的隔离数据库，结束后删除。
- Playwright Research 页面：5 项全部通过，包括深度选择、授权请求、幂等重放、失败恢复和历史只读。
- TypeScript 类型检查、全工作区构建、契约漂移检查通过。
- 本次应用代码改动文件 ESLint 与格式检查通过，git diff --check 通过。

模型和目标 Git 仓库采用离线注入，扫描、预算脚本、宿主工具、HTTP、数据库、Content / Review 编排均为实际实现。没有把这些测试描述为真实提供商模型质量、公开项目结论或外部平台发布验收。目标仓库安装脚本未执行。

## 现有检查限制

全仓 npm run lint 仍被原有工作区内容阻挡（包括 Easel / 其他站点、诊断产物、导入的 Skill 脚本，以及部分无关源码）。本次相关应用代码的定向 ESLint 检查通过。未为了通过全仓检查改写无关文件。

## 使用

使用当前构建启动前后端与 Agent；新建执行尝试后在项目资料页面选择分析深度。默认已切换为仓库分析。新报告的 JSON / Markdown 保留在 Research 根目录的 repository-reports 子目录；原文窗口和验证状态随研究结果保存。
