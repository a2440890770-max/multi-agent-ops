# 本机 Playwright 发布浏览器调用基础

2026-11-13，Asia/Shanghai。已实现[浏览器发布设计](../design/douyin-browser-publication.md)中的本地浏览器调用层，随后接入业务 HTTP、账号设置页面和保守的登录状态检测器。基础 CLI 不需要数据库或账号，业务页面需要正常的本地后端与登录。2026-11-14 已接入[完整图文发布工作流](browser-publication.md)，用户已提供登记标识，真实登录后页面仍待验收；打开浏览器不等于获得发布授权。

已运行检查及边界见[本批验收记录](../acceptance/publisher-browser-bootstrap-2026-11-13.md)。

## 启动

在项目根目录运行：

```sh
npm run publisher:install
npm run publisher:browser -- open
```

安装命令使用 backend 正式依赖的 Playwright 版本安装匹配的 Chromium。打开命令启动独立可见窗口并访问 `https://creator.douyin.com/`，之后保留窗口供人工登录。入口加载超时不会关闭窗口，可以在窗口内检查网络；不会自动填写账号、操作登录验证或提交内容。

关闭窗口或在启动终端按 Ctrl+C，CLI 等待浏览器关闭后释放自己的本地目录锁。重开复用资料目录；不读取日常 Chrome 资料目录。`npm run dev` 不自动打开发布浏览器。

只打开空白窗口：

```sh
npm run publisher:browser -- open --blank
```

## 代码调用

实现位于 `backend/src/publishing/`，使用 ESM：

```ts
import { readPublisherBrowserConfig } from './publishing/browser-config.js';
import { PublisherBrowserManager } from './publishing/browser-manager.js';

const browser = new PublisherBrowserManager(readPublisherBrowserConfig());
try {
  const page = await browser.open(); // Promise<Page>，同一管理器重复调用复用窗口
  console.log(browser.status()); // 不含目录、页面 URL 或会话凭据
  await page.goto('about:blank');
  // 图文发布由独立的 DouyinPageAdapter 与持久化执行器负责。
} finally {
  await browser.close();
}
```

`open()` 和 `close()` 串行执行，关闭会等待已开始的启动。页面返回后可使用 Playwright 的定位、填写和文件选择方法。该层只管理生命周期，不把任意 Playwright 能力开放给 Agent 或公共 HTTP。

`status()` 返回 `closed/opening/open/closing/failed`、浏览器类型、是否无头及脱敏错误；`loginStatus` 固定为 `unverified`。这里的状态仅属于当前管理器，不是另一个 CLI 的远程状态查询或平台登录识别。

嵌入其他服务时，调用方负责在生命周期结束及 SIGINT/SIGTERM/SIGHUP 时等待 `close()`；CLI 已处理这些信号。浏览器退出前不会释放自己的目录锁，关闭失败保留锁并报错。

## 目录及配置

默认运行目录 `~/.multi-agent-ops/douyin-publisher`，资料目录为其下 `profiles/local-default`。`local-default` 是本机引导会话，不是已核验或已授权的账号；业务会话另按账号绑定及隔离。

业务页面使用 `sessions/<团队、账号及目标主页ID的SHA-256>/profiles/local-default`，与引导 CLI 分开；不自动将 CLI 的登录态绑定到任意登记账号。账号资料目录在后端重启后保留，登录检查结论不恢复。

CLI 读取仓库 `.env`，显式进程环境变量优先。模块本身不加载 `.env`，方便由宿主管理配置。

| 环境变量                                  | 默认值       | 约束                                                 |
| ----------------------------------------- | ------------ | ---------------------------------------------------- |
| `PUBLISHER_BROWSER_DATA_DIR`              | 上述用户目录 | 专用绝对路径，不能是根目录、用户主目录或当前工作目录 |
| `PUBLISHER_BROWSER_HEADLESS`              | `0`          | 仅 `0/1`，正常人工登录使用 `0`                       |
| `PUBLISHER_BROWSER_LAUNCH_TIMEOUT_MS`     | `30000`      | 整数，100–300000 ms                                  |
| `PUBLISHER_BROWSER_ACTION_TIMEOUT_MS`     | `30000`      | 同上                                                 |
| `PUBLISHER_BROWSER_NAVIGATION_TIMEOUT_MS` | `30000`      | 同上                                                 |

受管目录权限为 `0700`，本地锁元数据为 `0600`；最终目录不允许符号链接。登录态由 Chromium 保存在资料目录中，不导出 Cookie，不启用 trace、HAR 或自动截图。

本地目录锁 `.browser-owner` 通过原子创建实现跨进程互斥，包含 PID、主机和启动时间。其他调用者不能抢占或删除它。SIGKILL、断电等异常可能遗留锁；工具不会依据 PID 或时间自动抢锁。处理时必须先确认原执行器及其管理的 Chromium 均已退出，再删除对应专用运行目录下的 `.browser-owner`，保留 `profiles`。图文发布任务另有数据库租约；仍不提供多机协调或自动抢锁。

