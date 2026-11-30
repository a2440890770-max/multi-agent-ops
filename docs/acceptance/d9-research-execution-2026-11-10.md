# D9 Research 执行链验收与启用方案

后续排查更新：已通过真实 SDK ＋本地模拟 API 定位 Supervisor 工具清单漏列 `StructuredOutput` 的配置缺陷并修复，详见[结构化输出排查记录](d9-supervisor-structured-output-2026-11-10.md)。该修复未启动新的付费调用；下文真实失败记录保留为历史现场。

2026-11-10，Asia/Shanghai。实现接续 11 月 9 日已确认的选题、授权及三组事务。后端、Agent 服务、Supervisor、Research 和最小页面已经接线；以下验收均为离线或隔离测试，未改实际 `.env`，未迁移业务库，未启动付费模型或外部网页访问。

## 后续实际启动结果（2026-11-10）

用户回复“启动”后，已按文末方案执行：业务库备份并验证归档可读，应用唯一待迁移的 0015（现在 16 项已应用、0 项待迁移），实际 `.env` 启用 agent／Research 及确认的计价，重启三个服务。前端 5173、后端就绪 3001、Agent 健康 3002 及后端到 Agent 的健康检查均返回 200。启动前不存在 queued／running 历史尝试。

创建并启动唯一验收任务 `628ae625-87bf-4083-8d5f-a0a551e808aa`，XXAPI 热榜成功入库（11 个候选）。随后首次真实 Supervisor 会话因 `SUPERVISOR_OUTPUT_INVALID` 失败；这只能证明返回内容未通过宿主结构化输出校验，尚不能确定是缺少 `structured_output` 还是内容结构不符。没有选题、没有研究授权、没有 Research 分派或报告，没有自动重试。真实 Research 兼容性仍未验证通过。

该任务费用账本保守保留 100000 Token／800000 微元（0.80 元）预占，不能将其当作供应商实际账单；XXAPI 费用仍标记未知。任务预算仍累计、不清零。服务继续运行，任务可在 `http://127.0.0.1:5173/tasks/628ae625-87bf-4083-8d5f-a0a551e808aa` 回查。

私密备份位于已忽略的 `artifacts/database/backups/research-enable-2026-11-10T03-17-12.173Z/`，服务日志、进程与任务结果位于已忽略的 `artifacts/verification/research-live-2026-11-10/`。未输出凭据，DeepSeek 密钥沿用进程环境，没有写入仓库。以下“待确认”方案保留为启动前记录；用户已经授权并执行上述步骤，后续新的付费重试仍需按约定确认。

## 结构化输出诊断与一次复查（2026-11-10）

用户要求保留诊断后再调用一次，随后明确授权仅将原任务累计 Token 上限由 100000 提高至 125000，保留原预占和人民币 1 元总上限。预算普通更新被不可变触发器拒绝；本次授权维护在事务和预算表独占锁下暂挂该单一触发器，更新该任务上限、原样恢复触发器并追加 `execution.diagnostic_token_limit_authorized` 审计后提交。没有修改历史迁移、函数或原调用记录。触发器最终状态确认为启用。

新增安全诊断契约：`hasStructuredOutput`、`outputType`、`errorType`、`issues[{path,code}]`。校验失败只保留 Schema 字段路径与错误代码，不保存被拒绝值或普通模型回复；通过 Agent 私有错误响应及后端严格校验，合并保存到步骤 `runtime_metadata.structuredOutputDiagnostic`。未知字段路径遮蔽、条目数及路径长度有限制。

本次复查为原任务第二次 attempt `964cd0fb-f061-4c1c-8362-b8e50325a775`，仅新增一个真实 Supervisor 会话（模型调用账本总计 2 条），没有自动重试。结果再次 `SUPERVISOR_OUTPUT_INVALID`，现已确定诊断为：

```json
{
  "hasStructuredOutput": false,
  "outputType": "undefined",
  "errorType": "missing_structured_output",
  "issues": []
}
```

因此本次不是某个 JSON 字段未通过 Schema，而是 SDK 最终结果没有 `structured_output`。尚不能仅据此确定底层工具可见性或供应商兼容性根因。本次没有选题授权、Research 分派或报告。任务累计保守预占现为 125000 Token／1000000 微元（1 元），供应商实际账单仍未知；不再发起付费调用。

安全诊断单元测试及真实本地 HTTP → 后端持久化的隔离集成测试通过（集成共 6 项）；全工作区类型检查、单元测试、Agent／Backend 构建、变更文件 lint 通过。复查结果保存于忽略目录 `artifacts/verification/research-live-2026-11-10/diagnostic-outcome.json`，任务页面可回查。

## 已实现行为

