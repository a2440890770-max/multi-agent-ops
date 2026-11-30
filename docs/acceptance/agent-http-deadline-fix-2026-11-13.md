# Agent HTTP 等待时限修复

## 问题

任务“测试测试”第 5 次执行（d51d7ae4-3ddd-4836-b217-14e9a9a19241）从北京时间 2026-11-13 15:32:01 到 15:37:02，持续 300.956 秒后以 AGENT_NETWORK_ERROR 停止。调用账本截止时间为 15:47:01，冻结的 Supervisor 时限为 900000 毫秒。Agent 在研究完成后才发送最终 HTTP 响应，因此原生 fetch 的默认 300 秒响应头等待时限会提前终止连接。

原执行未保存底层网络异常，不能还原该连接的完整异常对象。但运行时内置 Undici 的默认值、真实执行时长及本地缩短时限的复现均吻合：UND_ERR_HEADERS_TIMEOUT 被客户端统一转换为 AGENT_NETWORK_ERROR。断开前研究登记仍在更新，服务没有重启。

## 修复

- 引入固定版本 undici 7.30.2，为 AgentClient 创建专用 dispatcher，关闭额外的 headersTimeout 和 bodyTimeout。调用仍受执行器传入的 AbortSignal 控制；现有 15 分钟调用/步骤时限、20 分钟累计执行时限及租约检查继续生效。未修改全局 dispatcher、网页请求代理、服务凭据、重定向或重试规则。
- 已建立连接的等待时限服从调用截止时间，建立连接本身仍保留传输层的连接超时。
- 调用截止信号的 TimeoutError，以及连接、响应头、响应体的明确超时，归类为 AGENT_REQUEST_TIMEOUT；人工取消保留 AGENT_REQUEST_CANCELLED；连接拒绝、重置等故障保留 AGENT_NETWORK_ERROR。错误正文和凭据不写入用户提示。
- 执行失败提示分别显示“等待 Agent 服务响应超时”“后端与 Agent 服务连接失败或中断”“Agent 服务请求已取消”。调用账本到期时仍优先按已有 EXECUTION_CALL_TIMEOUT 结算。
- 记忆搜索的既有一次临时故障重试继续识别新的超时原因码；已取消请求不发起第二次尝试。未启用真实任务的自动重跑。

专用等待配置依据 [Undici Client 文档](https://github.com/nodejs/undici/blob/v7.30.2/docs/docs/api/Client.md)。Node 内置 fetch 与独立 Undici 包的类型版本可能不同，代码仅在 dispatcher 类型边界显式转换；实际请求仍由原生 fetch 执行。

## 验证

- 新增真实本机 HTTP 慢响应头、慢响应体测试，将 HTTP 默认超时缩短以快速复现。旧实现会提前报网络错误，修复后在调用截止时间内成功收到完整结果。
- 真实 AbortSignal.timeout 和人工取消分别在等待响应头、接收响应体时生效，连接关闭且请求只发送一次。
- 明确的三种传输层超时与普通连接故障分类正确，服务私有错误文本不泄漏。
- Backend 全部 41 项测试通过；Agent 执行链路 9 项、Research 执行链路 15 项独立 PostgreSQL/HTTP 集成测试通过；相关记忆搜索超时与取消测试 8 项通过。
- 超时和连接故障原因分别保存到任务、调用历史并展示，不自动重发模型请求。取消、迟到结果隔离、资料打包和费用记录的既有测试继续通过。
- Backend 构建、相关 ESLint 与 Prettier 检查通过；运行中的 Backend 和 Agent 健康接口均返回 200。

集成测试仅创建并清理独立测试数据库与角色，使用离线 SDK 和网页夹具。未自动重跑原业务任务，未改写其执行、研究或费用历史；未为验证发起真实模型调用或等待一次完整的五分钟故障。
