# Research GitHub README 读取规则

2026-11-13（Asia/Shanghai），按用户要求将 GitHub 获取范围限制为当前仓库根目录 README（含常见语言版本）。

- Prompt、Supervisor 分派要求和项目 Skill 2.1.0 同步规则；Research Prompt 为 `research-readme-v4`，网页策略为 `research-web-readme-v2`。
- 工具只允许当前仓库首页、根 README 及语言版本的 blob/raw URL。docs、CLI、配置、SDK 子目录 README、实现源码、其他仓库等路径返回 `GITHUB_README_ONLY`。宽泛官网授权也不能放开这些路径，跳转和最终 URL 同样检查。
- GitHub HTML 只提取渲染的 markdown-body，不将导航、文件列表、统计和文件元信息当作正文。找不到 README 明确失败，不降级到整页抓取。README 中命令、配置和代码示例仍保留。
- GitHub 的原生 WebFetch 提示由宿主约束为只返回 README，不允许模型改成遍历其他文件。其他获准站点读取规则没有变化。
- 历史材料和版本不修改；新规则约束后续获取，不自动重跑任务。无数据库结构变更，无须新增迁移。

## 验证

`npm test` 290 项通过；25 项隔离数据库 Research 执行/授权测试通过。新增覆盖根 README、语言版本、raw 形式、源码和子目录拒绝、宽授权不能绕过、跳转不能绕过、正文去噪及 README 缺失。类型检查、构建、契约一致性、改动文件 ESLint/Prettier、Skill quick_validate 和 diff 空白检查通过。

用独立 HTTP 读取 `openai/codex-security` 的 GitHub 首页实测：取得 8,122 字符 README 正文、无截断，不包含 Navigation Menu 或 File metadata and controls。没有调用真实模型或修改业务数据。后端和 Agent 健康检查返回 200。

## 该轮搜索后没有读取第三方内容的原因

对执行 `2b8bd11a-f6d3-4c50-961e-b64ecd4a1e2c` 的只读核对显示：三个平台各登记 10 个搜索命中，但没有对命中页面发起后续 WebFetch，也没有媒体调用。该轮 Supervisor 的 exclusions 包含“第三方测评、用户评论与社区讨论”。此外，当前 completed 获取条件只校验已有正文、无截断/失败和三平台搜索尝试，不要求命中后继续读取相关正文。

生产 Research 目前仅装配 WebSearch、WebFetch，没有装配 video-content-extraction Skill 或受控媒体工具，因此不能解析视频。10 条命中表示返回的链接线索，不表示取得 10 份相关正文。本次新增 README 规则，不增加“命中后必读”流程或视频能力。
