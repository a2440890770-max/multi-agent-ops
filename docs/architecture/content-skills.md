# Content 独立模块与按需 Skill 加载

> 当前角色正文已与 Research 一致收敛为角色、职责、可用 Skill、不能做的事四部分。技术写作目标、真实 Skill 加载及修订边界保留，具体写作教程、分页细则和字段说明不在 agent.md 中重复。

> 2026-11-15 结构整理：Content 的执行和结果验收统一在 `content/workflow.ts`；SDK 钩子与会话引擎位于 `shared/editorial-workflow.ts`，由 Content / Review 共用。`supervisor/editorial-runtime.ts` 只保留分派入口，原 content/integration.ts 已移除。目录、职责和调用关系见 [Agent 执行入口](agent-workflows.md)。

> 2026-11-15：Content 的角色提示词正文已迁移至 `agent/src/agents/content/agent.md`，并补充技术解释、具体用途和正文/分页分工标准。`prompt.ts` 仅加载进程内不可变快照并生成 `content-v6:sha256:...` 版本；`definition.ts` 把该正文、Skill 目录、平台规范和 JSON Schema 组装到 SDK 的 `AgentDefinition.prompt`。当前接入不自动读取 `agent.md`，文件也不与另一个硬编码角色 Prompt 竞争优先级。构建会复制该文件到 dist，开发监听该文件以重启加载。详细边界与验证见 [Content agent.md 接入](../acceptance/content-agent-md-2026-11-15.md)；下文早期“写作规则仅交给 Skill”等说明以本段和当前实现为准。

> 当前正文契约更新：Research 只返回原文，交接停在 `ready_for_extraction`；专门提取 Skill 尚待接入。Content / Review 的 `researchResult` 现在要求独立的 `ResearchExtractionResultSchema`（包含 `extraction`），不接受原文资料包直接创作。下文自动接线记录为此前实现，当前边界见 [Research 正文契约](research-schema.md)。

> 2026-11-12 运行链更新：Research 后自动进入 Content → Review；只修订阻断问题，最多三次。已接通原生子 Agent 分派、后端提交、Review 按需经验查询、逐版历史与人工批准页面。采用逐步骤冻结输入和独立 SDK 会话；下文“未接入/无工具”说明保留为早期阶段记录。本机业务库已应用 0025（26 项已应用、0 项待应用）；其他环境仍需迁移，尚未进行付费模型验收。见[实现与离线验收](../acceptance/content-review-execution-2026-11-12.md)。

Content 按需加载写作 Skill。新稿和修订稿交付标题、正文、项目链接和结论引用。

## 当前 Skill 目录

用户已将技能整理到 `agent/skills/`，原 Easel 嵌套快照、脚本及部分案例已移除。加载器读取当前项目目录，不恢复被删除的文件，也不沿用旧 UPSTREAM.json 或旧提交作为本地修改后的版本。

| Skill                      | 用途                                                             |
| -------------------------- | ---------------------------------------------------------------- |
| `github-project-writer`    | GitHub 项目内容的标题、正文结构和证据约束                        |
| `real-lab-paper-promotion` | 技术叙事、表达与证据核对                                         |
| `text-polisher`            | 清晰度、节奏和表达润色                                           |
| `skill-voice-builder`      | 需要建立或调整风格时的样本与访谈方法                             |
| `humanizer`                | 保留事实和作者声音，处理公式化表达；embedded mode 只返回最终文案 |

本轮把 humanizer 目录及入口的多余空格规范为 `humanizer/SKILL.md`，正文未改写。其余用户提供的 Skill 正文和参考文件也未改写。上游原文仍可能提及已移除的案例、脚本、PDF 下载及 Easel 工作流；资源读取会返回明确缺失，模块不声称这些完整流程已经可用。

