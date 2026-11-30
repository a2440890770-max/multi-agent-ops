# Review Agent 独立模块

> 2026-11-12 运行链更新：Research 后自动进入 Content → Review；只修订阻断问题，最多三次。已接通原生子 Agent 分派、后端提交、Review 按需经验查询、逐版历史与人工批准页面。采用逐步骤冻结输入和独立 SDK 会话；下文“未接入/无工具”说明保留为早期阶段记录。本机业务库已应用 0025（26 项已应用、0 项待应用）；其他环境仍需迁移，尚未进行付费模型验收。见[实现与离线验收](../acceptance/content-review-execution-2026-11-12.md)。

当前已实现 Review 的 Prompt、共享抖音平台规范 Skill、SDK 子 Agent 定义、接入工厂和共享 Schema/校验，以及离线测试。[0016 存储迁移](review-storage.md)已应用到本机业务库，复用现有表保存完整策划包、逐版审核与周期汇总，并预留三轮修改约束。数据库提交器、页面、真实 Content 分派和修改编排尚未接入；本模块只负责「对当前这版图文策划包给出结构化审核结论」，不决定轮次、不批准、不发布。

## 已确认规则

- Review 只审核 Content 交付的策划包，输出检查项、阻断问题和修改建议；不生成或改写内容。
- 平台风险检查使用共享 Skill `douyin-policy`；事实引用、策划完整性和输入明确要求继续独立核对，Prompt 不内联平台规则细则。
- 语气/风格纳入审核，但只核对「是否符合 Skill 声明的规范」，不做超出规范的审美偏好判断。
- 问题分两类：`deterministic`（规则/规范偏离）与 `factual`（事实/夸大/推断写成事实）。不存在 `subjective` 分支。
- `pass` 仅表示当前版本达到交接门槛，不等于人工批准，也不授权发布；人工批准是独立操作。
- 不负责追踪修改轮次；轮次与编排由执行器控制。

## 共享 Skill

2026-11-12：用户提供并授权接入 `douyin-policy`，固定放在 `agent/share-skills/douyin-policy/`。原始 SKILL.md 与 references/rule-summary.md 均完整保留；旧 douyin-image-text-review 占位已移除。

Content 和 Review 通过同一个共享加载器预加载完整正文及规则摘要；两文件共同决定 SHA-256 版本，不只记录入口版本。正文或摘要缺失/无效则失败，不冒充已加载。Review 工厂创建时冻结这一版本，结果装配器收到该版本的独立副本，提交校验不重新读取磁盘上的新版本。

它提供平台风险初筛，不能保证过审或证明平台当前规则已经核验。仅核对实际输入的图文策划，未提供的成品图片、音频、视频或评论不能声称已审查。Skill 的自由文本风险表映射到现有 JSON 检查项、阻断及建议；Review 仍无工具，不因政策中的核验流程自动获得联网、访谈或内容改写能力。

getReviewPolicySkillMetadata/loadReviewPolicySkill 提供当前加载接口。旧 getDouyinImageTextReviewSkillMetadata/loadDouyinImageTextReviewSkill 函数名保留为兼容别名，返回实际 douyin-policy，而不是旧占位内容。

## 契约分层

| 契约                         | 提供方              | 用途                                                                                              |
| ---------------------------- | ------------------- | ------------------------------------------------------------------------------------------------- |
| `ContentPlanSchema`          | Content（后续设计） | 最小策划包：标题、正文、逐页文案、画面建议、项目链接、claim 引用                                  |
| `ReviewedContentSchema`      | 宿主                | 一版内容版本的身份 + `plan`，供 Review 引用                                                       |
| `ReviewContextSchema`        | 后端                | 执行标识、选中项目、被审内容、研究结果、账号上下文、规则、运行时上下文                            |
| `ReviewResultSchema`         | Review 模型         | outcome、checks、blockingIssues、suggestions、scores、basisRefs                                   |
| `ReviewAcceptedResultSchema` | 宿主装配并校验      | 模型结果 + 宿主拥有的 id/contentResultId/execution/selectedProject/metadata；通过全部检查后才提交 |
| `ReviewRunResultSchema`      | 后端执行器          | reviewed，或 failed/cancelled 且 result 为 null 的失败记录                                        |

`ContentPlanSchema` 当前仅为 Review 所需的最小形状，随 Content Agent 设计扩展为完整策划包。

## 结果判定与校验

