# Research Skill 加载与视频工具接线

> 历史验收记录（2026-11-13）。2026-11-16 起，`research-summarizer` 与 `github-project-research` 退役；README-only 分析改由 `github-repository-analyzer` 1.1.0 承担，视频 Skill 继续活动。当前授权与分析边界见[Research Agent 架构](../architecture/research-agent.md)。下文只记录当时实现和验收结果。

用户本次要求加载两个已提供的 Skill，并接通视频工具；本次不启用总结结果保存或 Content 自动交接。

## 已实现

- 生产 Research 预加载 research-summarizer 1.0.0、video-content-extraction 1.0.0，保持文件原名与内容。正文总结参考文件一并预加载，整个固定包（含 Python 脚本）参与冻结指纹。三份 Skill 元数据与新授权快照逐项核对；不开放 Read/Bash 或运行安装命令。
- 在同一个 SDK 原生 Research 子会话注册 fetch_video、extract_audio、transcribe_audio。三个服务绑定同一任务、尝试、步骤、输入快照和授权，每次调用/复用/结果采用检查实时执行权和资产完整性。
- Pre hook 保存媒体调用，Post hook 对比实际服务捕获结果及 getAsset 校验结果，只有真实结果可登记 transcript。SDK 的 isError/失败 hook 保留实际服务错误码；失败不自动重试，不运行依赖失败的后续步骤。
- registry 保存完整原语言转写、分段原视频时间、资源链、引擎/模型信息和全部 ASR 警告。负偏移不归零；空结果不补造。模型最终只返回宿主 materialId 清单，不把资产 ID 当材料 ID，不恢复 report。
- 后端核对视频→音频→转写资产链与正文/时间映射，拒绝修改、缺链和丢失质量警告；补充获取保留已有转写的 ASR 警告。
- 跟进队列识别 URL、最终 URL、HTML 视频元数据及真实媒体调用。视频有可执行步骤时阻止提前结束，失败、未开放平台和耗尽额度有明确状态。
- RESEARCH_MAX_VIDEO_CALLS 默认 10，分别约束每轮每个媒体工具；0 关闭生产媒体注册。网页额度独立，本地媒体调用不计入网页请求费。没有新增 Token 或花费上限。
- 会话结束/取消中止残留进程。没有新增表、列或迁移；历史授权和历史结果不被修改或放宽。

## 当前边界

视频仅开放 B 站和小红书，抖音下载和画面理解仍未开放。原生 SRT 留在受控本地资产中，使用音频时间轴，没有虚构下载入口。research-summarizer 已加载完整方法，独立总结结果契约/保存/Content 交接仍待后续接线，当前保留 TEXT_SUMMARY_STAGE_PENDING，最终停在 ready_for_extraction。

本机已检查 yt-dlp、FFmpeg、FFprobe、whisper-cli 和本地 Whisper 模型可用。未为验收下载真实平台视频或调用付费模型。

版本：Research Prompt research-media-v7、定义 research-definition-media-v8、媒体登记策略 research-media-v4、Supervisor Prompt supervisor-media-v8。

## 验证范围

单元测试新增包加载、完整受控媒体注册链、生产 Pre/Post/Stop hook 链、伪造输出/跨任务资产/超额请求拒绝、ASR 失败及 isError 错误码保留、执行权撤销、SSR 视频识别。既有测试包含本机真实 FFmpeg 与 Whisper 短样例。

隔离 PostgreSQL 与本机 HTTP 验收新增媒体登记案例，检查转写原文、负偏移、三份 Skill、质量警告、无 report 和账单：两次固定模型使用共 1200 微元、四次网页请求共 20000 微元，三个本地媒体步骤不加网页费。测试只使用隔离数据库和固定媒体/SDK 传输结果，不写业务数据。