`createContentWritingSkillLibrary()` 在宿主侧捕获五个 Skill 及其现有 references/examples Markdown 资源。启动时模型只得到名称、用途、版本及摘要，不预加载写作正文。`load_skill` 按需交付完整 SKILL.md 和资源清单；`read_skill_resource` 只读取已经加载 Skill 内存在的 Markdown 参考文件。拒绝任意路径、跨目录读取、符号链接、脚本和未知 Skill；不向模型提供 Read、Bash 或 SDK 自动发现。

同一次集成使用同一份内存快照；返回值是独立副本。元数据有显式版本时保留版本，无版本时用包含参考文件的内容摘要标识本地版本。每次实际交付记录正文和参考文件 SHA-256，读取失败不登记为成功。列在目录中不等于已经加载，提供给模型不证明模型采用。

兼容宿主读取函数 `getContentWritingSkillMetadata`、`loadContentWritingSkill` 和 `loadContentWritingSkillResource` 仍从 Agent 包入口导出。模型实际使用的工具通过集成工厂注册并独立受权，不能把直接文件读取函数当作模型工具暴露。

## Prompt 与 SDK 定义

`createContentAgentDefinition({ maxTurns })` 固定 Content Prompt、生成结果 JSON Schema、受限工具名称和五个 Skill 的目录。继承父模型、前台执行、关闭自动 Skill/CLAUDE.md 继承；调用方不能覆盖 Prompt、任意工具或模型。正式接入应使用 `createContentIntegration`，把对应工具服务实际注册到宿主 SDK。

Prompt 规定角色、可信输入、事实与引用、权限、修订边界及输出。风格、结构和表达方法交给按需读取的 Skill。初稿和修订稿使用 `ContentResultSchema`。共享平台规范使用 douyin-policy 原文与规则摘要。

SDK 子 Agent 沿用 Research/Review 的提示约束与宿主独立校验模式，定义本身不新增 SDK query 会话或自定义循环，也不宣称 Prompt 内 JSON Schema 等于模型层的结构化输出保证。

## 输入、输出与修订

共享契约在 `shared/src/schemas/content-execution.ts` 和 `content-validation.ts`。`ContentPlanSchema` 已移除 `pages`，Review 审核标题、正文和研究引用。

- ContentContext 2.0：执行身份、所选项目、用户要求和澄清、Supervisor 创作交接、自包含 contentHandoff、账号背景、规则、配置版本及可选精简修订上下文。完整研究包保存在数据库供 Review 另行读取，不进入 Content 的 HTTP 请求或模型输入。旧版 Content 输入不再支持，不处理旧任务。
- ContentResult：generated 时返回完整 plan 和问题处理说明；needs_materials 时返回具体问题及输入中存在的引用。没有默认成功、虚构报告或自由文本 JSON 提取。
- ContentAcceptedResult：宿主装配 ID、执行、研究、父内容、轮次与实际元数据；模型不能生成这些字段。

引用须来自交接允许的 claim，且 fact/opinion/inference 性质一致。项目和研究范围须一致。资料包已有可用于正文的 claim 时，核心研究缺口由宿主自动接受，以 `unverified_gaps` 与 `generation_instruction` 进入生成上下文，由 Content 用有依据的推断自然补充，不再阻止生成；只有没有可用 claim 时才阻止。生成结果不逐条罗列或标注缺口，非核心缺口必须有明确排除项。结构校验不能证明自然语言与证据语义相符，该部分仍需后续 Review。

修订输入包含上一版完整 ReviewContext、对应 ReviewAcceptedResult 和宿主提供的 targets。审核必须是 `changes_required`，且绑定同任务、同轮、同研究、同账号规则及配置。targets 覆盖全部阻断问题，并限定允许修改的 `title`、`body` 或 `claim_refs`。最多修订三轮。

返回完整新版本和逐问题处理说明。校验器保护 targets 之外的标题、正文及引用。宿主从真实审核记录决定范围，修订稿交由 Review 重审。

## 工具、权限与结果接收

每个 Content 步骤创建一个 `createContentIntegration`：

