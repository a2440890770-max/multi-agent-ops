# Content agent.md 接入

2026-11-15，Asia/Shanghai。

## 提示词来源与 SDK 接入

Content 角色提示词的唯一正文来源是 `agent/src/agents/content/agent.md`。`prompt.ts` 在模块加载时读取非空正文，冻结为该进程的指令快照；`buildContentSystemPrompt()` 返回这份快照，`CONTENT_PROMPT_VERSION` 为 `content-v6:sha256:` 加实际交付正文的 SHA-256。文件缺失或为空时显式失败，没有内置旧版正文回退。

`definition.ts` 继续把角色正文、真实 Skill 目录、共享 douyin-policy 及输出 Schema 组装成 `AgentDefinition.prompt`，交给当前安装的 Claude Agent SDK。当前 SDK 类型将该字段定义为子 Agent 的 system prompt；项目同时设置 settingSources=[] 和 omitClaudeMd=true，没有自动读取 agent.md 的实现。agent.md 只是宿主维护正文的文件，不取代 SDK 参数，不与第二份角色提示词竞争优先级，也不声称覆盖 SDK 的托管策略。

一次进程中，版本标识与正文始终匹配。开发命令增加对该 Markdown 文件的监听；修改后重启进程读取新快照。生产构建在 tsc 后执行 `agent/scripts/copy-agent-prompts.mjs`，把角色文件复制到 dist 中加载器的同级目录；启动构建产物不依赖回退到源码目录，更新部署须重新构建并重启。

## 写作要求

角色说明明确要求解释核心输入、过程和输出，把技术能力连接到具体使用场景，保留来源、推断性质及条件；有 technicalAnalysis 时按分块分类定位真实 claim，不把局部顺序拼成已核验的完整调用链，不将 unknowns 写成事实。旧研究包继续按已有 claims/evidence 写作。

正文须能独立理解，必要说明写入正文或逐页文案，不仅藏在画面建议。页数依信息量和可读性决定；没有用户明确要求时，不默认把写作 Skill 的每页 20 字、固定页数、字数区间及互动号召作为本任务硬要求。标题仍限制 20 字符。

保留每会话实际加载至少一个适用写作 Skill 的要求，说明现有 Skill 的用途和边界。没有新增 GitHub 主写作 Skill，也没有把未注册 Skill 写成必调项。平台规范、JSON 契约、事实引用、独立修订会话与 targets 范围保护保持原有机制。

## 验证边界

验证角色正文实际进入 SDK definition、版本与正文哈希一致、进程快照不因运行中改文件漂移、缺失与空文件显式失败，以及构建资源复制。另验证 Agent 回归和构建产物加载，不调用付费模型，不重跑业务任务、不批准或发布。对真实文案质量的影响需通过新任务评估。
