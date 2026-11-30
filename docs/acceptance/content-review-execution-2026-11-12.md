# Content / Review 真实执行链：验收与业务库应用

> 2026-11-12 19:47（Asia/Shanghai）更新：用户明确授权后，0025 已备份并应用到本机业务库 `agent_ops`，现为 `applied=26, pending=0`；服务已恢复，业务数据未改变。下文“尚未应用”描述为此前离线交付阶段记录，正式应用详见文末。

2026-11-12，Asia/Shanghai。用户确认一起接通 Content 和前端；研究后直接创作，不新增“继续执行”按钮。自动修订只处理阻断问题，非阻断建议保留展示。验收只使用离线 SDK 响应、本机 HTTP 和随机隔离 PostgreSQL，不调用付费模型、搜索或嵌入服务。

## 运行行为

Research 的已登记报告被 Supervisor 接受并产生 `ready_for_content` 后，后端在同一事务中预留审核周期、冻结 Content 输入并排入初稿步骤；不再把新任务停在 `awaiting_content`。

每个 Content / Review 步骤由独立 Agent 服务内的 `runEditorialSupervisor` 通过 SDK 原生 `Agent` 工具分派一次命名子 Agent。主 Agent 只能协调，不能直接使用 Skill、经验查询或其他角色的能力。后端决定步骤顺序、冻结输入、执行权、预算、调用记账、取消及修订次数；一个步骤一个 SDK 会话，不能通过恢复旧子 Agent 绕过这些约束。

Content 通过 MCP 按需读取至少一个实际写作 Skill 后生成完整策划包。后端保存标题、正文、逐页文案、画面建议、项目链接、claim 引用、父版本、研究关联、轮次及完整 JSONB 哈希。原始接受结果、Skill 正文/参考文件摘要、Prompt 版本和执行元数据另存步骤记录。

Review 使用同一版已登记研究、不可变内容版本、账号配置、原始要求、澄清答复和交接约束。实际用于写作的规范按 Content 的版本/哈希复现，仅提供实际读取过的参考文件；文件变化时显式失败，不能拿新规范冒充旧版。平台规范仍通过共享 `douyin-policy` 预加载。

- `pass`：完成周期，任务变为产出就绪，等待人工批准。
- `changes_required`：只从 `blockingIssues[].targets` 构建允许修改的字段和页 ID；共享校验拒绝把非阻断建议变成修订范围。每次返回完整新版本，再运行 Review。
- 初稿为 0，自动修改最多 1—3，共最多四版内容、四次审核。数据库原子预留次数，失败不退次数，不能跳轮、清零或重复占用同轮槽位。
- `manual_required`：立即转人工，不消耗后续修改次数。三次用尽仍有阻断也转人工，不能取得批准资格。
- Content `needs_materials`：保留真实问题与失败记录，转人工；不创建伪造策划版本或通过结果。
- 失败、超时、取消、租约过期不自动重发模型请求。已采用版本和完成审核保留；运行周期在停止/中断后收尾，不恢复旧任务。

## 结果提交与工具边界

新增私有 `/internal/v1/editorial/runs` 和 `/internal/v1/editorial/results`。后者先保存已校验的候选结果，只有 SDK 本阶段成功结束、返回与候选一致、后端再次验证执行权及记忆依据后，才在事务中采用版本、提交审核并编排下一步。候选已保存但最终 SDK/网络失败时，不把候选当作已采用内容。未知调用、错误快照、失效 token、超时和迟到结果被拒绝，不重复写版本。

Content 与 Review 均可按需调用 `mcp__memory__search_confirmed_experience`；不自动预检索，不向模型公开执行 token 或服务凭据。查询绑定实际 task / attempt / step / snapshot / call / lease，继续复用既有后端治理、费用与交付记录。Supervisor / Research 没有新增记忆工具。记忆撤销后，采用事务继续拒绝受影响结果。

完整 Review 结果保存在步骤，周期汇总按步骤顺序投影并保留每个版本的问题。批准资格只依据当前内容版本的最后一次通过结论；旧版阻断不被删除，也不阻止已经重审通过的新版。旧的纯文案 280 字符检查不套用于图文策划，账号禁止词仍覆盖标题、正文、逐页文案和画面建议。

## 前端

任务详情展示完整策划包、逐页画面建议、研究引用和修改次数；真实策划不再标成模拟产出。内容历史可查看每一版完整策划，审核历史展示逐版结论、阻断及非阻断建议；当前审核面板只判断当前内容版本。批准按钮绑定内容 ID、正文摘要、审核周期和账号，仍是独立人工操作。

不新增继续执行按钮，不自动续跑历史 `awaiting_content` 任务，不接入成品制图或对外发布。

## 数据库迁移与部署边界

新增 `0025_content_review_execution.sql`，扩展现有步骤输出守卫以接受绑定冻结输入的 Content 接受结果，并核对新执行链采用的策划包与已校验结果一致。沿用 `0016` 的周期、版本、修订次数及审核约束；不改历史迁移，不新增表，不迁移旧任务状态、不重置费用。

