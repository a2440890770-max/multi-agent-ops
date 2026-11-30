# XXAPI 热榜网络失败排查

任务“测试测试”：e783e8ae-4c96-4e1f-bbb3-da763eae9c0a；执行 e6566d1e-2b0c-4b48-8bbc-7d73666ddcbc。

2026-11-13 14:30:27—14:30:38（北京时间），github_hot 只读步骤失败，后续 Supervisor 步骤未启动并被取消。原执行记录的 Token 和费用均为 0，错误为 XXAPI_NETWORK_ERROR。

原实现只读取 env 中的 XXAPI Key，网络部分直接使用全局 fetch，没有使用项目配置的 AGENT_EGRESS_PROXY。复现原生 fetch 到 v2.xxapi.cn 的连接在 10000ms 后以 UND_ERR_CONNECT_TIMEOUT 失败；这早于模块 15 秒总超时，因此显示 NETWORK_ERROR 而非 TIMEOUT。通过指定代理可以收到 HTTP 响应。此前修复的 DeepSeek 代理只作用于 SDK 子进程，没有覆盖宿主中的热榜请求。

修复：显式代理存在时为固定 XXAPI HTTPS 端点建立独立 Node HTTPS Agent，局部覆盖继承的 NO_PROXY；不修改全局 fetch 或父进程环境，不改变密钥，不跟随重定向或自动重试。保留 HTTP/JSON/业务状态错误的区别以及取消清理。

修复后仅主动验证了一次真实热榜接口，业务状态 200，解析得到 13 个候选，耗时 212ms。没有发起模型调用或重新执行原任务，旧失败记录保留。机器可读记录位于 artifacts/verification/xxapi-network-diagnosis-2026-11-13-55ac82da-1ca6-4df7-bc85-55637fc5600d.json。

新增离线测试覆盖代理覆盖 NO_PROXY、CONNECT 无供应商凭据、失败不重试、压缩 JSON 原样解析和重定向不携带密钥跟随。原有热榜输入、HTTP 错误、取消、超时及数据解析测试继续通过；Agent 类型检查、构建和相关 ESLint/格式检查通过。
