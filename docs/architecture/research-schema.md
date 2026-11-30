# Research 正文资料交接契约

2026-11-16 更新：新授权默认启用 [仓库源码分析](repository-analysis.md)，按问题读取仓库文档和相关源码，保留 commit、文件行号及验证状态。下文 README-only 限制描述旧获取路径；新路径通过独立的受控仓库读取工具执行。
2026-11-12 起，Research 只负责搜索和获取原始资料，不再返回研究报告。共享定义位于 `shared/src/schemas/research.ts`，业务校验位于 `research-validation.ts`。这是输出契约的破坏性变更；旧报告字段不作为兼容输出继续接收。

## 获取与交付

```text
WebSearch / WebFetch → 原文登记 → Research 正文资料包
                                  ↓
                          ready_for_extraction
                                  ↓
                     后续专门的信息提取 Skill（待接入）
                                  ↓
                           Content / Review
```

模型最终输出 `ResearchCollectionOutputSchema`：

- `schemaVersion: "2.0"`
- `materialIds`：模型可返回空数组占位；宿主根据当前授权的真实登记自动回填完整材料 ID 清单。

这个小对象仅用于发出收尾信号。宿主先确认调用已结束、没有待执行的资料跟进，再生成完整清单。缺字段、错误结构及虚构或重复 ID 仍拒绝；真实空登记保留空数组与 partial。模型不复制、重写或筛选正文；宿主从绑定的真实 registry 组装 `ResearchAcceptedResultSchema`，将正文完整放入 `materials[].content` 返回。

宿主交付字段为 `schemaVersion`、`status`、`request`、`sources`、`materials`、`warnings`、`toolAttempts`、`metadata`，以及结果 ID、版本、执行标识、授权和选定项目。原始正文保留实际取得的语言、顺序和内容，不生成模型摘要或观点。来源和获取记录继续由宿主登记，模型不能制造。

已删除 Research 的 `ResearchReportSchema` / `ResearchReport` 和 `report` 字段，以及报告中的 `summary`、`claims`、`sections`、`evidence`、`gaps`、`conflicts`、`suggestedAngles`、`changes`。新契约拒绝这些字段，不静默忽略。

## 正文与完整性

文字原文使用 `webpage_text` / `pasted_text`。`content` 保存文本，`truncated` 明确表示是否不完整。字幕、转写和抽帧仍保留原媒体位置。`search_snippet` 和 `sdk_processed` 只是线索，不能作为已经取得正文的证明。

GitHub 范围仅允许当前仓库根 README（含常见语言版本），首页只提取 README 区域，docs、CLI、配置及 SDK 子目录 README 均不能通过工具访问。该规则也检查跳转和最终 URL，宽泛官网授权不能放开其他 GitHub 文件。

独立 HTTP 读取成功后返回所取得的完整正文，不再按 `maxTextCharacters` 截去尾部；该配置只限制搜索摘要及 SDK 处理线索。HTTP 响应仍受 `maxResponseBytes`、时限、站点范围和编码/类型限制。读取失败必须保留警告，不能声称拿到全文或用模型补写。

`completed` 仅表示取得原始材料、无截断/失败且本轮必需站点搜索已尝试，不表示事实已经核验或内容可以创作。`partial` 保留实际取得的正文和获取限制。

## 历史与补充获取

历史字段由 `previousReport` 改为 `previousResult`；它引用同任务、同 attempt、同项目的历史正文资料包。新结果保留历史来源与正文，版本递增并引用 `parentResultId`，不得篡改旧正文。

补充获取按 `supplementScope.questionIds` 授权，不再选择研究报告中的缺口。补充提交及授权契约删除报告的 `gapIds` / `gaps`；数据库既有历史缺口列保留，新记录写空数组。任务详情的最新资料引用为 `latestResult`。

`ResearchRunResultSchema` 成功分支为 `outcome: "collected"`。失败/取消分支使用 `result: null`，不再包含 `report: null`。

## 下游边界

Supervisor 接收原文后返回 `ready_for_extraction`。当前任务保留在 `awaiting_content`，步骤提示“正文已取得，等待信息提取”，不启动 Content 或 Review。

Content / Review 所需的分析结构已从 Research 输出中分离到 `research-extraction.ts` / `research-extraction-validation.ts`，字段为 `extraction`。它是后续提取步骤的输入输出边界，不是 Research 原文返回内容；原文包不能通过这个边界冒充已提取结论。README 技术分析使用宿主内置的精简说明并由宿主校验；仓库源码分析由 DSH 通过受控工具执行，仅在授权时写入 extraction。`github-repository-analyzer` 仅用于读取历史报告。视频仍由 `video-content-extraction` 与三个受控媒体工具处理；不存在独立 `research-summarizer` 阶段。

## 存储与版本

新增迁移 `0026_research_original_materials.sql` 允许 `ready_for_extraction`，并在新研究结果写入时拒绝旧 `report`。历史迁移和历史记录保持不可变。读取历史报告时只投影已有来源、原文和获取记录，返回 partial 与历史提示，不返回旧总结或结论；新模型输出和新写入仍严格拒绝旧报告字段。启动检查要求此迁移已应用。2026-11-13 用户授权后已备份并应用到本机业务库，当前 `applied=27, pending=0`；其他环境不自动迁移。见 [应用记录](../acceptance/research-original-materials-migration-2026-11-13.md)。
