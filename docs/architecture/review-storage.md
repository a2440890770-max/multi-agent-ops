# Review 存储结构与迁移

> 2026-11-12 运行链更新：Research 后自动进入 Content → Review；只修订阻断问题，最多三次。已接通原生子 Agent 分派、后端提交、Review 按需经验查询、逐版历史与人工批准页面。采用逐步骤冻结输入和独立 SDK 会话；下文“未接入/无工具”说明保留为早期阶段记录。本机业务库已应用 0025（26 项已应用、0 项待应用）；其他环境仍需迁移，尚未进行付费模型验收。见[实现与离线验收](../acceptance/content-review-execution-2026-11-12.md)。

2026-11-10，Asia/Shanghai。用户确认 1A / 2B：一个审核周期覆盖初稿及后续修改；现在预留最多三次自动修改的存储约束，不启用自动修改。本批仅扩展现有表、索引和触发器，不实现数据库提交器、Content/Review SDK 分派、页面或审批接线。

新增迁移 `backend/drizzle/0016_d10_review_storage.sql`，同时维护 Schema、Drizzle 快照和迁移日志。已有 `0000..0015` SQL 不修改。迁移不新增业务表，不填充旧记录的策划包或研究关联，不创建周期、版本、调用或任务，不重置历史费用和执行次数。隔离测试通过后，已按用户授权应用到本机业务库 `agent_ops`，状态为 17 项已应用、0 项待应用；备份、数据保留及服务恢复记录见[部署验收](../acceptance/d10-review-storage-2026-11-10.md)。

## 扩展字段

| 表                   | 新字段                                                                                         | 用途                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `execution_attempts` | `review_cycle_id`                                                                              | 预留整个周期的 UUID；一旦分配不能更换或清空。无需提前插入周期汇总                                            |
| `execution_steps`    | `review_cycle_id`、`content_version_id`、`revision_round`                                      | Content/Review 步骤归属、Review 的被审版本、初稿 0 / 修改 1—3                                                |
| `task_contents`      | `plan`、`plan_hash`、`selection_id`、`research_result_id`、`content_step_id`、`revision_round` | 完整策划包及摘要，关联实际选题、同次执行的研究版本、生成步骤及轮次                                           |
| `task_review_cycles` | `attempt_id`、`initial_content_version_id`、`final_step_id`                                    | 整个周期的执行、初稿和最后一个终态 Content/Review 步骤；现有 `content_version_id` 表示最后成功保存的内容版本 |

旧记录新增字段全部为空。旧模拟产出仍走无 `plan` 的分支；旧人工提交仍可不关联执行尝试。新的自动周期必须完整填写关系字段，不能只在 JSON 中声明一个 Agent attempt 来绕过关系约束。

`plan` 保存当前 `ContentPlanSchema` 的完整 JSON，`plan.body` 必须与 `body` 相等。正文 `content_hash` 保留原算法；新增摘要按 PostgreSQL 的 JSONB 文本计算：

```sql
encode(sha256(convert_to(plan::text, 'UTF8')), 'hex')
```

宿主写入时应让数据库计算 `plan_hash`，不要用 JavaScript `JSON.stringify()` 的结果替代 PostgreSQL JSONB 文本。即使正文相同，标题、页面或依据变化仍会改变完整策划包摘要。应用层仍负责 `ContentPlanSchema` 和 Review 的完整 Zod/业务校验；SQL 负责存储归属及关键一致性，不能代替自然语言审核或完整 Schema 校验。

## 周期与逐次审核

`execution_attempts.review_cycle_id` 的唯一约束防止不同尝试复用同一个周期 UUID。步骤通过 `(attempt_id, review_cycle_id)` 外键绑定预留值，而非引用尚不存在的周期汇总。自动周期最终通过相同的外键绑定预留值，每个 attempt 只允许一份自动周期汇总。

- 周期运行期间：各 Review 步骤的 `frozen_input` 保存完整 `ReviewContext`，`validated_output` 保存完整 `ReviewAcceptedResult`；逐次结果有独立唯一 ID，终态不可改写。运行状态以步骤为准，不提前插入可变周期行。
- 周期结束：在 `task_review_cycles` 一次性插入 `completed` / `failed` / `cancelled` 汇总，保留现有禁止更新/删除的历史保护。初稿、最后成功保存的内容、最后终态步骤及配置版本都必须匹配实际记录。
- 周期完成条件：最后一次 Review 通过、要求人工处理，或三次修改用尽后仍要求修改。`completed` 不等于通过，更不等于人工批准；三次后仍阻断须由未来执行器转人工。
- 周期失败/取消：最后步骤必须是相应失败/取消终态，汇总保留此前已完成的审核。若初稿尚未成功保存，则没有满足现有内容外键的周期汇总，此时失败保存在 attempt/step。
- 不允许汇总中仍有 queued/running 步骤；汇总插入后不能再追加或更新该周期步骤。

