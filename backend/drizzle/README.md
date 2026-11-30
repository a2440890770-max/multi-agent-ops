# 业务 SQL 迁移

> 2026-11-12 19:47（Asia/Shanghai）当前部署状态：本机业务库 `agent_ops` 已完成 0025，`applied=26, pending=0`。备份、35 张表数据一致性和服务健康均已核对；未触发任务或付费调用。见[正式应用记录](../../docs/acceptance/content-review-execution-2026-11-12.md#本机业务库应用记录)。下文早期“尚未应用”说明保留为阶段记录。

2026-11-12：新增 `0024_d12_memory_context.sql`，尚未应用到现有业务库。迁移扩展记忆引用的调用/交付关联、内容/步骤依赖及失效标记，新增同轮待重跑记录；内容仍不可编辑或删除，仅允许首次追加撤销标记。内容插入从交付记录补齐依赖并拒绝失效旧稿，人工批准也增加门禁。已人工批准的原版本不因记忆撤销而失效，发布仍检查既有资格。本轮不启用 Content/Review 运行链或实际自动重跑。新 SQL 已在隔离库验证，部署前按下述流程备份并执行 `npm run db:migrate`，详见 [引用与撤销拦截验收](../../docs/acceptance/d12-memory-context-2026-11-12.md)。

2026-11-10：`0016_d10_review_storage` 已按用户授权应用到本机业务库 `agent_ops`，应用后当时迁移状态为 17 项已应用、0 项待应用。新增 13 个字段、相关索引和触发器均已核对；业务数据指纹保持不变，部署前已备份并验证归档可读。此迁移不新增业务表、不启用 Content/Review 或自动修改。D12 后续迁移应用记录见 [D12 记忆治理迁移验收](../../docs/acceptance/d12-memory-migration-2026-11-10.md)。见 [存储设计与写入顺序](../../docs/architecture/review-storage.md)及[部署验收](../../docs/acceptance/d10-review-storage-2026-11-10.md)。

2026-11-09：新增待部署的 `0015_d9_research_commands`，包含研究资料提交/版本两张表、registryRevision、不可变和授权/资料成对提交保护。仅在隔离临时实例验证，**尚未应用现有业务库**；不修改 `0000..0014`，也不启用 Research。详见[本批实现与验收](../../docs/acceptance/d9-research-commands-2026-11-09.md)。

表定义位于 `backend/src/schema.ts`。`0000_d3_initial.sql` 对齐已有 D3 表：`teams`、`members`、`sessions`、`accounts`、`config_versions`、`audit_events`、`idempotency_records`，并保留原型 `tasks` 表。SQL、Drizzle 快照、迁移日志一起提交代码仓库，不提交本地数据或凭据。

迁移负责建立结构和版本管理；D3 已接通管理员初始化、Session 登录与业务接口权限校验，见[认证说明](../../docs/infra/auth.md)。成员管理、配置和其他业务处理仍为占位。`0001_d4_task_metadata.sql` 为 `tasks` 增加 `created_by`、`team_id`、`current_step`、`error_message`，以及两个外键和查询索引；旧任务的新增字段允许为空，不自动推断创建人或团队。任务仍含 `needs_human` 状态，不等于共享契约中的完整任务模型；后续需通过新迁移升级，不能删除旧数据后重建。

## 新环境

在仓库根目录运行：

```sh
npm ci
npm run env:setup
npm run db:migrate
npm run db:status
npm run dev
```

`env:setup` 创建本地 PostgreSQL、业务库和连接配置；迁移只操作 `DATABASE_URL` 明确指定的现有数据库，不负责创建数据库本身。初始迁移创建 8 张表、外键、检查约束、索引和 3 个更新时间触发器，不插入用户、默认口令或示例业务数据。`npm run dev` 不自动执行迁移。

## 已手动建表的环境

先备份目标业务数据库，再运行：

```sh
npm run db:status
npm run db:baseline
npm run db:migrate
```

`db:baseline` 逐项核对已有 8 张表的字段类型、可空性、默认值、主键、外键、唯一及检查约束、索引、触发器和更新时间函数；与版本化的 `0000_baseline.catalog.json` 完全一致后，才登记初始迁移的真实 SQL 哈希和版本时间。该核对文件来自空库执行初始 SQL 后的 PostgreSQL 系统目录，不包含业务数据。缺表或结构不一致时失败，不自动删表、补字段、重设密码或假装已完成。

登记只增加 `drizzle.__drizzle_migrations` 记录，不执行初始建表 SQL，不修改现有业务行。该日志兼容 Drizzle 的迁移记录格式。已登记后重复运行返回已应用；随后 `db:migrate` 只执行尚未应用的新版本。

若仅有部分表，或核对失败，应先比对真实结构与初始 SQL，在副本上验证明确的升级方案；不要清空数据库、使用 `push` 强行同步，或手工跳过核对写入迁移记录。

## 后续结构变更

### 已手动执行 D4 字段 SQL

仅适用于已登记 D3 初始迁移、并已手动执行本次四字段 SQL 的数据库。先备份，再运行：

```sh
npm run db:status
npm run db:adopt
npm run db:migrate
npm run db:status
```

`db:adopt` 只接管下一个待应用版本。它校验现有迁移历史、该版本 SQL 哈希及对应的 `0001_d4_task_metadata.catalog.json`，锁定并核对全部业务表的字段、默认值、约束、索引和触发器。核对文件来自独立临时库执行版本化 SQL 后的系统目录，不从待接管业务库反推。完全一致后仅新增一条迁移记录，不重跑添加字段 SQL，不更新业务数据。任何偏差或缺少核对文件都拒绝登记，事务失败回滚；重复执行返回已应用。

尚未手动改表的环境直接执行 `npm run db:migrate`。不要修改已登记的初始 SQL，也不要用 `IF NOT EXISTS` 掩盖字段或约束差异。该命令不跳过初始基线核对，不为没有登记历史的数据库自动接管。

### 常规开发流程

`0002_d4_create_task.sql` 补齐创建契约需要的 `account_id`、`reference_inputs`、`lifecycle`、`revision` 及约束。旧任务保留原有数据，账号不自动回填；参考资料默认空数组、生命周期默认开放、版本默认 1。`execution_status` 改为可空并移除排队默认值，新建草稿无尝试时为 null；旧状态值不变。迁移不创建平台账号或业务任务。

1. 修改 `backend/src/schema.ts`。
2. 运行 `npm run db:generate -- --name=描述本次变更`。
3. 评审新增 SQL 和快照；涉及旧数据时补充回填或转换语句。
4. 在临时数据库/恢复副本验证，部署时运行 `npm run db:migrate`。

已应用的 SQL 不允许回头编辑；用新的迁移修正。迁移入口检查本地历史前缀与数据库中的哈希和版本，发现已编辑、缺失或来自不同版本的历史即拒绝执行。所有待执行 SQL 和版本记录在同一事务中应用，失败一起回滚；并发执行通过数据库事务锁串行化。操作前应备份；此流程不提供自动降级命令。

Drizzle Kit 快照不记录 PostgreSQL 函数和触发器，因此 `set_updated_at()` 和 `teams`、`members`、`accounts` 的触发器保存在初始 SQL 中。以后修改这些对象需要评审新的自定义 SQL 迁移；不要认为 `db:generate` 会自动检测它们的差异。

迁移禁止指向系统库、已知记忆库或 `MEM0_DATABASE_URL` 指定的库；Mem0 私有表、pgvector 扩展及 SQLite 历史不由本迁移管理。已有实例的管理员/运行角色分离仍应按 `docs/architecture/memory.md` 的迁移步骤单独处理。

## 验证

```sh
npm run db:test
npm run check
```

`db:test` 使用本地 `.env` 的 PostgreSQL 管理身份创建随机命名的独立测试数据库，用完删除；也可显式提供 `MIGRATION_TEST_ADMIN_URL`。不会向业务库写测试数据，也不调用外部 API。测试覆盖空库、已有表接管与数据保留、结构不符拒绝接管、约束和触发器、重复执行、后续增量升级、失败回滚及历史校验。CI 同时验证新业务运行角色可以实际执行迁移。

### D4 执行尝试与模拟执行

`0003_d4_execution_attempts.sql` 增量新增执行尝试、步骤、模拟产出以及任务当前引用/工作代次，并关联任务审计。只新增结构和审计关联，不启动或重置已有任务。按正常 `npm run db:migrate` 应用；不手动修改旧迁移或重复建表。接口和本地模拟模式见 [任务说明](../../docs/infra/tasks.md)。

`0004_d4_clarification_answers.sql` 新增澄清答复记录表，通过任务/尝试复合外键和同问题唯一约束关联答复。应用后支持当前待澄清尝试继续执行，不会自动启动或改写已有任务。

## 旧人工版本分支与登录审计升级

旧人工创作分支曾独立创建 `editorial_*`、`content_versions`、审核、裁决和批准表。切换到当前 D4 代码后，认证审计需要 `audit_events.task_id`；若只验证数据库连通、没有完成当前迁移，登录会在写审计时返回 503，尚未进入密码校验。

迁移器现在只兼容 `scripts/compatible-migrations.mjs` 中明确列出的历史哈希和版本时间，并逐项核对旧表结构及不可变保护触发器。该记录始终原样保留，不删除、不改写、不伪造当前迁移；当前 D4 迁移继续按自身版本顺序追加。未知哈希、结构不符或保护触发器缺失仍拒绝升级。`db:status` 用 `retainedCompatible` 表示单独保留的已知历史记录数量。

遇到该情况，先完整备份业务库，再运行 `npm run db:status` 和 `npm run db:migrate`，完成后重新检查登录状态并登录。当前升级保留旧人工内容、审批数据和原账号密码。数据库缺字段时，登录页面会给出明确的结构升级提示；服务端仅记录安全的数据库错误码，不输出 SQL、参数或密码。

## D6 目标账号登记

`0006_d6_account_registration.sql` 为账号增加人工操作开关、独立登记版本、登记人和时间。已有账号保留昵称、UID、配置、官方授权和凭据引用；人工操作默认关闭，登记版本为 0。迁移不登记任何真实微博账号。管理员在“管理设置 → 目标账号与授权”登记后，任务详情才可能开放人工发布核对入口。详见 [本批验收说明](../../docs/acceptance/account-registration-entry.md)。

## D6 人工交接与冻结

`0007_d6_manual_handoff.sql` 新增 `task_publication_operations` 和 `task_publication_dispatches`，以及任务的交接/成功操作引用。交接快照及身份字段不可修改或删除；正文 SHA-256 与版本/账号/批准绑定通过约束核对。同任务、文案版本和账号永久唯一；活动交接和成功操作各自限制为一条。当前发送外键在事务提交时核对，保证交接和首次发送同时完整提交。

迁移只创建结构，不创建业务交接，也不执行真实发布。请先备份并执行 `npm run db:migrate`；禁止修改已应用迁移的 SQL。

## D6 回填与核实证据

`0008_d6_publication_backfill.sql` 增加 `task_publication_verifications`。每条证据绑定原操作、发送及操作人，保存实际正文、UID、服务端摘要、说明、人工确认与停止声明。唯一事实摘要防止重复回填；外键防止跨发送绑定；检查约束核对正文摘要与人工确认条件；触发器禁止修改或删除证据。状态更新和解锁由业务事务处理，迁移不修改已有交接或将任务自动标为成功。

## D6 同版本重新交接

`0009_d6_manual_publication_retry.sql` 在发送记录增加 previous_dispatch_id 和 reason。原有首次发送保持两个字段为空；后继发送要求关联同操作的前次发送并有非空原因。唯一键 `(operation_id, previous_dispatch_id)` 使同一前次发送最多生成一个后继，独立于 HTTP 幂等键的有效期；已有不可变触发器同时保护这两个新增身份字段。迁移不新建交接或修改已有结果。

## D7 发送占用与未决发送防重

`0010_d7_publication_send_claims.sql` 新增 `task_publication_send_claims`，每个发送编号最多取得一次不可变的适配器调用占用；复合外键绑定原操作与发送。新增部分唯一索引，使同操作最多有一个未决发送；内部模拟通道仅供测试注入，普通 HTTP 契约不能选择该通道。迁移不调用外部 API。验收与隔离测试方式见[发布防重说明](../../docs/acceptance/publication-deduplication.md)。

## D7 发送前校验与任务终止

`0011_d7_publication_preflight_termination.sql` 为任务增加终止人、时间与原因及其完整性/成员约束；执行尝试取消范围增加 `terminate_task`。迁移保留原有历史和旧终止状态，不伪造旧任务元数据，不发起外部调用。业务规则与验收见[发送前校验与任务终止](../../docs/acceptance/publication-preflight-termination.md)。

## D9 第一批：执行权与租约

`0012_d9_execution_ownership.sql` 为尝试增加执行器、领取标识、领取/心跳时间、租约和运行配置快照，为不可变的发布发送占用增加期限。迁移只增加结构，不启动、重置或改写旧尝试。升级前必须停止全部旧执行器；旧 running 记录随后由新版后台标为中断失败，旧 queued 记录仍可领取。已有错误、内容与配置保留。配置和验证见 [后台执行验收](../../docs/acceptance/background-execution-ownership.md)。

## D9 第二批：执行控制与预算账本

`0013_d9_execution_limits.sql` 增加执行限制快照、有效执行累计时间、步骤技术重试次数及到期时间，新增任务预算及逐次调用记录。调用身份和终态不可改写，任务预算上限与历史调用次数不可重置。迁移只补结构，旧错误、版本和历史保持不变，不追溯伪造旧调用消耗；升级前需停止全部旧执行器。详见 [第二批验收](../../docs/acceptance/execution-limits.md)。

## D9 第三批：研究持久化结构

`0014_d9_research_persistence.sql` 新增热榜快照、任务唯一选题、单次消耗的研究授权、来源/材料登记快照及本地媒体索引五张表，扩展步骤冻结输入/输出/报告版本、SDK 调用关联、真实 Agent 配置和等待状态。复合外键及不可变触发器保护归属、选题和历史；新 attempt 可以引用原选题，但不能引用旧 attempt 报告。旧模拟字段和数据保留，新增步骤/调用字段对旧历史为空。

2026-11-09 已按用户明确授权成功应用到本机业务库 `agent_ops`，核对五张新表、扩展字段、约束、索引及触发器后，迁移状态为 `applied=15, pending=0`；[应用与备份记录](../../docs/acceptance/d9-research-migration-2026-11-09.md)。未运行测试、类型检查或构建，不会自动抓榜或调用模型。生成 SQL 已调整复合唯一键与外键的创建顺序；自定义触发器不包含在 Drizzle 快照中。其他环境实际应用前需停止旧执行器并按已确认范围验证。完整结构、写入顺序及仍待接线的限制见[研究持久化说明](../../docs/architecture/research-persistence.md)。

## D12 记忆治理与平台迁移（已应用）

2026-11-11 同步恢复：`0023_d12_memory_recovery.sql` 已备份后应用到本机业务库，最新状态为 `applied=24, pending=0`。新增同步任务 `attempt_limit`，默认 4，保留历史累计次数；启动不会重置重试额度。核对机制、测试与备份见 [核对与恢复验收](../../docs/acceptance/d12-memory-inspection-2026-11-11.md)。

2026-11-11 后续：`0022_d12_memory_immutable.sql` 已备份后应用到本机业务库，当前 `applied=23, pending=0`；状态收敛为 active/disabled/deleted，旧 pending_reconfirmation 保守转为 disabled（本机 0 条）。不修改记忆正文或记忆库，不调用外部模型。见 [状态管理验收](../../docs/acceptance/d12-memory-lifecycle-2026-11-11.md)。

2026-11-11 补充：`0021_d12_memory_write.sql` 已在备份后应用到本机 `agent_ops`，当前 `applied=22, pending=0`。新增偏好整理任务表、来源快照字段与候选确认防重索引；写入及偏好整理范围、备份与验证见 [写入服务验收](../../docs/acceptance/d12-memory-write-2026-11-11.md)。下文保留 0017–0020 的历史应用记录。

`0017_d12_memory_governance.sql` 新增 `memory_records`、`memory_versions`、`memory_sync_jobs`、`memory_index_entries`、`memory_context_refs` 五张治理表。只创建结构，不写记忆内容、不调用 Mem0/OpenAI。`0018_d12_douyin_platform.sql` 将新账号默认平台改为 `douyin`，把已有 accounts 平台值标记为 `legacy_weibo` 以保留历史但阻止继续走微博发布流程；将核实 JSON 字段迁至 `observedAccountId`，保留已有正文、发布快照及 URL。管理员重新登记后账号才切换为 douyin。`0019_d12_memory_scope_fk.sql` 将记忆归属复合外键改为同时核对 team/account；`0020_d12_context_ref_attempt.sql` 为上下文引用增加 attempt 归属。

2026-11-10 已按用户明确要求应用到本机业务库 `agent_ops`；从 17 个已应用迁移升级 4 个版本，最终 `applied=21, pending=0`。五张表均已在 PostgreSQL 系统目录核对，共 76 列，初始均为 0 行；现有一条账号标记 `legacy_weibo`，未伪装为抖音；3 条发布核实历史的键均转换为 `observedAccountId`。应用前备份位于 [D12 记忆治理迁移验收](../../docs/acceptance/d12-memory-migration-2026-11-10.md)。迁移只完成结构与已有账号/核实 JSON 兼容转换，不代表 Memory Manager、同步 Worker、页面、Agent 接线或真实 Mem0 调用已完成。

## 0025 Content / Review 执行链

`0025_content_review_execution.sql` 为真实 Content 接受结果增加冻结输入、研究关联、轮次及实际 Skill 记录的输出守卫，并核对新执行链保存的策划包与接受结果一致。沿用 0016 三次修订与逐版审核约束，不新增表，不重置旧任务。已通过随机隔离库测试，并于 2026-11-12 19:47 备份后应用到本机业务库（26 项已应用、0 项待应用）；其他环境部署仍按既有备份、停旧执行器、迁移和服务恢复流程进行。见[运行链验收](../../docs/acceptance/content-review-execution-2026-11-12.md)。

## 0026 Research 原文交接（本机业务库已应用）

`0026_research_original_materials.sql` 新增 `ready_for_extraction` 决定并拒绝新 Research 输出中的旧报告字段；不修改历史记录、不增加表。启动检查要求此函数版本。先在独立临时 PostgreSQL 实例验证；2026-11-13 00:08（Asia/Shanghai）用户授权后，已完整备份并应用到本机业务库 `agent_ops`，当前 `applied=27, pending=0`。35 张业务表的数据及列定义均未变化，存储就绪检查通过；服务原本未启动并保持该状态。其他环境仍须应用迁移。见 [应用记录](../../docs/acceptance/research-original-materials-migration-2026-11-13.md)。

## 0028 任务图片独立上传（本机已应用）

`0028_task_publication_assets.sql` 增加任务级图片顺序表，保留旧版本素材选择并复制当前选择；原图内容版本字段改为可空，使无资料、无策划时也能上传。预览仍冻结有效批准、文案及有序原图；未决发布锁和跨任务隔离继续生效。已备份并应用到本机业务库，29 项已应用、0 项待应用，原业务表数据指纹一致。验证及备份见[独立上传验收](../../docs/acceptance/task-publication-images-2026-11-14.md)。

## 0029 Research 分析失败恢复（本机已应用）

`0029_research_analysis_recovery.sql` 增加 `awaiting_analysis` 等待状态、对应 Supervisor 决策和分析断点追加约束；将当前暂停且最新结果为 `ANALYSIS_FAILED` 的任务纠正到分析重试状态，不自动排队。已备份并应用，本机为 30 项已应用、0 项待应用。详见[分析恢复验收](../../docs/acceptance/research-analysis-recovery-2026-11-14.md)。