- 三个原子命令复用已有共享契约：选题＋授权、新 attempt＋新授权、资料提交＋补查授权。202 只表示接受排队。
- 后端冻结选题、授权、计价、Skill 内容哈希和工具配置；Agent 服务接收受限绑定，通过 SDK 原生 `Agent(research)` 分派。私有回调 `POST /internal/v1/research/events` 由服务凭据、租约、generation、父调用、SDK session、分派 ID 和实际子 Agent ID 共同约束。
- `claim` 在同一事务创建 Research 步骤并消费授权；重复回执只有 `execute:false`。澄清保留待用授权；停止、过期或取消拒绝后续写入。不自动再分派、不恢复已消费授权。
- 每轮尝试 B 站、小红书、抖音搜索；只开放文本 WebSearch/WebFetch。当前仓库以及用户本轮明确授权的官网目录可读取；提交一个链接本身不会授予访问权限。历史来源身份保持不变，新授权下重新读取可登记新来源。
- 网页登记按单调 revision 和内容哈希保存。宿主验证正文、来源、工具记录及完整报告后，同事务采用最终登记和不可变版本报告。纠正最多初次加两次，留在同一 SDK 子会话，纠正期间禁止工具。
- 核心缺口进入 `awaiting_materials`；充分证据或排除非关键缺口后进入 `awaiting_content`。等待释放执行租约并暂停活动计时，保留同 attempt。
- 页面支持选题并授权、失败后新 attempt、六章报告、原文依据、用户材料确认、版本回查、零资料补查及本轮官网授权。请求结果未知时保存完整动作并复用同一幂等键；409 保留表单，历史报告不能补查。
- 报告列表、报告全文、提交批次查询均要求团队身份；列表游标绑定任务与 attempt。

## 费用口径及原生工具限制

用户已确认保守计价，版本 `deepseek-flash-20261109-peak-conservative-v1`：输入 2 元／百万 Token、输出 8 元／百万 Token，不扣缓存折扣；WebSearch/WebFetch 每个已准入调用预占并保守计入 0.005 元（包括失败或无结果）。SDK 会话汇总整个子 Agent 树的模型用量，只结算一次模型费用；网页登记不重复记模型用量。所有 attempt 累计同一任务 1 元预算。未知用量保留预占，因此失败可能耗尽可用预算。

SDK 单会话 `maxBudgetUsd=0.10` 独立保存，不换算成人民币；这是 SDK 估算上限，并非供应商账单。配置示例默认 `TASK_RESEARCH_ENABLED=false`，启用时要求显式网页计价及不超过 0.10 美元的 SDK 上限。

计价依据为本轮获授权查阅的 [DeepSeek 价格说明](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)、[搜索说明](https://api-docs.deepseek.com/guides/search/)；会话树计量依据 [SDK 成本跟踪](https://code.claude.com/docs/en/agent-sdk/cost-tracking)。本次没有供应商账单验证。

用户选择 1B：接受 SDK 原生网页工具内部跳转及网络次数无法完整观测。前置 URL 和已返回最终 URL 校验仍生效；独立正文读取器校验每次跳转并只登记范围内正文。不能据此宣称已经阻断 SDK 内部所有中间访问，也不能把 SDK 内部网络次数等同于登记的工具调用数。

## 验证

- 隔离 PostgreSQL、普通运行角色及本地 HTTP，真实后端和 Agent 服务，真实 Supervisor／Research hooks；仅 SDK 流、DNS 与正文读取使用固定样例。7 项通过，包含完整闭环、补查版本、授权重置、澄清、有限纠正、停止与伪造回调、失败重试、最终写入回滚。
- 原三组命令事务 15 项、原 Agent 执行回归 5 项，合计 27 项通过。
- 浏览器 3 项通过：选题授权与刷新后同键确认、报告证据与冲突草稿、旧版限制及新轮清空授权、粘贴资料确认和目录穿越拒绝。使用独立 frontend-only Vite，未启动业务后端。
- 类型检查、191 项单元／组件测试、契约生成检查、全工作区构建和变更文件 lint／格式检查通过。页面截图：`artifacts/research-report-ui.png`。
- 0014 校验和仍为 `c54ed9ff0939e8da6a09533f2d64e13e6dba206ecc27b63ed4762f1d6a98ad63`。未新增本批迁移，0015 仅在临时实例应用。

## 待用户确认后实际启用

依据用户此前约定，业务迁移及真实付费联调须在具体方案完成后确认。本次可供确认的步骤为：

1. 只读核对业务迁移状态，备份业务库，确认仅待应用 `0015_d9_research_commands.sql`；若实际状态不同，先报告差异。不修改或重放 0000–0014。
2. 通过现有 `npm run db:migrate` 应用已评审的 0015；启动时只读检查资料表、registry revision 和授权成对约束，启动不自动迁移。
3. 在实际 `.env` 设置 `TASK_EXECUTOR_MODE=agent`、`TASK_RESEARCH_ENABLED=true`、上述价格版本、输入 2000000／输出 8000000 微元每百万 Token、网页 5000 微元／次、SDK 0.10 美元；核对服务 token、DeepSeek 和 XXAPI 密钥存在但不显示值。保留默认调用及步骤 15 分钟、attempt 活动 20 分钟和任务 1 元限制。
4. 重启本地服务；若有历史排队任务，先列出并隔离，避免启用即意外调度。新建一个验收任务，抓榜后等待人工选择和明确授权，再执行一次真实研究；不自动发起第二轮。官网／文档范围在该次操作前重新列明，当前查阅授权不继承。
5. 核对真实 SDK/DeepSeek 的原生分派和报告格式兼容性、持久化与费用记录。无论成功或失败都报告真实结果；不自动重试、不发布。若失败保留现场和已用预算，修复后另行确认下一次付费联调。

离线测试不能代替以上供应商兼容性和真实费用验收。
