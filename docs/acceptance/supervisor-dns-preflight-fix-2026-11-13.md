# Research DNS 预检失败修复

2026-11-13，任务“测试测试”（e783e8ae-4c96-4e1f-bbb3-da763eae9c0a），第 3 次执行（32ed3150-c4b3-4fc8-a60f-591c15cebbcc），在北京时间 14:46:44 以 SUPERVISOR_POLICY_FAILED 停止。内部诊断是 error_research_callback_rejected。

## 原因和修复

WebFetch 在 DNS 预检前先登记 running 和 countsTowardLimit=true。GitHub DNS 查询失败后，Agent 将调用改为 denied/DNS_LOOKUP_FAILED，并退回未实际执行的读取额度。后端把 countsTowardLimit 当作不可变调用身份，拒绝该快照并返回 409，最终触发 Supervisor 停止。

后端现在仅允许尚未产生来源/材料的 running WebFetch，在 DNS_LOOKUP_FAILED 或 PRIVATE_ADDRESS_DENIED 的终止拒绝状态下释放额度。调用身份、其他历史字段和已完成记录仍不可修改。真实失败的本地快照与数据库已有快照在只读事务中重新校验通过，未修改原记录。

Research 宿主现在显式使用服务传入的环境，并优先读取 AGENT_EGRESS_PROXY。只有 github.com 和 raw.githubusercontent.com 这两个固定公共域名可将解析交给项目显式代理；其他域名及其跳转目标仍检查公共地址，README 范围限制不变。没有配置代理时保留直接解析，DNS 异常保留 DNS_LOOKUP_FAILED。

CONNECT 隧道补齐取消和连接关闭处理，复用已经校验证书的 TLS 连接，并指定 HTTPS 默认端口，避免另开直连或生成错误的 Host: github.com:80。代理凭据只发送给代理。

按用户提供的端口，将本地 .env 的项目代理改为 127.0.0.1:12451。未改系统网络设置。

## 验证

- Agent 全部 223 项测试通过；Backend 全部 34 项测试通过。
- 本机独立 PostgreSQL 测试库与真实 HTTP 回调的 13 项集成测试通过。新增场景覆盖 DNS/私网预检拒绝退额后继续同轮获取、不重复分派、不收取拒绝请求费用，以及伪造退额和调用身份仍被拒绝。测试库和临时角色由脚本清理。
- 本地真实 CONNECT/TLS 回归覆盖成功读取、Host、代理认证隔离、证书验证、代理拒绝和取消。测试证书及私钥仅用于进程内 TLS 夹具，测试结束恢复信任列表。
- Agent 和 Backend 构建、相关 ESLint 和 Prettier 检查通过。
- 一次成功实网验证：测试解析器始终抛出“本机 DNS 不可用”，仍通过 12451 代理读取 https://github.com/openai/codex-security 的 README；取得 8122 字符、无跳转、耗时约 1.6 秒，无模型调用。

原失败任务未自动重跑，业务执行和费用历史未改写。