- 2026-11-13：Prompt `review-d10-v4` 在运行时附加宿主生成的 `allowedReferences`，与共享校验器复用 `buildReviewAllowedReferences`。`basisRefs` 和两种 `relatedRefs` 必须逐字选择该清单；输入中的 evidence/material/研究结果/执行标识、Skill 名称、URL、字段路径不会因“真实存在”而自动成为合法引用。平台或写作规范依据在说明文字中表达，引用指向相关内容、页面或输入规则。
- 引用错误在原生子 Agent 会话内按现有最多三次输出尝试纠正；纠正提示给出具体错误码、数组位置及有界错误值。纠正用尽时，`structuredOutputDiagnostic.reviewReferenceFailure` 与 `sdkTrace.outputRejections` 保存具体引用诊断，最多每次 20 条、每值 256 字符，完整审核正文不落入诊断。该失败属于 `semantic_validation_failed`，不再误记为 `sdk_error`。
- `pass` ⟺ `blockingIssues` 为空；`changes_required` / `manual_required` ⟹ `blockingIssues` 非空。
- `blockingIssues[].kind` 只能是 `deterministic` / `factual`，`relatedRefs` 非空且只能引用输入中真实存在的 id（page / claim / gap / source / rule）。
- `factual` 阻断至少引用一个 claim 或 gap id，保证事实问题可回查。
- `checks` 中 `warning` 级不阻断，只有 `blockingIssues` 决定 outcome。
- `content.claimRefs` 引用的 claim 必须真实存在且 `role` 与 claim 的 `kind` 一致；页面 `claimIds` 必须是已声明 `claimRefs` 的子集。
- 结构化校验不证明自然语言判断真实；是否夸大、证据是否真正支持表述仍由 Review 按 Skill 语义判断。
- 输入研究只允许同一 `taskId`、同一 `attemptId` 的真实已登记结果；研究可以有不同的 `stepId` 和 `inputSnapshotId`。不允许跨任务或跨执行复用。
- 输入研究必须通过 `validateResearchResult` 的业务校验，包括证据/材料/来源引用、ID 唯一性和报告一致性；该校验不证明记录真实存在，可信存储读取仍由宿主负责。
- 审核结果的 `execution` 四个字段必须与本次审核输入完全一致，`contentResultId` 必须等于本次被审内容 ID。宿主必须保证每个内容 ID 对应不可变版本，并从存储冻结完整输入；0016 为存储层增加策划包哈希和绑定约束，审核输入契约仍通过内容 ID 引用不可变版本。

## 装配、校验与提交

`createReviewIntegration` 必须分别提供 `assembleResult` 和 `commitResult`，不再接受旧的、混合装配与持久化职责的 `acceptResult` 配置回调。对外仍通过 `integration.acceptResult(request)` 接收结果。

1. 检查取消状态，解析并校验输入上下文，固定独立副本。
2. 接收符合 `ReviewResultSchema` 的对象或完整 JSON 字符串。拒绝 Markdown 围栏、附加说明、非法 JSON 和多余字段；不从普通文本中提取 JSON。
3. 调用 `assembleResult({ context, result, metadata, signal })`。metadata 包含本次实际预加载的 Prompt 和平台规范版本。这是无写入适配器，只能从真实记录补充宿主身份与元数据，不能持久化或改写模型结论；它获得独立副本，不能改变本次校验基准。
4. 再检查取消状态，执行 `validateReviewResult`，校验装配前后模型结论一致、Prompt 版本和唯一共享 Skill 的名称/版本。
5. 提交前检查取消状态，调用 `commitResult(result, signal)`，等待成功后才返回。装配、校验或提交失败原样上抛，不隐式重试、不产生默认通过结果。

当前没有真实数据库提交器。0016 的触发器补充归属、快照、实时取消/租约及唯一性护栏；未来 `commitResult` 仍必须在同一事务中检查真实执行权 token、审核步骤及输入快照、不可变内容版本和幂等键，再提交结果。模块只能保证调用提交器前的取消检查；提交开始后的取消竞态、重复调用和不确定写入结果由提交器的事务与幂等机制处理，不能把 `AbortSignal` 当作数据库回滚保证。

## 子 Agent 定义与输出边界

项目锁定的 SDK `0.3.311` 的 `AgentDefinition` 没有独立 `outputFormat`。因此 Review 的 `ReviewResultSchema` JSON Schema 内嵌进 Prompt，宿主侧经输入/JSON 校验 → `assembleResult` → `validateReviewResult` 及版本校验 → `commitResult` 接收结果；这是提示约束，不是 SDK 保证的结构化输出。

Review 的 `tools` 固定为 `[]`：不开放 `WebSearch` / `WebFetch` / 媒体工具，也不需要 `StructuredOutput`（那是主 Agent Supervisor 的机制）。子 Agent 只读上下文里已给出的策划包、研究结果与规则。

版本常量：Prompt `review-d10-v2`；定义 `review-definition-d10-v2`；Skill 版本使用实际正文与规则摘要的 SHA-256。

## 待接线

- 真实 Reviewer 分派（Supervisor 后续开放 Content/Review 子 Agent）、SDK 原始消息提取及有限格式纠正；当前只接收完整 JSON 字符串或结果对象。
- 数据库执行器、任务页面、真实模型联调。
- 三轮修改编排器（初稿 + 最多 3 次自动修改，每次重审；人工接管/裁决/终止）。

## 文件

- `shared/src/schemas/content.ts`、`review.ts`、`review-validation.ts`：最小策划包、Review 契约与校验。
- `agent/src/agents/review/{prompt,definition,integration,skills,index}.ts`：Review 模块。
- `agent/share-skills/douyin-policy/`：共享平台规范正文及规则摘要；`agent/src/agents/shared/douyin-policy.ts`：统一加载与版本标识。
- `shared/tests/review.test.ts`、`agent/src/review.test.ts`：离线测试。
