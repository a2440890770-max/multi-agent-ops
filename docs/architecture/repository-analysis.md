# 仓库源码分析

2026-11-17 起，仓库分析由 DeepSeek Harness（DSH）在一次会话内自主完成。Research 不再加载或选择 `github-repository-analyzer`，该 Skill 仅保留用于读取历史报告；新授权默认采用 standard 深度，并冻结 `sourcePlan.repositoryAnalysis`。

## 输入与授权

`sourcePlan.repositoryAnalysis` 包含 `depth: quick | standard | deep` 和可选 `readingLimits`（文件数、返回行数、估算输出 token、分钟数）。它独立于 `initial / supplement` 研究轮次，以及历史命名的 `readme_only / provided` 补充资料选择。

授权工具为 `RepositoryScan`、`RepositoryRead`、`RepositorySearch`，provided 模式另有受控媒体工具。只允许当前所选 GitHub 仓库。模型不能指定任意仓库、本地目录、脚本、Shell 命令或凭据。本地 checkout 参数仅供宿主管理的工作区和隔离测试注入，不在公共请求契约中。

## 执行

宿主运行 `repo-scan.mjs` 固定 commit，然后为源码工具设置读取上限。standard 模式上限为 32,000 估算输出 token、24 个文件、4,000 行和 30 分钟。源码输出估算、模型实际 token、工具次数和任务时限独立记账。达到模型轮次和时间的收尾阈值后，宿主引导模型提交或修复部分报告。配置了累计模型 token 上限时，每次请求前根据上下文估算可分配的输出量，调用后按提供方上报的用量更新账本。

一次分析只启动一个 DSH 会话。插件只注册七个宿主工具：

| 工具                | 作用                                            |
| ------------------- | ----------------------------------------------- |
| `repository_tree`   | 列出仓库目录，支持分页 cursor                   |
| `repository_search` | 搜索文件与文本，支持目录和 cursor；结果只作定位 |
| `repository_read`   | 按行或符号读取片段，登记证据并返回证据 ID       |
| `repository_expand` | 针对未解问题申请更多阅读额度，可被拒绝          |
| `repository_status` | 查看剩余预算、字段覆盖和后续取证候选            |
| `repository_report` | 提交完整报告；宿主在返回前校验                  |
| `repository_repair` | 按校验问题提交局部补丁                          |

宿主在快照完成后、模型首次读取前，按实际 Report Schema 和研究问题生成字段取证计划：必填性与约束从 Schema 提取，核心问题排在前面，候选文件从安全索引和 manifest 中筛选。DSH 按计划自主选择目录、搜索词、读取窗口和报告时机。候选路径、搜索结果和图只用于导航，不能当作原文证据。DSH 没有文件系统、Shell、终端或代码执行工具，仓库检出目录归宿主。

仓库下载采用 Git 浅克隆，不初始化子模块，不执行目标代码、安装依赖或运行目标测试。完整 README 不再是继续条件。仓库脚本和模型调用共用出口环境处理；配置 `AGENT_EGRESS_PROXY` 时覆盖子进程代理并保留本机回调直连。

2026-11-17 起，仓库导航区分有界元数据索引与展示样本：元数据最多 50,000 文件 / 10,000 目录并报告深度、不可读及截断原因；展示样本按原深度限制并在顶层分支间均衡抽样，manifest 独立选取。

search 可指定仓库内 path（目录或文件）及宿主签发的 cursor；每页至多扫描 1,000 个索引文件，输出明确 coverage 和下一页。分页能继续同一文件剩余匹配，不把部分范围的零命中解释为全仓不存在。read_progress 合并实际已读行，部分读取文件保留为候选并给出 nextUnread。源码范围、符号链接、敏感文件和依赖目录的保护继续生效。

每次扫描、读取、搜索都进入真实宿主 registry 和回调。`repository_file` 材料保存原始源码窗口、内容哈希和 `repositoryLocation`（仓库 URL、commit、相对路径、包含首尾的行号）。search 输出用于定位。目录搜索跳过超过 512 KiB 的文件后，可以限定到该文件重查。单文件搜索和读取的本地扫描上限为 16 MiB，读取只返回实际存在的指定行。给定文件和符号时可以直接读取符号附近的窗口，同名匹配会返回候选行。报告可以引用工具返回的证据 ID，并在已登记窗口内缩小行范围。

读取拒绝使用结构化错误，区分当前分段额度、硬上限、时间限制、文件不存在、无效行号及不可读取路径。预算错误包含维度、已用量、本次消耗、限额和剩余额度，能读取部分内容时提供保守的 `suggestedEnd`。失败会作为工具反馈返回 DSH，允许其缩小窗口或改用其他证据。

### 报告验收

