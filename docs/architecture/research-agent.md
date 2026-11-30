# Research SDK 子 Agent 定义

2026-11-17 更新：Research 不再加载项目分析 Skill。README 技术分析使用宿主内置的精简说明；仓库取证由 DSH 自主调用宿主提供的工具完成，仅当冻结授权含 `sourcePlan.repositoryAnalysis` 时开放。`github-repository-analyzer` 仅保留用于读取历史报告。见 [仓库源码分析](repository-analysis.md)。

> 2026-11-15：当前入口已统一为 `research/agent.md`（固定指令）、`research/prompt.ts`（加载和组装）、`research/workflow.ts`（获取、分析和验收）。旧 project-generation / integration / production 源文件已合并移除，Research 版本现在包含正文指纹，定义版本为 research-definition-v10。下文早期结构和版本说明以 [当前 Agent 入口](agent-workflows.md) 为准。

Research 通过 SDK 原生 `Agent` 工具分派，固定名为 `research`。当前流程可搜索、获取正文并分析已提供的 README；冻结授权允许时，还可执行预算化仓库源码分析。输出包括真实资料及经宿主校验的分析结果，不再生成旧式六章报告。字段和交接状态见 [Research 正文契约](research-schema.md)。

## 定义与输出

`createResearchAgentDefinition()` 继承主模型、前台运行、关闭 CLAUDE.md 继承和长期记忆。工具显式列举为 WebSearch、WebFetch 及已注册受控媒体工具；不开放通用 Read/Bash、发布或其他 Agent。

当前 Prompt 版本为 `research-media-v8`，工厂版本为 `research-definition-media-v9`。原生子 Agent 无独立 `outputFormat`，所以 Prompt 附带 `ResearchCollectionOutputSchema` 的 draft-7 Schema，宿主独立校验。

模型返回 `{"schemaVersion":"2.0","materialIds":[]}` 作为收尾信号；宿主确认没有在途调用或仍需跟进的资料后，从绑定当前任务、执行轮次及授权的 registry 自动回填全部真实材料 ID，原样取回正文、来源和调用记录，组装 `ResearchAcceptedResultSchema`。补充研究保留同 attempt 已获授权的历史材料。真正没有材料时保留空清单与 partial，不编造材料。非空模型清单仅作为兼容输入，虚构、跨范围或重复 ID 仍拒绝，合法子集也不会删减宿主资料包。模型不能通过最终输出改写正文或创建来源；缺字段、错误版本及旧报告字段仍须纠正。`validateOutput` 在同一子会话内做有限格式纠正，只修复清单，纠正期间禁止资料工具；超限显式失败。

搜索后宿主按真实搜索调用的 `sourceIds` 建立去重后的 followUp 队列。文字线索仍有读取额度且未尝试时，`RESEARCH_FOLLOW_UP_REQUIRED` 阻止收尾，允许同一子会话继续 WebFetch；这与禁止工具的格式纠正分支不同，不产生新授权或新研究轮次。失败、权限阻止、额度耗尽均有逐来源原因；存在未完成来源时资料包为 partial。不会自动追读所有正文外链。

## Skill 与授权

宿主只预加载 [video-content-extraction](../../agent/skills/video-content-extraction/SKILL.md) 1.0.0。README 技术分析使用宿主内置的精简说明，仅根据提供的正文片段和结构化输出契约工作；不能据此读取源码或跟随链接。仓库扫描与源码读取由 DSH 会话通过宿主工具执行，只有在冻结授权明确包含 `sourcePlan.repositoryAnalysis` 时才开放，并受快照、读取预算及模型/工具次数限制。Skill 指令不授予额外权限。

活动 Skill 的名称、版本和内容指纹仍进入授权快照。Agent 启动前逐项核对授权与实际加载内容；旧快照不会因新版本自动扩大权限。`github-repository-analyzer` 不再加载，只用于读取历史报告；`github-project-research` 和 `research-summarizer` 已退役，不再参与 Prompt、指纹或授权。

每个真实分派由宿主原子领取一次授权，工具每次校验来源、范围及实时执行权。supplement 模式只获取已授权问题的资料，携带同 attempt 的 `previousResult`，保留原始材料。取消、超时或失效授权不自动开启新一轮。

生产 Research 在 WebSearch/WebFetch 之外，实际注册 `mcp__research_media__fetch_video`、`mcp__research_media__extract_audio`、`mcp__research_media__transcribe_audio`。服务绑定同一 task/attempt/step/inputSnapshot/authorization，逐次检查实时执行权、来源和资产完整性。Pre hook 登记调用，Post hook 核对 SDK 输出与宿主真实服务结果，再从校验后的转写登记 transcript 材料；模型不能自行提交材料正文或拿资产 ID 冒充材料 ID。成功、失败及质量警告均保存到研究 registry 和资料包。

明确的视频 URL、最终视频 URL、HTML 的 Open Graph 视频元数据、video/mixed 页面及实际媒体调用进入视频分支；平台域名本身不代表视频。文字或视频仍有可执行步骤时阻止收尾，失败和限额保留具体原因；不自动追读所有正文外链。

视频范围仍为 B 站、小红书；抖音下载、视觉理解和抽帧工具未开放。Whisper 转写不代表观看画面；保留原语言文字、分段原视频时间（包括负偏移）、模型/引擎元数据和 ASR 警告。原生 SRT 仍由本地服务保管，使用音频时间轴，不虚构导出链接。

`RESEARCH_MAX_VIDEO_CALLS` 默认 10，限制每轮每个媒体工具的调用数；0 关闭这三个生产工具。网页额度独立计算。媒体没有自动重试，失败后停止依赖链；父会话取消或结束会中止残留进程。本地媒体调用不计作网页请求费用。Token/花费无限制策略保持不变。

## 接入与后续阶段

`createResearchIntegration()` 注入 `claimAuthorization`、`authorizeTool`、`acceptResult`；生产接入的 `commitResult` 只在契约、真实来源记录和 Prompt 版本校验后提交。

正文从 [受限网页读取](research-web.md) 登记；SDK 处理文本仅作线索。读取成功的完整正文不再按五万字符裁切，响应大小/超时/站点限制仍生效。

Research 结束后 Supervisor 仍输出 `ready_for_extraction`。README 技术分析由 Research 使用宿主内置说明完成；仓库取证由 DSH 提交，结果写入受校验的 extraction。目前仍不启动 Content 或 Review，原文不能直接进入 Content 创作。
