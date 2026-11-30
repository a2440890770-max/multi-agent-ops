# Multi-Agent Ops

2026-11-13：已接入[本机发布浏览器会话](docs/architecture/publisher-browser.md#后端与页面接入)：管理设置中可打开/关闭专用窗口、查询状态及检查账号。管理员登记账号，运营可操作既有会话；仅检查登录状态，不提取或比较实际账号 ID；缺少可靠页面证据时保持待确认。接口权限、动作幂等、审计及页面已接通，真实抖音账号页面适配仍待用户提供账号后联调，图片上传和自动提交尚未实现。

2026-11-13：新增[本机 Playwright 调用基础](docs/architecture/publisher-browser.md)：`npm run publisher:browser -- open` 打开专用抖音浏览器窗口，`npm run publisher:verify` 使用临时资料目录和本地页面验证浏览器调用及存储持久化。支持生命周期管理、目录互斥和信号关闭；账号核验、业务页面入口和自动发布仍待接入。

2026-11-13：已取消任务及 Agent 会话的累计 Token 和花费硬限制，保留用量与费用记录。旧预算数值不再阻止执行或重新授权；调用次数、超时、轮数和输出长度配置仍生效。

内部团队的多 Agent 智能运营项目。当前第一阶段目标为 GitHub 热榜项目解读：系统获取并展示热榜，用户选定一个后，由 Research 搜索资料、读取文本或通过指定 Skill 解析视频并分析项目，再由 Content 生成抖音图文策划；人工制图并上传系统，批准后确认预览、单独点击发布，由浏览器自动化完成发布。浏览器方案不可行时再评估 API，讲解视频制作后续扩展。需求见 [PRD V1.1](docs/product/PRD-V1.1.md)。现有部分源码和页面仍采用旧微博场景，尚未完成新业务迁移。

本仓库使用 **npm workspaces**，由根目录 `package.json` 统一管理 `frontend/`、`backend/`、`agent/`、`shared/`；依赖版本锁定在 `package-lock.json`。

2026-11-09：新增[后端 → 独立 Agent 服务 → Supervisor 执行链路](docs/architecture/agent-service.md)，支持持久化热榜、真实澄清、答复后重新判断和等待选题；后端负责租约与记账，Agent 服务运行 SDK。使用 `TASK_EXECUTOR_MODE=agent` 并配置服务凭据及版本化计价后启用；默认模拟模式保持不变。Research 业务执行留待下一阶段。

D9 已增加独立的 [fetch_video 工具与 SDK 注册接入口](docs/architecture/fetch-video.md)：通过已授权的 `sourceId` 下载 B 站/小红书视频，最高 720p，不限制视频时长或大小，总超时默认 10 分钟；成功文件暂不自动删除。Research、视频 Skill、数据库及页面的业务接入仍待完成，普通启动不会读取 Chrome 或下载视频。

已增加 [extract_audio 工具与 SDK 注册接入口](docs/architecture/extract-audio.md)：通过 `videoAssetId` 提取整段默认音轨，输出 16 kHz 单声道 PCM16 WAV；检查时间定位、完整解码与当前授权，并发请求等待复用。

已增加 [transcribe_audio 工具与 SDK 注册接入口](docs/architecture/transcribe-audio.md)：通过 `audioAssetId` 和可选语言，整段调用本机 whisper.cpp，返回原语言分段文字、音频/原视频时间定位和质量警告。

已增加 [extract_frames 工具与 SDK 注册接入口](docs/architecture/extract-frames.md)：默认均匀请求 12 帧，支持指定数量或时间点；每次默认上限 30 帧，输出 PNG，长边最高 1920 且不放大。保留实际帧时间、去重对应关系及部分失败项。四个媒体工具可共用 `research_media`；完整 Research、视频 Skill 与图片读取/视觉分析能力仍待接入。

已增加 [Research 受限搜索/读取与来源登记](docs/architecture/research-web.md)：通过原生 SDK hooks 限制项目及站点范围，默认每轮 12 次搜索、10 次读取，每次 60 秒；失败后由 Agent 决定是否再次调用。独立读取正文并保存材料版本、哈希和来源链，SDK 处理结果仅作线索。通过 `webTools` 显式接入，数据库执行器、页面及 Skill 加载仍待完成。

当前交付包括 **D1 工程骨架、接口契约与页面设计，以及 D2 技术验证入口**：保留可导航的 React 页面、53 个接口契约与共享类型；整合模型结构化输出、只读搜索及内嵌 Mem0 存储检索的独立验证命令。D3 已补充服务端 Session 登录、当前身份及退出接口，并接通前端登录、刷新恢复身份和退出；业务接口已统一校验会话、当前角色以及写入 Origin/CSRF。D4 已实现[任务创建与详情闭环](docs/infra/tasks.md)：前端真实提交、幂等重试、创建后跳转详情及刷新/重新打开恢复数据库状态，支持同团队成员查看和未绑定账号，创建不自动执行。任务列表已接通数据库、同团队历史、状态筛选、搜索和游标分页；其他业务页面仍为预览；已接通模拟执行的启动、停止、重试、步骤和尝试历史；澄清答复和同尝试继续执行也已接通。Supervisor 的独立服务接线见上文；成员管理、完整 Research、业务记忆治理及真实发布仍未完成。Agent 健康接口按本进程服务凭据和模型配置报告执行能力。

D9 第一批已补齐[后台执行权、租约与中断识别](docs/acceptance/background-execution-ownership.md)：随后端启动、默认单并发（可配置）、数据库互斥领取、独立心跳、迟到结果隔离；中断生成标失败供人工重试，可能已发送的发布保留待核实。升级前需停止旧版执行器并应用新增迁移。

D9 第二批已补齐[三层超时、有限技术重试与任务预算](docs/acceptance/execution-limits.md)：mock 调用默认 120 秒、步骤 5 分钟、每次执行累计 20 分钟；任务资源预算跨人工重试保留，调用前预占、已知用量结算、未知用量不清零。真实 Supervisor 使用独立服务文档所述的 15/15/20 分钟参数及无自动重试策略。

D9 第三批补齐[详情展示与完整场景验收](docs/acceptance/execution-display-scenarios.md)：现有详情页展示排队、耗时、预算超限、人工处理原因及失败/尝试历史，保留两种取消操作；补充排队、研究、生成取消矩阵及桌面/手机验收，不增加参数页面或完整用量面板。

接口和页面交付见 [D1 设计索引](docs/design/README.md)。登录后访问 `/tasks/new` 创建真实任务，成功跳转 `/tasks/:taskId`；`/tasks` 为真实任务列表，演示详情单独位于 `/previews/tasks/:taskId`。访问 `/api/v1/openapi.json` 读取契约；业务路由先校验会话与角色（未登录 `401`、越权 `403`），写入还校验 Origin/CSRF。认证、创建任务、列表、详情、模拟执行/历史、人工编辑审核批准、基础配置、目标账号登记、人工发布入口核对、人工交接记录、结果回填、人工核实及同版本重新交接接口已实现，其余业务处理返回 `501 NOT_IMPLEMENTED`，预览页面明确标注示例数据。`/` 保留真实连接检测。

D6 本批新增[目标账号登记与人工发布核对入口](docs/acceptance/account-registration-entry.md)：管理员登记真实微博账号和独立人工操作资格，批准后可在任务详情核对目标账号与文案。打开确认面板仅作只读核对；点击“确认创建交接并冻结文案”后保存账号、批准版本、原文与操作人的冻结快照，状态为待人工发布，锁定改稿和相关账号配置。冻结后可一键复制原文并按人工发布指引操作，复制失败可选中全文手动复制。系统不代发微博；操作人可回填实际账号、正文与单条链接并人工核实，一致则记为已发布，有差异或不确定则锁定待核实，明确未发布且原交接已停止则结束交接并解锁；原批准等资格仍有效时可先确认原因，再同版本重新交接，复用操作编号并保留每次发送历史。首次登记或变更真实账号会失效相关旧批准，须重新审核批准。

D7 已补充[发布防重与模拟验收](docs/acceptance/publication-deduplication.md)：复用稳定操作编号，增加数据库发送占用和同操作未决发送唯一约束，模拟验证跨连接 10 次并发仅调用一次适配器、超时与进程退出后待核实不重发。模拟能力仅供自动化测试注入，不开放页面或 HTTP 入口，不代表微博官方发布已接通。另已实现[发送前校验与任务终止](docs/acceptance/publication-preflight-termination.md)：校验版本、批准及取消状态；确认未取得发送占用时，校验失败保存未发送原因并解锁；真实详情页可填写原因并终止任务，记录终止人/时间、失效批准和停止当前模拟执行。

最终七项技术基线见[技术选型](docs/architecture/stack-decisions.md)：Session / ops_session / 8 小时、DeepSeek + Claude Agent SDK、WebSearch/WebFetch、Drizzle + pg + SQL 迁移、进程内 Mem0 OSS、OpenAI 1536 维嵌入、同实例独立记忆库。业务 Memory Manager 已实现写入与状态治理、同步恢复及[受控检索私有调用链](docs/acceptance/d12-memory-query-2026-11-11.md)；Content/Review 已接入按需经验查询与当前任务上下文，见[运行链离线验收](docs/acceptance/content-review-execution-2026-11-12.md)。

Content 已提供[独立模块及五个写作 Skill 的按需加载](docs/architecture/content-skills.md)：包含 Prompt、SDK 定义、受控 Skill/参考读取、可选已确认经验查询、策划包校验及只修改审核问题的结果接收工厂。已接入 Content/Review 共用的 douyin-policy 平台规范；Supervisor 原生分派、后端结果提交、逐版审核、最多三次阻断修订及前端展示已接线并通过离线验收；本机业务库已应用 0025 迁移（26 项已应用、0 项待应用），首次真实整链试跑在 Supervisor SDK 阶段失败，Content/Review 尚未触达，见[真实试跑记录](docs/acceptance/content-review-live-2026-11-12.md)。

D3 已补充业务表结构与初始 SQL 迁移，支持空库初始化、已有同构表核对接管和增量升级。使用步骤见[数据库迁移说明](backend/drizzle/README.md)；首个成员使用[管理员初始化脚本](docs/infra/admin-bootstrap.md)，认证接口配置及限制见[Session 认证说明](docs/infra/auth.md)。

D2 尚未全部完成；Langfuse 按项目安排延后至主要业务流程完成后接入，微博能力仍待核查。当前技术验证记录及边界见 [D2 状态记录](docs/architecture/d2-status.md)。原始整合记录见 [2026-10-27 整合记录](docs/architecture/local-integration-2026-10-27.md)，本次选型修订见 [2026-10-28 统一记录](docs/architecture/selection-alignment-2026-10-28.md)。

## 环境前提

- Git、Node.js **24.14.0**（可用 `nvm install && nvm use`）。
- npm **11.9.0**（团队基准版本）；先用 `npm --version` 检查。需要调整时运行 `npm install -g npm@11.9.0`。不需要安装其他包管理器。
- 已安装并启动 Docker Engine + Compose v2。macOS/Windows 可使用 [Docker Desktop](https://www.docker.com/products/docker-desktop/)。
- 本地端口 5173、3001、3002、5432 可用。GitHub 私有仓库还需本机具有仓库读取权限。

## 克隆后，三步启动

先克隆并进入仓库：

```sh
git clone https://github.com/a2440890770-max/multi-agent-ops.git
cd multi-agent-ops
```

1. 安装依赖：

   ```sh
   npm install
   ```

2. 生成本地配置并启动 PostgreSQL：

   ```sh
   npm run env:setup
   npm run db:migrate
   ```

   `env:setup` 自动创建 `.env`、随机本地数据库密码和认证密钥 `AUTH_SECRET`，启动数据库并等待健康检查；重复执行保留已有配置和密钥，仅补齐缺失或空的本地认证密钥。`db:migrate` 创建所需业务表，不插入账号或示例数据，不调用真实模型。若数据库已手动建表，先按[迁移说明](backend/drizzle/README.md)备份并执行 `db:baseline`。

3. 启动三部分：

   ```sh
   npm run dev
   ```

打开 **http://127.0.0.1:5173**。页面应显示后端、Agent 空壳、数据库均“已连接”。在终端按 Ctrl+C 停止开发服务；数据库独立运行，可用 `npm run db:down` 停止，持久卷保留。

**只看空壳：** `npm install && npm run dev` 可以不经 setup 启动界面与两个服务入口；数据库会如实显示“待配置”或“未连接”。这不等于数据库环境验收通过。

## 目录与职责

Research 和 Content 均以 `agent.md`、`prompt.ts`、`workflow.ts` 作为角色说明、提示词加载和执行入口；共享 SDK 引擎与后端事务的边界见 [Agent 执行入口](docs/architecture/agent-workflows.md)。

```text
frontend/       React + Vite；业务页面预览与服务状态展示
backend/        Fastify；OpenAPI 契约、业务占位与数据库就绪检查
agent/          Agent 健康检查、模型/搜索验证和内嵌 Mem0 组件
shared/         三部分共享的接口契约
infra/          实际 Docker Compose 配置
docs/           需求、工程说明与协作记录
docs/infra/     环境与故障排查说明
scripts/        初始化、数据库管理与读写检查
tests/e2e/      真实前后端联调的浏览器冒烟测试
.github/        CI、Issue 模板和 PR 模板
```

共享包先构建再启动；`npm run dev` 自动处理，并通过 concurrently 同时启动各部分，一个进程退出时会结束其余进程。Mem0 在 Agent 内按需初始化，普通服务启动不会访问记忆模型或数据库；Temporal 和真实发布服务尚未接入。Langfuse 使用官方 Cloud，后续加入接入代码。

## 常用命令

| 命令                                      | 用途                                                     |
| ----------------------------------------- | -------------------------------------------------------- |
| `npm run dev`                             | 启动共享契约监听、前端、后端和 Agent 空壳                |
| `npm run check`                           | 契约漂移、格式、Lint、类型、后端/Agent 测试和所有包构建  |
| `npm run contract:generate`               | 从共享定义生成请求/响应类型及逐项接口参考                |
| `npm run format`                          | 统一格式                                                 |
| `npm run env:setup`                       | 首次生成本地环境并启动数据库                             |
| `npm run db:up` / `npm run db:down`       | 启停数据库，不删除持久卷                                 |
| `npm run db:check`                        | 检查数据库连接和临时表读写                               |
| `npm run db:generate -- --name=变更名`    | 从表定义生成待评审的 SQL 迁移与快照                      |
| `npm run db:migrate`                      | 将尚未应用的 SQL 迁移执行到业务库                        |
| `npm run db:baseline`                     | 核对手动建好的表并登记初始版本，保留已有数据             |
| `npm run db:adopt`                        | 核对已手动执行的 D4 字段变更并登记增量迁移               |
| `npm run tasks:test`                      | 使用显式配置的独立临时库验证创建任务接口                 |
| `npm run db:status`                       | 查看已应用及待应用迁移数量                               |
| `npm run db:test`                         | 在独立临时数据库中验证迁移、接管、约束和数据保留         |
| `npm exec -- playwright install chromium` | 安装本机浏览器测试依赖                                   |
| `npm run test:e2e`                        | 启动并验证真实前后端及 Agent 空壳；CI 额外要求数据库就绪 |

后端入口：`GET /api/health`（存活）、`GET /api/ready`（数据库就绪，失败为 503）、`GET /api/agent-health`（Agent 探测）。Agent 入口：`GET /health`。开发服务默认仅监听本机，不是生产部署方案。

## OpenCode Go 模型接入与验证

项目统一使用 **Claude Agent SDK（TypeScript）→ OpenCode Go Anthropic 兼容接口**，固定地址为 `https://opencode.ai/inference/go/anthropic`。主模型默认 `deepseek-v4.1-flash`，可用 `OPENCODE_GO_MODEL` 选择 `deepseek-v4.1-flash` 或 `deepseek-v4-pro`；审核模型通过 `OPENCODE_GO_REVIEW_MODEL` 单独指定。只读取 `OPENCODE_API_KEY`，不读取或回退到 DeepSeek 官方 Key、中转站、OpenAI 或 Anthropic 账号凭证。

在进程环境或根目录的本地 `.env` 中配置 `.env.example` 所列的 `OPENCODE_*` 变量后，运行：

```sh
npm run model:verify
```

该命令会真实调用模型并计费，通过 SDK `outputFormat` 请求结构化结果，检查 SDK 终态和 `structured_output`，再执行 Zod 类型及随机值校验。失败返回非零退出码，不用普通 JSON 文本代替成功。默认在被 Git 忽略的 `artifacts/model/` 中保存脱敏报告。

`npm run dev`、`npm run check` 和 CI 不会自动调用模型，未配置密钥时仍可启动。详细配置、版本和兼容限制见 [模型接入记录](docs/architecture/model-access.md)。

## D2 内嵌 Mem0 验证

采用 `mem0ai/oss` TypeScript SDK，直接在 Agent 进程运行。PostgreSQL + pgvector 保存记忆正文、向量与元数据；SDK SQLite 保存记忆变更历史。这里没有单独的 Mem0 HTTP 服务或 Mem0 Cloud 账号。

先运行 `npm run env:setup` 启动共享 PostgreSQL，再执行：

```sh
npm run memory:setup
npm run memory:check
# 在 .env 或进程环境配置 OPENAI_API_KEY、OPENCODE_API_KEY 后：
npm run memory:verify
```

`memory:setup` 生成私有 `.env.memory`，在业务 PostgreSQL 同实例中创建独立记忆数据库和非超级用户角色，启用 pgvector；不创建第二个 PostgreSQL 容器。业务、记忆运行身份互相无连接权限，不使用管理身份。默认共用 `multi-agent-ops-dev_postgres_data` 持久卷，SQLite 历史另行持久化备份。

嵌入固定为 OpenAI 官方 `text-embedding-3-small` / 1536 维；`infer:false` 跳过 Mem0 自动提取，但仍会调用 OpenAI 并计费。旧 Ollama 768 维、独立实例的验证记录仅是历史证据，新方案的真实账号、中文检索和备份恢复需重新验证。

旧环境切换前备份并阅读[迁移说明](docs/architecture/memory.md)，不要删除原卷或覆盖私有配置。重建共享容器会影响业务库，只有明确确认维护窗口时才运行 `CONFIRM_SHARED_DB_RECREATE=1 npm run memory:verify -- --recreate-db`。普通检查与 CI 不调用外部 API。

业务 ORM 入口为 Drizzle + pg，使用 `npm run db:generate` 生成 SQL 并评审，再用 `npm run db:migrate` 应用；当前没有业务表，Mem0 私有表不由 Drizzle 管理。

## 已有本地目录切换方式

首次切换到本版本时，在更新代码并停止旧开发进程后运行 `npm ci`，再运行 `npm run dev`。如果本地子目录遗留旧安装生成的 `node_modules`，先移走这些依赖目录，再重新 `npm ci`；保留 `.env` 和数据库卷，不删除业务数据。

日常添加依赖后提交根目录 `package-lock.json`。全新克隆可使用 `npm install`，复现锁定环境及 CI 使用 `npm ci`。例如，只向前端添加依赖时使用 `npm install 包名 --workspace=frontend`，单独构建共享包使用 `npm run build --workspace=shared`。

## 两人协作与 CI

每个 Issue 写明需求编号、阶段、完成条件和依赖。使用分支提交 PR，由另一位成员检查后合并；不要提交 `.env`、真实密钥、账号令牌和敏感任务原文。

CI 的两个必需检查名为 **`checks`** 和 **`smoke`**：前者完成格式、Lint、类型、测试与构建；后者按三步流程启动真实 PostgreSQL，验证容器重建后的持久卷、运行浏览器联调测试。详情见 [分支保护说明](docs/github-collaboration.md)。

当前需求基线见 [PRD V1.1](docs/product/PRD-V1.1.md)，原 [PRD V1.0](docs/product/PRD-V1.0.md) 保留为历史；环境说明见 [开发环境](docs/infra/README.md)。
