# D12 P0-5 受控检索调用链

2026-11-11，Asia/Shanghai。本轮范围是可独立验收的工具及私有调用链，尚未接入 Content/Review 的真实模型运行。

## 已确认规则

- 必要上下文由系统提供，可选经验由 Content/Review 按需查询；Supervisor/Research 不开放。
- “每步骤建议最多查询一次”只是提醒，不按调用次数硬拦截。
- 临时检索失败自动重试一次，共最多两次完整搜索。每次尝试前重新检查执行权；取消、过期、范围不合法及协议错误不重试。缺少配置、供应商拒绝等永久不可用直接返回不可用状态。
- 本次搜索返回且通过治理复核的经验全部返回，应用层不增加条数或 Token 裁剪。候选经验始终排除。

## 实现与入口

```mermaid
sequenceDiagram
  participant T as Agent 查询工具
  participant B as Backend Memory Manager
  participant D as 业务 PostgreSQL
  participant A as Agent 搜索 adapter
  participant M as Mem0 / OpenAI / pgvector
  T->>B: POST /internal/v1/memory-queries/search
  B->>D: 校验当前执行权与可用范围
  B->>A: POST /internal/v1/memory-index/search
  A->>B: POST /internal/v1/memory-queries/authorize
  B->>D: 再核对执行权并推导账号检索身份
  B-->>A: userId 或不可搜索状态
  A->>M: 受限搜索（单次、无内部重试）
  M-->>A: 索引结果
  A-->>B: 仅 collection、providerId、score
  B->>D: 复核当前状态、版本、范围、正文摘要和执行权
  B-->>T: 业务正文、版本、依据、不确定性、状态及尝试次数
```

- 模型工具 `mcp__memory__search_confirmed_experience` 只接受 `query` 和 `goal`。宿主通过 `createMemoryQueryTool` 的闭包绑定执行凭据；团队、账号、用途、角色、过滤器和向量库连接信息不进入模型工具参数。
- 三个私有 HTTP 入口均校验服务间 Bearer 凭据，响应设置 `Cache-Control: no-store`。模型不能提交任意索引候选给一个“正文解析”接口；解析仅由后端内部调度。
- 执行绑定核对 task、attempt、generation、executor、claimToken、step、inputSnapshot、活动 model call、租约与调用截止时间。任务须仍在运行且未取消、未终止、未进入发布；冻结输入账号必须与当前任务账号一致。
- `MemoryQueryService` 从真实步骤取得角色，从任务取得团队与账号，用途固定为 `creation`；仅 `active`、当前版本已确认、适用范围匹配且当前索引摘要一致的 `confirmed_experience` 可返回。向量正文及 metadata 不作为治理依据。
- 同一业务记忆的重复投影按最高分合并。部分有效记忆缺少索引时，已核对结果照常返回并标记 `index_not_ready`；重复投影不能掩盖其他记忆的索引缺失。
- `no_results`、`index_not_ready`、`semantic_unavailable` 分开表达。返回 `searchAttempts`（0–2），可选经验不可用不伪装成“没有经验”。调用者可用已有必要上下文继续；SDK 工具对不可用返回 `isError: true`。

## 搜索执行与技术参数

后端是唯一的完整搜索重试调度者。Agent 每次搜索使用隔离子进程；单次上限 20 秒，超时、客户端断开或服务关闭会终止进程，等待退出后才结束尝试，避免遗留连接和重复后台搜索。Backend 整体上限 55 秒，工具请求上限 60 秒；普通启动不调用嵌入。

锁定的 Mem0 3.3.1 内置 OpenAI embedder 不开放关闭自动重试的配置。本入口使用其公开自定义 embedder 接口，仍调用官方 OpenAI `text-embedding-3-small`、1536 维，显式 `maxRetries: 0`，不改变已有索引的模型、集合或预处理配置。搜索客户端关闭 SDK 历史写入；查询过程不创建业务记忆。

仍沿用 Mem0 3.3.1 默认 `topK=20`、`threshold=0.1`，无应用层二次截断；“全部返回”指这次 SDK 搜索实际返回且通过治理复核的结果，不代表全库穷尽。SDK 的实体增强可能额外生成嵌入，因此完整搜索尝试次数不等于 OpenAI HTTP 请求次数或实际费用。本轮不声称已经计量真实供应商费用。

## 验证与复现

运行 `npm run memory-query:test`：创建随机命名的本机隔离 PostgreSQL 数据库，应用真实迁移并启动真实 Backend/Agent HTTP 服务。使用合成索引端口，不调用供应商。覆盖 SDK MCP 协议实际调用、重复查询、权限范围、候选和伪造正文排除、无索引、全部结果返回、重复投影、失败重试、取消传播、途中禁用/删除及旧执行权拒绝。

进程边界单元测试覆盖 IPC 结果验证、进程退出、超时与取消清理。另用真实锁定 Mem0 SDK、内存向量存储和合成嵌入验证生产自定义 embedder 的兼容性，并用 OpenAI 客户端的离线 HTTP 端口验证 429 不在客户端内部重试；这些合成嵌入不作为真实召回验收。

本批验证结果：

- `npm run memory-query:test`：17 项真实隔离业务库、双向 HTTP 和 MCP 协议集成测试通过。
- 搜索 adapter、进程边界、自定义 embedder、治理策略、Agent HTTP 服务和客户端相关单元测试共 21 项通过。
- 全项目类型检查、构建、公开契约一致性检查及本次涉及代码的 ESLint 检查通过。前端构建仍有既有的大于 500 kB bundle 提示，不影响构建成功。

## 后续边界

尚未向生产 Content/Review 模型运行注册该工具；必要上下文自动组装、实际使用引用持久化、运行中记忆撤销后的整条任务中止/批准失效分别属于后续 P1 工作。公开管理语义搜索接口与本次私有执行入口分开，仍未在本轮实现。

本轮无数据库迁移、未修改现有业务数据、未对真实 Mem0/OpenAI 执行召回验收。测试仅创建和销毁隔离数据库；真实中文召回及供应商故障恢复仍属 D12 端到端验收。
