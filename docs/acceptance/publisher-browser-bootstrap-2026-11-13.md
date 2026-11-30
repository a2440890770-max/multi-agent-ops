# 本机 Playwright 调用基础验收

2026-11-13，Asia/Shanghai。对应用户要求“先实现能调用 Playwright 部分的代码”，设计见[浏览器发布方案](../design/douyin-browser-publication.md)，使用方式见[调用基础说明](../architecture/publisher-browser.md)。

## 本批交付

- backend 正式依赖 `playwright@1.64.1`，与现有 E2E 版本一致，锁定 Chromium 运行时。
- `PublisherBrowserManager.open/status/close`：专用持久化窗口、同实例串行化、跨进程独占目录、关闭失败保留占用、对外错误脱敏。
- CLI `publisher:browser -- open [--blank]`：默认可见 Chromium，按需加载抖音创作者入口，关闭窗口或 SIGINT/SIGTERM/SIGHUP 时关闭浏览器并释放占用。
- `publisher:install`、`publisher:test`、`publisher:verify [-- --headless]`，配置示例、设计进展和 README 已同步。

这不是抖音自动发布验收：没有提供账号，没有验证平台登录或图文入口，没有上传平台素材或提交内容，没有新增 HTTP 或前端按钮，也没有连接业务数据库或模型。`loginStatus=unverified` 始终明确保留。

## 已运行验证

| 检查                                                    | 结果                                                                                                |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `npm run publisher:test`                                | 7 项通过：配置、并发启动/关闭、目录互斥、启动失败清理、关闭失败保锁、窗口关闭清理、拒绝符号链接目录 |
| `npm run publisher:verify`                              | 本机可见 Chromium 真实启动通过                                                                      |
| `npm run publisher:verify -- --headless`                | 无头模式真实启动通过                                                                                |
| 两个独立 CLI 进程，同一临时资料目录                     | 第一进程可见窗口启动；第二进程返回 `BROWSER_PROFILE_IN_USE`，未删除第一进程锁                       |
| 对第一 CLI 发 SIGTERM                                   | 正常退出码 0，关闭浏览器并删除自身锁                                                                |
| `npm run typecheck --workspace=backend`                 | 通过                                                                                                |
| `npm run build --workspace=backend`                     | 通过                                                                                                |
| `npx eslint backend/src/publishing`                     | 通过                                                                                                |
| 新增代码、文档、README 和 package.json 的 Prettier 检查 | 通过                                                                                                |

真实浏览器调用验证使用临时目录和 `127.0.0.1` 页面，完成标题读取、文本输入、文件选择、按钮点击、同管理器并发复用、另一管理器互斥，以及关闭重开后合成 Cookie/localStorage 保留。测试文件仅进入本地 file input，不上传外部平台。验证后关闭浏览器、停止本地服务并删除临时目录。

## 后续边界

尚缺账号绑定/识别、数据库会话和租约、页面入口、成品图片存储和完整批准、发布授权、抖音页面适配器、提交防重与结果跟踪。当前本地锁不会自动回收异常退出的遗留占用，须确认旧执行器及其浏览器已停止后处理；不把生命周期能力当作真实发布能力。
