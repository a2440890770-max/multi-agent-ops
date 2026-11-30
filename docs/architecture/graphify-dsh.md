# DSH 的 Graphify 源码导航

2026-11-18。DSH 保留自主取证和既有报告校验，宿主增加 Graphify 代码索引与显式加载的 `graphify-repository` skill。

## 运行方式

宿主扫描仓库、固定 commit 并初始化预算后，从同一次扫描的 `file_index` 中选择代码和必要的静态依赖配置。沿用现有路径校验，拒绝敏感文件、符号链接、越界路径及大于 512 KiB 的文件，再复制到隔离目录。Graphify 只能读取该副本，不读取目标的 `.graphifyrc`、指令文件或插件。

通过固定 Python bridge 调用 Graphify 0.9.105 的 AST `extract`，不调用语义模型、聚类、网页或目标代码。适配器最多收集 20,000 个文件、64 MiB 内容；扫描及提取遗漏计数写入诊断，不能把图中没有某关系解释为源码没有该关系。提取失败时回退原有工具，并在诊断与任务提示中明确记录 `GRAPHIFY_INDEX_UNAVAILABLE`。

索引可用后，宿主把 `agent/skills/graphify-repository/SKILL.md` 及其 SHA-256 显式加载进 DSH 的 system prompt。插件仅在该会话注册 `repository_graph`，原有七个工具继续可用。查询走 Graphify 的图检索与遍历实现，参数限制为 query ≤150 字符、depth 1–2、budget 250–2000。宿主额外限制返回字节数。

每次图查询由 `source-access.mjs graph` 检查同一读取预算，按返回 UTF-8 字节数 / 4 估算扣减 token；不计源码文件数、行数，也不登记可引用证据。报告仍只能引用本次 `repository_read` 返回的 commit、文件和行范围。实际模型累计输入输出由 DSH 会话单独上报，两种 token 指标不可混用。

缓存键包含适配器版本、Graphify 版本、文件路径、实际文件内容与扫描覆盖信息。同一 commit 的脏工作树变化也会失效。缓存位于 `RESEARCH_WEB_ROOT/graphify-cache`，报告诊断记录缓存命中、构建耗时、节点/边数、遗漏计数、skill 指纹及查询次数。

适配器统一解析临时目录的真实路径，避免 macOS `/var` 与 `/private/var` 差异使 Graphify 把完整路径降为文件名。同名符号可用工具返回的完整节点 ID 或实际 `path::symbol` 精确查询；不存在的限定路径直接返回未命中，不退化为路径词汇的宽泛检索。

## 配置

为专用 Python 环境安装锁定依赖：

```sh
uv venv /absolute/path/graphify-env
uv pip install --python /absolute/path/graphify-env/bin/python -r agent/repository/graphify-requirements.txt
```

设置 `REPOSITORY_GRAPHIFY_PYTHON=/absolute/path/graphify-env/bin/python`。`REPOSITORY_GRAPHIFY_ENABLED` 默认启用；设为 `0` 时不建索引、不加载 skill、不暴露图工具，可用于基线对照。本机已配置用户提供的 Graphify 虚拟环境；新环境需显式安装上述依赖，服务运行期间不自动安装。

## A/B 复现

在项目根目录执行（会调用真实模型并产生费用）：

```sh
node --import tsx agent/scripts/graphify-ab.ts artifacts/diagnostics/graphify-ab-YYYY-MM-DD
```

脚本读取本地 `.env`，检查依赖和模型配置，在业务数据库之外创建隔离的 Research registry。固定 ag-ui 的历史 commit、三个问题、模型、high 思考、32 次模型请求、3 次报告尝试及读取上限。A 关闭 Graphify，B 同时开启索引和 skill；每轮串行执行。`GRAPHIFY_AB_REPEATS=2` 可运行 A/B、B/A 两轮，减少顺序影响。

产物包括 `protocol.json`、逐次 `accepted.json`、仓库诊断、报告与汇总 `results.json`。B 必须检查 `graphify.status=loaded` 与实际图查询次数，不能把回退旧工具的运行算成成功接入。首轮构建时间包含在 B 的总耗时中，缓存命中另记。工具返回估算 token、实际 API 用量、报告接受与语义完整性分别评估；少量样本仅能说明本次任务结果。

`node agent/scripts/graphify-ab-summary.mjs <输出目录>` 从宿主诊断和已校验报告生成 `audited-results.json`。报告接受与对照脚本的后处理异常分开记录。`GRAPHIFY_AB_VARIANTS=B` 可仅复测 B；`GRAPHIFY_AB_CHECKOUT=/absolute/path` 可复用专门的对照检出目录，脚本会将它切换到协议指定的 commit，不能指向有未提交工作的日常工作树。
