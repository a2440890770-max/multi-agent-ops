# Content 独立模块

同日后续更新：共享平台规范已由用户提供并接入，当前使用 douyin-policy 正文及规则摘要；以下“待提供”描述保留为独立模块最初验收状态。见 [平台规范接入记录](douyin-policy-2026-11-12.md)。

2026-11-12，Asia/Shanghai。用户确认 Content 按需加载 Skill，按 Skill 写作，不增加选角度步骤；修订只修改审核指出的问题；先完成独立模块，共享规范后续提供。

## 交付

- `agent/src/agents/content/`：固定 Prompt、SDK 子 Agent 定义、五个 Skill 的目录与按需 MCP 读取、可选经验查询、宿主集成工厂。
- `shared/src/schemas/content-execution.ts`、`content-validation.ts`：可信输入、模型结果、宿主结果及范围/引用/修订校验。复用既有 ContentPlan 和 Supervisor 创作交接形状，不改变现有业务接口。
- Skill 加载路径改为用户整理后的 `agent/skills/`；humanizer 目录和入口规范为 `humanizer/SKILL.md`。Skill 原始正文未改写，被用户移除的脚本和案例没有恢复。
- 实际交付的 Skill/参考文件记录准确内容摘要；模型初始只得到目录，已列目录不冒充已加载。读取前后均由宿主执行权适配器复核。
- 修订 targets 绑定真实审核问题/建议及字段；默认保护其余文案和分页，只有明确的页面问题及宿主 pages 范围才允许重新分页。同一允许字段内的语义修改是否与问题相关，仍需后续 Review 核对。
- 共享规范占位不作为正式规范：元数据记录 `standardsStatus: pending`，允许生成待后续审核的策划，不宣称已通过正式审核。

## 验证

Content 针对性测试 23 项通过，覆盖 Skill 目录/正文、资源路径、实际读取记录、取消/撤权、完整 JSON、资料不足、研究范围、证据缺口、引用性质、修订越界、结果装配篡改、提交失败与重复/并发接收、可选记忆执行绑定及真实 SDK MCP 工具协议。构建后的 Content/Skill 测试也通过。

共享测试 54 项通过；Agent 测试最终复跑 181 项通过。首次 Agent 全量测试有一项既有 `supervisor-sdk.test.ts` 的 `denied-then-token-limit` 调用计数断言失败（观察到 3，预期 2），单独复测 7 项及随后全量复跑通过，未更改该测试或 Supervisor 执行逻辑。保留这一波动记录，不把它算作 Content 验收覆盖。

全项目类型检查、构建、契约一致性检查、本次代码的 ESLint 与格式检查通过。前端构建仍有既有的大于 500 kB bundle 提示。

## 范围

没有业务库迁移或数据写入，没有付费模型/嵌入调用。没有把 Content 注册到 Supervisor，没有数据库提交器或 Content/Review 自动修改调度，也没有真实发布。未来运行宿主须绑定原生子 Agent 身份、实际调用及执行权，提供真实 assemble/commit 适配器并处理跨进程幂等和事务。

模块接入说明见 [Content 独立模块与按需 Skill 加载](../architecture/content-skills.md)。