汇总沿用现有 `ReviewCycle.records`，按完成步骤的 ordinal 顺序精确投影。每个记录的 ID、内容、outcome 和阻断项须对应实际输出；不能丢失、增加或改写记录来取得通过资格。约定投影：

- `checks`：每项为 `label + '：' + detail`。
- `blockingIssues`：保留 `id/kind/message`，`resolved` 为 false；后续版本通过不改写旧版本问题。
- `scores`：保留 `name/value`，`source` 为 `model`。
- `createdAt`：对应步骤完成时间，按 JavaScript 可表示的毫秒精度核对。

完整 `relatedRefs`、建议、评分依据、Prompt/Skill 版本等仍保存在步骤的原始接受结果中，不被汇总投影替代。现有人工审批资格函数尚未改为按多版本的最后一条审核判断，本批不启用自动周期审批；接线时必须保留旧问题历史，并使用当前内容版本的审核结论决定资格。

## 初稿与三轮修改预留

同一个周期允许每种角色每轮最多一个步骤：唯一索引 `(attempt_id, role, revision_round)`。初稿为 0，不计入 `auto_revision_count`。创建第 N 次 Content 修改步骤时，必须已经有前一轮完成且 outcome 为 `changes_required` 的审核，并且 ordinal 在其之后；通过或需人工处理后不能继续自动修改。

创建修改步骤的同一事务中，AFTER INSERT 触发器将 `auto_revision_count` 原子递增至 N。范围 0—3，不允许跳轮、手工清零或跳增；模拟模式不能借此取得自动修改能力。步骤失败不删除槽位、不退次数；技术重试修改原非终态步骤的重试计数，不重复创建步骤或消耗业务轮次。整个预留事务回滚时，槽位和计数一起回滚。

旧的“一次执行仅一个内容版本”唯一键替换为：

- 旧分支：仍限制每个 attempt 一条无策划包的产出。
- 新 Agent 分支：每个 attempt / round 仅一份完整策划版本；每个生成步骤仅一份产出。
- 同一 attempt 不能混入旧产出和完整策划包分支。
- 新 Agent 初稿不接旧版本作为父节点；修改版本必须以前一轮内容为父节点，保持任务内版本号递增。

不新增 `RevisionRound` 表：预留的 Content 步骤承担本批轮次槽位、状态及错误记录。完整自动修改编排仍待实现。

## 写入顺序与职责

未来提交器应统一按 task → attempt → step 顺序加锁，并核对调用方真实 claim token / generation：

1. 在有效当前 Agent attempt 上预留周期 UUID，或随新 attempt 初始建立预留；新 attempt 的修改计数必须为 0。
2. 插入初稿或修改 Content 步骤。后者同时预留次数；当前迁移不会自行调度它。
3. Content 成功后，在事务中将对应步骤置为 completed，再写入完整 `task_contents`。研究 ID、选题及步骤须真实存在；修改必须关联前一轮版本。正文和策划包哈希一起核对。
4. 插入绑定内容的 Review 步骤，同时冻结输入。内容身份、版本、轮次、完整 plan 和研究结果必须与数据库逐项一致；研究来自同一 task/attempt。
5. 对模型结果完成共享校验后，以同一事务写入步骤终态和结果。数据库再检查执行、输入快照、内容、选题、配置版本和 outcome/阻断一致性；取消、租约过期或旧 attempt 的迟到成功写入被拒绝。
6. 结束周期时一次性写汇总。在同一业务事务更新任务当前审核引用、使旧批准失效并写审计。这些业务操作不由本迁移自动执行。

Review 不占用 Research 专用的 `result_id/result_version/parent_result_id` 列，避免研究版本唯一键和报告链受到干扰。Review 结果保存在 `validated_output`，通过独立的 `(attempt_id, validated_output.id)` 部分唯一索引防重。对外完整幂等语义仍需提交器根据执行步骤与请求摘要实现。

已有 D9 Supervisor/Research 触发器逻辑保留，新增 Review 输出分支；不为 Content 开放未设计的结构化输出。计费、工具权限、真实 token 校验、SDK 分派及自动重试策略均不由这些存储约束替代。

## 验证与部署

```sh
npm run review-storage:test
npm run db:test
```

`review-storage:test` 在本机创建随机命名的独立数据库和低权限测试角色，测试后删除，不向业务库写数据，也不调用模型或网页。使用 `MIGRATION_TEST_ADMIN_URL`，未提供时仅读本机 `.env` 的 PostgreSQL 管理配置；不加载模型配置。覆盖 0015→0016 数据保留、首次/四次审核、证据快照和哈希、终态汇总、防重、失败槽位、取消、并发预留、事务回滚和多版本历史查询。CI 已加入该命令。

其他环境实际部署前需检查目标迁移历史，停止旧执行器，备份并验证备份，再按项目迁移流程应用新增迁移。不要修改历史迁移、跳过日志核对，或把隔离库验收当作目标环境已部署。本机业务库的部署已单独核对完成。