本次仅对随机隔离库运行迁移与业务测试；没有修改业务库或 `.env`。上线运行前须按现有迁移流程将 0025 应用到目标业务库并重启服务。尚未进行付费模型行为验收，离线测试证明执行、权限和存储链路，不证明真实模型的写作或审核质量。

## 验证入口

```sh
npm run check
npm run research-execution:test  # 现同时覆盖 Research → Content → Review 与修订闭环
npm run review-storage:test
npm run agent-execution:test
npm run research-commands:test
npm run memory-query:test
npm run db:test
PLAYWRIGHT_FRONTEND_ONLY=1 PLAYWRIGHT_BASE_PORT=5187 npx playwright test tests/e2e/editorial.spec.ts tests/e2e/research.spec.ts
```

需要管理连接的命令通过既有测试环境变量指向本机 PostgreSQL；测试自行创建并删除随机库与低权限角色，不把管理员凭据写进日志。页面截图在 `artifacts/content-review-offline/desktop.png` 与 `mobile.png`。

## 最终验收结果

- `npm test` 全部通过，其中共享契约 55 项、Agent 193 项；包括新增的分派、修订范围、权限、取消/超时、写作规范版本和批准资格测试。
- 六组隔离数据库回归合计 103 项通过、0 失败、1 项既有可选浏览器搜索用例跳过；本次整链包含初稿、一次修订后通过、三次耗尽、立即转人工、缺资料、失败以及运行中停止后的周期收尾。
- 前端 Playwright 5 项通过，覆盖本次桌面/手机页面、版本历史、只批准当前版本以及既有研究页面回归。没有新增继续执行按钮。
- 类型检查、构建、契约一致性、本次修改文件 ESLint/Prettier 及 `git diff --check` 通过。Drizzle 生成器报告无结构差异。
- `npm run check` 停在全仓格式检查：已有 Easel 副本、portfolio、历史快照及其他文件不符合当前格式配置。扩大 ESLint 到全部首方源码时，另发现未修改的 `agent/src/memory/search-adapter.ts` 存在未使用的 `Memory` 导入。本次没有改写这些无关文件，不能宣称全仓 check 已通过。前端构建仍有既有的大于 500 kB bundle 提示。
- 0025 仅在隔离测试库应用；业务库、`.env`、付费模型/搜索/嵌入服务和真实发布均未操作。

## 本机业务库应用记录

2026-11-12 19:47:42（Asia/Shanghai），按用户明确要求将 `0025_content_review_execution` 应用到 `.env` 指定的本机业务库 `agent_ops`。

- 应用前为 `applied=25, pending=1`，唯一待应用版本为 0025；前置 0024 已安装，历史迁移哈希验证通过。
- 没有 queued/running 执行尝试、运行中模型调用、待处理记忆同步或偏好整理作业。已有等待选题、取消、失败、就绪任务及发布记录均保留。
- 暂停后端、Agent 的两个 watcher 及其服务子进程，共 4 个进程，隔离写入；迁移结束在 finally 中恢复原进程，未重建进程或修改其环境。前端与共享构建 watcher 保持运行。
- 使用同版本 PostgreSQL 容器制作完整 custom-format 备份，文件权限为 0600，目录权限为 0700。`pg_restore --list` 和完整归档解码（输出至 `/dev/null`）均通过，未覆盖或恢复业务库。
- 备份路径：`artifacts/database/backups/content-review-0025-2026-11-12T11-47-41.654Z/agent_ops-before-0025.dump`；大小 316,070 字节；SHA-256 为 `8e9b5464e9cffa4fe24964bb3866d7bdd388f14b57fd644217e2bfad257c024a`。
- 通过项目 `runMigrations` 迁移器在同一事务中应用唯一待执行 SQL 和迁移日志。完成后再次执行 `npm run db:status` 确认为 `applied=26, pending=0`。
- 核对 `research_step_guard_v16` 已包含 Content 接受结果的冻结输入/研究/轮次/Skill 守卫；`content_result_plan_guard_v25` 及 `task_contents_validated_plan` 触发器安装并启用，原步骤历史触发器仍启用。
- public 下 35 张业务表的行数和排序 JSON 数据指纹，在暂停前后迁移核对以及恢复服务后的再次核对均一致；迁移没有改写业务行，`.env` 没有变化。
- 数据库连接及临时表读写检查通过。后端 `/api/health`、`/api/ready`、Agent `/health` 和前端首页均为 HTTP 200；后端数据库 ready、记忆同步 idle，原进程恢复正常运行。
- 未启动/续跑任务，未调用付费模型、外部搜索或嵌入，未执行真实发布。数据库已具备新运行链所需结构；真实模型行为验收仍未进行。

私密备份目录中的 `before.json`、`after.json`、`backup.json`、`backup-list.txt`、`processes.json`、`resume.json`、`health.json` 和 `deployment.json` 保存本次状态、指纹及检查证据；目录已由现有 `.gitignore` 排除。

## 首次真实 API 试跑（19:52）

用户随后授权一次真实试跑并选择 `vercel-labs/agent-browser`。业务选题 API 受理成功，但 Supervisor SDK 在分派 Research 前失败，Content/Review 尚未触达；未自动重试，不能宣称真实整链已通过。详见[真实试跑现场与诊断边界](content-review-live-2026-11-12.md)。