```ts
const content = createContentIntegration({
  context,
  maxTurns: limits.maxTurns,
  authorizeTool: adapters.authorizeTool,
  assembleResult: adapters.assembleResult,
  commitResult: adapters.commitResult,
  // 可选 memory：带真实执行绑定、固定后端地址和服务凭据的宿主配置。
});

const definition = content.definition;
const mcpServers = content.tools.createServers(signal);
// 宿主后续负责原生命名 Content 分派及将 definition/mcpServers 注册到同一运行。
const accepted = await content.acceptResult({ rawResult, signal });
```

`authorizeTool` 是必需宿主适配器，应依据实际调用者身份和当前执行权判断；每次读取前和交付前都复核。工具服务本身不代替未来宿主对 SDK 子 Agent 身份的绑定与路由。取消或执行权失效不交付迟到正文。接收最终结果时封闭工具，拒绝工具仍在执行时提交，避免结果采用后继续读取。

可选已确认经验查询复用现有 MemoryQueryTool 的私有后端链路。只有配置真实 memory 执行绑定时才注册，且 task/attempt/step/inputSnapshot 必须匹配 ContentContext。模型参数只有 query/goal，不含凭据或身份过滤。记录未来使用引用、撤销和重跑的业务职责继续由后端既有机制及后续运行链承担；本模块不新增默认凭据或独立记忆写入。

接收顺序：完整 JSON/结构及业务校验 → 固定实际工具记录并封闭工具 → 无写入的 assembleResult → 再校验身份、父版本、元数据与文案不被篡改 → commitResult。取消、缺少真实 Skill 加载、非法引用或越界修订都阻止提交。进入提交后不隐式重试，同一实例拒绝并发或重复提交；跨进程幂等、租约、执行权和不可变版本事务仍由真正提交器实现。

## 共享平台规范

Content 与 Review 共用 `agent/share-skills/douyin-policy/SKILL.md` 和 `references/rule-summary.md`。两个文件从用户指定目录逐字节复制，源文件未修改，未复制 .DS_Store。原 `douyin-image-text-review` 占位入口已移除，旧读取函数名作为兼容别名返回真实 douyin-policy 元数据。

`agent/src/agents/shared/douyin-policy.ts` 是唯一的共享加载器，完整预加载正文及规则摘要。版本采用整个交付文本的 SHA-256，不虚构上游语义版本；只改参考摘要也会改变版本。Content 记录 metadata.sharedStandard 与 standardsStatus=provided，表示平台规范已加载，不表示已通过审核、获得批准或已重新核验最新官方规则。规则摘要中的来源与检索日期按用户提供的原文保留，本次仅做模块接入。

共享规范是平台风险检查依据；研究引用、策划契约和输入明确要求继续由本项目约束。写作 Skill 仍按需加载，平台规范默认预加载。缺少正文、参考摘要或入口格式无效时启动失败，不回退到旧占位或无规范创作。历史结果的旧名称与 pending 元数据仍可读取。

Skill 中的联网核验、直接提问及自由文本风险表不扩大工具权限或替代 JSON 契约。依赖当前规则的实质缺口，由 Content 返回 needs_materials 或 Review 返回 manual_required，交由宿主处理。未提供的成品图、视频和音频不能宣称已检查。

## 验证与交付范围

离线测试覆盖契约、事实引用、问题范围保护、按需读取、路径隔离、实际读取记录、取消/执行权复核、结果装配与重复提交，以及真实 SDK MCP 协议下的工具列表和调用。测试使用合成研究/审核输入和合成记忆端口，不调用真实模型或付费嵌入，不修改业务库。

本轮提供 Prompt、SDK 定义、五个 Skill 的按需读取工具、可选经验查询接入口、共享契约与校验、宿主集成工厂。没有注册到 Supervisor、创建 Content/Review 调度器或数据库提交器，没有启用真实创作、自动修订、审批或发布，平台规范加载不代表正式审核通过。
