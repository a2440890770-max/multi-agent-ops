# D12 P1-3 管理搜索

2026-11-12，Asia/Shanghai。实现用户已确认的首期范围：文字查找覆盖管理记录，语义搜索只覆盖有效已确认经验。本批不包含尚未接通的版本历史、同步任务列表及逐任务重试接口。

## 接口与行为

- `GET /api/v1/memories`：只接受 `purpose=management`。新增可选 `query`，去除首尾空白，长度 1–4000，按忽略大小写的字面子串匹配 ID、类型及未删除正文；`%`、`_` 不作通配符。覆盖候选和禁用项，删除记录只按 ID/类型查找，不搜索历史正文或来源副本。保留类型/状态筛选和稳定游标，query 与筛选绑定游标，改变条件后旧游标返回 400。不调用索引或嵌入服务。
- `POST /api/v1/memories/search`：必填 `accountId/query/role/purpose/taskId`；`taskId` 可为 null，此时只匹配跨任务经验；指定任务时同时匹配该任务及跨任务经验。角色和用途是人工查看适用经验的筛选条件，不授予 Agent 执行权限。删除原契约的 `types` 参数，不能扩大到候选、偏好或任务事实。
- 人工搜索校验 Session、Origin/CSRF 和当前成员状态/角色/版本；账号必须属当前团队，指定任务必须属同团队和账号。搜索前、Agent 发起嵌入前及返回正文前重新核对。只返回 active、当前版本已确认、范围匹配、当前索引版本与业务正文摘要一致的 `confirmed_experience`。正文来自业务库，忽略向量正文和 metadata。
- 语义查询是只读 POST，不保存幂等结果或查询正文，不要求 `Idempotency-Key`。每次显式请求可能调用嵌入；审计仅记录操作者、账号、动作及请求编号等必要信息。`meta.replayed=false`。无结果、索引未就绪、语义依赖不可用分别返回 `no_results/index_not_ready/semantic_unavailable`；部分索引缺失可返回已复核结果并标记 `index_not_ready`。

## 调用链

人工请求 → Backend 绑定 Session 成员身份 → `MemorySearchService.searchManagement` → Agent 私有 `/internal/v1/memory-index/management-search` → Backend 私有 `/internal/v1/memory-queries/management-authorize` 重新授权 → 既有隔离搜索进程 → 业务库当前版本复核 → 人工结果。

两个新增私有入口均要求服务凭据；不修改模型查询工具参数或原有执行绑定路径。人工搜索复用索引 adapter、进程超时/取消和当前投影治理；临时完整搜索失败最多重试一次，永久不可用与协议/授权错误不重试。Backend 搜索上限 55 秒，前端 60 秒，取消沿 HTTP 链路传递。并发由 Backend 人工搜索和 Agent 搜索入口各限制为 32。沿用锁定 SDK 的 topK=20、threshold=0.1，不增加应用层二次裁剪；这不代表穷尽全库。

管理页新增文字查找、清除查找和显式语义搜索；语义结果独立展示，不受列表类型/状态筛选影响。提供角色、用途、可选任务筛选，说明嵌入费用和无任务时的范围，展示未命中、索引未就绪及服务不可用状态。启禁用/删除后清除已有语义结果，详情始终重新读取业务状态。

## 验证

- `MEMORY_QUERY_BROWSER_URL=http://127.0.0.1:5199 npm run memory-query:test`：25 项通过，包含原私有检索回归、人工搜索权限/范围、字面匹配、游标、删除、失败重试、途中撤销，以及真实浏览器交互。浏览器连接本地前端预览，API 经隔离 Fastify 实例转发，搜索经真实双向 HTTP 与合成索引端口；截图位于 Git 忽略的 `artifacts/memory/management-search-{desktop,mobile}.png`，已检查桌面及窄屏布局。
- `npm run memory-write:test`：18 项通过；该脚本的三个既有可选浏览器用例未启用。管理用途越界原测试预期 422，本次随收敛契约更新为字段校验 400。
- Backend/Agent 路由、投影治理及契约相关单元测试 18 项通过；契约一致性、全项目类型检查、构建及涉及代码的 ESLint 检查通过。前端保留既有大于 500 kB bundle 提示。

无数据库迁移或真实业务数据修改，未调用真实 Mem0/OpenAI；本批验证搜索治理与接线，不替代真实嵌入或中文语义召回验收。
