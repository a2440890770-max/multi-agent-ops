# README 技术分析结构与 Content 交接

2026-11-15，Asia/Shanghai。

## 结果结构

README 模型分析使用 `ReadmeAnalysisSchema`（`schemaVersion: "2.0"`），必含以下字段：

| 字段         | 内容                                                         |
| ------------ | ------------------------------------------------------------ |
| summary      | 连贯说明项目和关键机制                                       |
| overview     | purpose、targetUsers、inputs、outputs，各项为结论对象或 null |
| workflow     | 当前块有原文依据的步骤，保留块内顺序                         |
| mechanisms   | 技术机制和模块职责                                           |
| tradeoffs    | 设计理由、收益、代价及条件                                   |
| useCases     | 具体场景及使用价值                                           |
| observations | 其他相关背景、指标、配置或许可                               |
| unknowns     | question / impact，仅表示当前片段的待解问题                  |

正向结论统一使用 statement / quote / kind / limitations。分类允许为空；至少需要一条有原文依据的结论才能保存分析断点。所有分类的引文均由 Agent 和后端检查是否存在于当前块，不只检查 observations。结构和原文匹配校验不证明解释语义正确。

## 保存和交接

宿主把所有正向结论转为真实 claim / evidence，保留原文位置、来源归属和限制。提取结果增加可选 `extraction.technicalAnalysis`，含 2.0 版本及 chunks；每块保留材料 ID、原文范围、摘要、分类与真实 claim ID。unknowns 独立保留，不生成 claim、证据或虚构引文。

分块只提供局部关系，不将多个片段的 workflow 扁平化为已核实的全局执行顺序。块内未知也不自动等于整个 README 缺失或核心研究阻断；已有研究问题和缺口规则继续生效。

结果仍存入已有 JSONB 字段，无需数据库迁移。共享 Schema、后端校验及 Content / Review 的冻结输入保留新字段；技术引用必须来自同块材料的有效 claim / evidence，拒绝不存在的引用、重复引用和跨块证据。

Content Prompt 更新为 content-v5，要求通过分类定位真实 claim，解释工作过程和具体用途，不将 unknowns 写成项目事实。相同要求加入 contentBrief.constraints，使 Review 收到一致的明确写作标准。长原文在模型输入中省略时，分类、结论和定位证据仍然保留。

README 分析只注入 research-summarizer；用户提供的其他资料使用原有独立分析结构及其他适用 Skill，不注入 README 专用方法。Skill 更新至 2.1.0，参考说明与新契约一致。

2026-11-16 状态更新：以上为当日实现记录，现已被 `github-repository-analyzer` 的 README-only 模式取代。`research-summarizer` 和 `github-project-research` 退役；当前活动 Skill 与授权边界见[Research Agent 架构](../architecture/research-agent.md)。

## 历史兼容

历史 summary / observations 分析和旧断点仍可按原样读取，不补造 2.0 字段，不改写断点或业务历史。新 README 调用只接受 2.0 模型结构，使用新的 promptHash 版本，不误用旧输出作为新分析。旧研究包没有 technicalAnalysis 时，Content 继续依据已有 claims / evidence 工作。

原任务不会自动重跑、批准或发布。针对历史任务 40c4a1d0-ea30-4fd1-ae96-3d48a7d71adf 的只读检查确认，其冻结 Content 输入仍通过新校验。

## 验证范围

验证包括结构与历史兼容、技术 claim / evidence 绑定、长原文省略后的实际模型交接，以及本地 HTTP 与随机隔离 PostgreSQL 下的保存、Content / Review 运行、补充资料和断点恢复。模型和发布均使用离线模拟，没有付费模型调用或真实平台发布；实际文案质量仍需新任务验证。

Shared 全部 58 项、Agent 全部 247 项、真实本地 HTTP / 隔离 PostgreSQL 集成全部 57 项通过，共 362 项。接口契约检查、Agent 构建、Backend / Frontend 类型检查及本批文件 ESLint / Prettier 检查通过。