## 验证

```sh
npm run publisher:test
npm run publisher:verify
npm run publisher:verify -- --headless
```

第一项运行生命周期及配置测试。第二项实际启动可见 Chromium；第三项用于无桌面环境。真实浏览器验证使用临时资料目录和回环地址本地页面，验证：

- 并发打开复用页面、独立管理器互斥。
- 页面标题读取、文本填写、本地文件输入及按钮点击。
- 关闭重开后 persistent Cookie 和 localStorage 保留。
- 关闭和资源清理。

验证完成后关闭浏览器、停止本地页面服务并删除临时目录，不访问抖音、不使用正式登录态、不上传到外部平台。浏览器关闭无法确认时保留目录以便排查。

基础行为参照 Playwright 官方的[持久化上下文](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-persistent-context)、[浏览器安装](https://playwright.dev/docs/browsers#install-browsers)及[页面操作](https://playwright.dev/docs/input)。实际抖音登录后控件及发布能力仍需用户在专用窗口登录后独立联调。

## 后端与页面接入

正常运行 `npm run dev`，登录后进入“管理设置”。管理员在“目标账号与授权”登记账号标识（支持抖音号或已有主页链接），随后操作“本机发布浏览器”；运营人员可在设置页直接使用已登记账号的同一会话面板，不能更改登记。打开后在专用窗口人工登录，再点击“检查登录”。页面每 5 秒查询运行状态，不自动反复检查平台身份；标签页关闭不关闭专用窗口。

2026-11-13 用户更新决定：浏览器仅检查是否登录，不读取或比较实际账号 ID，无需提供主页链接。登记标识仅用于业务归属、配置及本地目录隔离；后续发布使用专用浏览器当前登录的账号。

| 接口（相对 `/api/v1`）                            | 行为                                                   |
| ------------------------------------------------- | ------------------------------------------------------ |
| `GET /accounts/:accountId/browser-session`        | 返回当前后端进程维护的会话状态                         |
| `POST /accounts/:accountId/browser-session/open`  | 打开或聚焦当前账号的专用窗口，导航仅使用内置创作者入口 |
| `POST /accounts/:accountId/browser-session/close` | 关闭指定会话；旧会话请求不能关闭新窗口                 |
| `POST /accounts/:accountId/browser-session/check` | 只读检查当前页面的登录状态                             |

POST 正文严格为 `{ expectedRegistrationVersion, expectedSessionId }`，首次打开的 ID 为 null；请求须带 `Idempotency-Key`、Origin 和 CSRF。响应使用共享 `BrowserSessionView`，成功状态为 202。服务端校验活跃成员、团队、抖音登记及版本；打开/关闭拒绝打断活动发布。已暂停、没有提交标记且没有执行租约的发送允许重新打开已关闭窗口登录；`verification_required` 的发送与操作状态一致且没有执行租约时，也允许打开或前置窗口供人工核实，但不解除账号占用、不清除提交标记、不授权重发。关闭仍受未决发布守卫限制。客户端不能指定路径、URL、Cookie、脚本或选择器。

动作接受和结果保存分别使用短数据库事务，浏览器 I/O 不占用事务。复用既有 `idempotency_records` 和 `audit_events`，无需新迁移；同键重放不再执行。结果写回丢失时保留接受记录，重复请求只返回原记录，随后 GET 读取实时状态。浏览器状态及核验观察存放当前进程，重启后从未打开/待核验开始；这是发布前的会话接入，不是完整发布工作流的数据库租约实现。

页面显示“已登录／未登录或需要验证／登录状态待确认”及检查时间；响应包含 verificationMode=login_only，observedAccountId 固定为 null。已登录不代表发布授权。账号登记变化、导航、窗口关闭或检查期间页面变化使原核验失效；手动关闭后重开轮换会话 ID。后续发布执行器必须再次读取并核验。

登录检测只接受 HTTPS 抖音创作者来源，读取可见登录提示、公开引导页、受保护创作者工作台导航或退出登录控件。登录提示优先；仅有页面地址、Cookie 存在、普通发布介绍文案或主页链接都不足以判定已登录。不读取账号 ID、Cookie 值、脚本数据或隐式平台接口。登录后的真实控件仍待用户登录后联调；识别不到时显示待确认。旧账号匹配缓存会转换为待确认，不沿用为登录证明。

新增检查：`npm run publisher:sessions:test` 使用一次性 PostgreSQL 测试库验证真实登录、运营权限、团队隔离、Origin/CSRF、动作防重及审计。业务库、真实账号和平台内容不受测试影响。前端端到端验证及本批边界见[会话接入验收](../acceptance/publisher-browser-session-2026-11-13.md)。
