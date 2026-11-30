# D12 Memory Manager 写入与偏好整理

2026-11-11，Asia/Shanghai。采用三个独立写入接口，共用 Backend `MemoryWriteService`。本批实现写入、人工确认及偏好自动整理，不代表 D12 全部完成。

## 实现范围

| 接口                                               | 行为                                                                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/memories/preferences`                | 提交 extractionId、suggestionIndex、账号及 confirmed:true；服务端读取建议和来源，不接受前端自填正文或原话；保存偏好并入同步队列 |
| `POST /api/v1/tasks/:taskId/memory-candidates`     | 保存候选、证据快照及不确定性；仅业务库保存，syncStatus=not_required，不创建向量同步任务                                         |
| `POST /api/v1/memories/:memoryId/confirmations`    | 人工确认精确候选版本与范围，保留候选，创建独立 confirmed_experience 及 upsert 同步任务                                          |
| `GET /api/v1/tasks/:taskId/preference-suggestions` | 读取当前输入对应的整理状态、正文、原文引用、适用范围及保存状态；读取不触发模型调用                                              |

写入复用登录、CSRF、admin/operator 权限及幂等机制，事务内再次校验成员和资源归属。当前记录、版本、审计、幂等引用及必要的同步任务一起提交或回滚。幂等记录仅保存资源引用，不复制原文。候选确认使用数据库唯一索引防止并发或不同键重复创建副本。

证据支持同任务的已采用研究结果、文案版本及已发布记录。`evidence` 为 `{kind,id,version}`，版本分别为研究结果版本字符串、文案 versionNo 字符串、发布记录绑定的 contentVersionId。后端核对后保存快照和 SHA-256，不将外部资料当成用户原话。

## 自动整理及界面

- 创建任务、成功提交澄清答复时，在原业务事务中写入后台整理任务；重复提交或同来源哈希不重复入队，不自动回填旧任务。
- Backend Worker 调用 Agent 私有接口；Agent 沿用 Claude Agent SDK → DeepSeek 的结构化输出，单次最长 50 秒，SDK 预算上限 0.1 美元。生产调用会产生模型费用。
- 只读取本任务的 originalRequest 和已保存 clarification_answers。Agent 整理长期偏好，排除一次性要求；逐字引用必须来自对应原文。冲突或撤回无法判断时不生成建议。
- 整理结果不属于正式记忆，也不进入 Mem0。任务详情展示正文、理由、角色用途及原文；用户点击“确认保存为账号长期偏好”后才入库并排队同步。任务未绑定抖音账号时禁止保存。
- 整理不持有业务事务锁；90 秒租约、55 秒 HTTP 超时、最多 3 次领取，失败后按 1/5 分钟等待重试。中断恢复可能重发模型请求，不宣称外部调用 exactly-once。
- 新答复提交后，旧来源快照对应的建议不能继续确认。未配置模型或失败时展示状态，任务提交不等待模型。

## 本地迁移

用户明确授权备份后应用 0021。业务库 `agent_ops` 已从 applied=21/pending=1 升级到 applied=22/pending=0；记忆库未改动。

- 迁移：`backend/drizzle/0021_d12_memory_write.sql`，新增整理任务表、两张记忆表的 provenance 字段、候选版本确认唯一索引。
- 备份：`artifacts/database/backups/d12-memory-write-2026-11-11T10-42-24-676Z/agent_ops-before-0021.dump`，301271 字节，权限 0600；`pg_restore --list` 验证通过。
- SHA-256：`1fd18163d7d8e0423d1146b5b1ce3fba04b2c5619acfe3ea4bebb4313020aab5`。
- 备份及清单在 Git 忽略目录；迁移不调用模型或 Mem0，不生成真实业务记忆。

## 验证及限制

- `MEMORY_WRITE_BROWSER_URL=http://127.0.0.1:5197 npm run memory-write:test`：8 项通过。使用临时数据库、完整迁移、真实认证/HTTP/事务及 Chromium；仅替换模型返回，不调用付费服务。覆盖自动入队、偏好确认、候选隔离、并发确认、跨团队/跨任务拒绝、证据版本、成员失效、事务回滚、澄清来源变更、模型失败/领取上限及浏览器确认。
- `npm run db:test`：20 项通过；schema 再生成无变更。
- Shared 测试 45 项、Backend 测试 28 项及记忆/Agent HTTP 相关测试通过；整项目构建通过。
- 现有任务回归 77 项中 76 项首轮通过，1 项发现执行历史已返回的 SDK 追踪字段未在共享契约声明；补齐可选字段后，该失败项单独复测通过，保留现有历史查询行为。
- 浏览器截图：`artifacts/verification/d12-preference-confirmation.png`。

本次没有调用真实 DeepSeek、OpenAI 嵌入或 Mem0，仍需真实供应商验收。候选管理页面、记忆列表/历史、编辑/禁用/删除、完整同步故障补偿及创作上下文接入仍是后续工作。