DSH 通过 `repository_report` 提交 `{report, answers, stopReason}`。**仓库报告只做 Schema 验收**：引用可省略；不核验报告引用的来源或自由文本的语义。仓库身份字段由宿主快照填写。缺键或字段格式错误可走结构修复；来源无法核对不触发回退或报告重试。

宿主按实际研究问题整理内部 `complete` / `partial` 交付契约：未回答的问题或模型声明的缺口生成 `unresolved`，缺少引用本身不是部分报告的理由。内部报告随研究结果存入 PostgreSQL 的步骤元数据，原有结果 API 和提取模型不变。

内容交接单独投影：沿用已登记原文与来源校验，只保留符合现有规则、可交接的结论，不把未确认的报告内容交给 Content。覆盖跟踪和预算继续用于指导读取；已登记窗口、commit、行号和 SHA-256 用于诊断和恢复，不作为报告验收要求。

总模型请求数由 `maxTurns` 限制，工具调用次数由会话单独限制；达到上限时停止取证。无法收到最后一份报告时，宿主保存已经通过校验的报告进度或可以独立校验的结论，并把未解决的问题记录为缺口。取消、超时或任务失去执行权时，宿主停止接受工具调用、关闭 DSH 进程并清理临时目录。所有模型调用统一开启思考，强度 high；DSH 进程内仍会有多次模型请求，用量按会话事件去重汇总。

## 输出与交接

应用保留原来的 Research 结果外壳和 claims/evidence ID，新增 `extraction.repositoryAnalysis`。其中包括快照、摘要、技术栈、架构、结论引用、优势、风险、未知、限制、Content 交接及实测阅读预算。`evidence.locator.kind=repository` 保存 commit、路径和行范围；引文必须与登记原文逐行一致。

同一仓库 URL、commit、文件的相邻或重叠已读窗口可以共同覆盖一条报告引用；宿主将其拆成各自绑定原始 material 的 evidence，引用标识由材料和实际行范围确定。存在缺行、跨 commit 或跨仓库时仍拒绝。

claim 的 `verificationStatus` 与现有 `kind` 分开：verified 为对应 commit 的静态实现证据，claimed 为文档声明，inferred 需要解释，unknown 不生成正向事实。额度耗尽且仍有核心缺口时，保留部分结果与 `research_paused / RESEARCH_BUDGET_EXHAUSTED`，等待重新授权，不自动发起研究或交接 Content。非核心缺口随内容交接保留。

### 持久化恢复

取证过程中，持有当前授权和租约的 Agent 将窗口范围、SHA-256、待补区间、使用量及已有报告进度写入 PostgreSQL 步骤元数据；回调只接收该授权已登记的窗口。恢复使用新的显式授权，绑定同任务历史尝试，重新核对研究范围、深度、仓库 commit 和每个窗口的哈希，再在新授权下登记可复用的片段。无法核对的窗口不复用，历史用量不重置，已有合规窗口不会重复计入读取额度。

配置 `RESEARCH_TEMPORAL_ADDRESS` 后，符合条件的恢复尝试先在 PostgreSQL 等待调度；Temporal 用当前尝试 ID 编排并释放执行权，现有租约执行器继续负责实际研究。Temporal 历史不携带报告、源码或服务凭据。未配置 Temporal 时，有新授权的恢复仍可由现有执行器使用数据库断点。开发可用 [Temporal CLI](https://docs.temporal.io/cli) 运行 `temporal server start-dev`，并设置 `RESEARCH_TEMPORAL_ADDRESS=127.0.0.1:7233`；生产连接用命名空间、TLS 和可选 API Key 配置。

Content 仅使用 `contentHandoff` 关联的实际 claim 和 contentBrief 允许的引用，保留验证状态、限制和禁止宣称内容。未关联的报告叙述不能自动变成可创作事实。

报告 JSON 和 Markdown 保存在配置的 Research 根目录下 `repository-reports/<task-attempt-authorization-hash>/`；临时 checkout 随执行结束清理。同一目录的 `diagnostics.json` 原子保存阶段结果、模型轮数、工具次数、报告验证次数、读取失败、候选报告及每次字段级校验问题。

扫描失败使用 `REPOSITORY_SCAN_FAILED` 和 `repository_scan` 阶段，仓库诊断 reason 为 `scan_failed`，附带安全分类（代理连接、网络、克隆、超时或扫描脚本失败）、退出码、进程错误码和终止信号。原始 stderr、代理凭据与环境变量不落盘。

## 验证

隔离 Git 仓库覆盖跨文件证据、无 README、未读引用拒绝、硬预算、固定脚本执行，以及源码位置篡改。真实 HTTP / PostgreSQL 用例覆盖授权、registry 回调、结果存储、API 读取和 Content → Review 交接；模型和目标仓库使用离线注入，不对外发布内容。DSH 会话测试覆盖真实子进程、单次运行、多工具往返、用量汇总、模型/工具上限和中止清理。
