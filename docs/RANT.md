# Rant：Tauri 桌面端

Rant 用 Tauri 承载 React 界面，后台沿用 Antumi 的 Node.js core、daemon 和 MCP 服务，保留 Rant 的会话同步改动。

## 进程和接口

| 层 | 第一阶段实现 |
| --- | --- |
| React → 桌面壳 | Tauri 注入 `window.antumi`，提供端点读取、版本、主题、选目录、打开文件和在 Finder 显示。React 资源在 `packages/desktop/src/renderer`，构建时单独用 Vite 打包；Electron 主进程和 preload 已移除。 |
| React → core | 通过 `@antumi/protocol` 从 `ANTUMI_HOME/core.json` 获取端口和 token，以 `system.hello` 握手，走 `127.0.0.1` 上的 JSON-RPC 2.0 WebSocket。 |
| core → daemon | 通过 Unix socket 上的 NDJSON 通信。daemon 管理 Agent 管道和 node-pty 终端。 |
| 后端启动 | Tauri 用应用内的 Node 启动 Antumi core 和 daemon。默认使用 `~/.rant`；初次迁移时，在 Antumi 后台停止后以 SQLite 一致快照复制 `~/.antumi`，保留原目录。`ANTUMI_HOME` 可指定临时开发目录。 |
| 内置浏览器 | 标签页内嵌 macOS 的 WKWebView。 |
| 桌面外观 | 自定义壁纸存放在当前 `ANTUMI_HOME` 下。 |
| 页面预览 | 插件页面、对话内可视化及本地 HTML 由各自的沙箱框架加载。本地 HTML 的预览资源限于所在目录。 |

## 与 Antumi 的功能差异

以本机 Antumi 仓库的 `e61f3126` 为基准。Rant 保留全部 386 个 core RPC 定义及处理入口和 54 种通知，新增导入会话同步接口 `sessionImports.sync`。RPC 处理入口在 `rpc/` 中按域拆分，core 的事件经 `core-events.ts` 分发；行为与基准一致。桌面端只支持 macOS。

### 名称与兼容

应用名、窗口标题、菜单和界面文案使用 Rant。Antumi 自己的服务保留原名：手机端仍是 Antumi 手机端，中转仍是 Antumi 中转，交流群和上游项目也照旧；Rant 继续兼容它们。协议、数据目录（`~/.antumi` 的路径工具和 `ANTUMI_HOME`）以及 `@antumi/*` 包名属于内部标识，不改动，以免破坏与上游和已有数据的兼容。

### 跟进上游

Rant 以 `e61f3126` 为基准，core 的 `rpc/`、`bootstrap/` 拆分与上游的 `rpc-handlers.ts`、`main.ts` 结构不同。Rant 的工作分支是 `rant`，远端 `origin` 是 [silenzio111/rant](https://github.com/silenzio111/rant)，默认分支也是 `rant`。本地 `main` 跟随 `upstream/main`，GitHub 上只有 `rant`；`upstream` 指向 Antumi 仓库，push 已禁用。

跟进上游时先 fetch `upstream/main`，在 `rant` 分支上 rebase 或合并，再重放本地改动；不要把 Rant 的提交推回上游。协议版本、daemon 线路和 `pnpm-lock.yaml` 以本仓库为准。

Electron 主进程和 preload 已删除。Tauri 壳的 Node 侧辅助模块（浏览器宿主、更新、SSH、登录 PATH 和 Linux/WSL 后台）在 `packages/desktop/src/host/`。

### 尚未达到 Antumi 的功能范围

| 功能 | Rant 的差异 |
| --- | --- |
| SSH 后台的浏览器 | 需 macOS 14 或以上，支持远端网络地址和回环 HTTP 页面。回环 HTTPS、使用绝对回环地址的子资源以及非 GET 的跨地址导航仍有差异。 |
| 内置浏览器与 Agent 网页操作 | 常用编辑和导航键支持 WebView 原生事件，组合键和指针操作仍有差异。应用内诊断追踪主文档，部分跨域网络详情可在 Web Inspector 中查看。 |
| 网站登录态 | 不迁移 Antumi 的 Chromium 网站登录态，普通浏览器标签页及插件站点需重新登录。插件网页登录需要 macOS 14 或以上。 |

### 已接入与验收进度

| 功能 | 当前状态 |
| --- | --- |
| 应用更新 | Apple 芯片和 Intel 架构的 macOS 临时包均通过本地更新源验收。 |
| 浮动审批和系统通知 | 已用真实 Codex 会话验收浮动审批。通知中心点击、多显示器和全屏空间交互待验收。 |
| 文件、Git、终端、浏览器独立窗口 | macOS 烟测覆盖四种窗口的打开和交回、文件草稿保留及浏览器标签页重新停靠。Git 面板显示真实分支和提交，终端独立窗口通过输入和 PTY 输出验证。 |
| 浏览器诊断 | 已验收整页截图、控制台日志、Fetch 状态、详情脱敏和调用原生 Web Inspector。检查器窗口交互和网页获焦时的物理键盘快捷键待测。 |
| 浏览器 iframe | 验证了跨域 iframe 的快照、输入、点击和单元素截图，以及返回后的重新识别和前一页元素引用失效。 |
| 浏览器站点审批 | 用隔离的 Codex 协议夹具，在真实后台通过会话审批拒绝直达和 HTTP 302 跳转。测试站在拒绝和等待期间收到零请求，批准跳转后收到一次请求。 |
| 插件网页登录 | 已接入隔离登录标签、登录状态查询、复用 Cookie 和断开清理。实际网站的登录及认证请求待验收。 |
| 文件拖放 | 已接入聊天及 Markdown 编辑器的本地路径拖放。Finder 实际拖放、最终插入和图片附件处理待验收。 |
| 原生菜单和窗口 | 已接入中英文菜单、强制刷新、开发者工具、纯文本粘贴、删除和窗口前置。菜单各项操作、紧凑标题栏和全屏待验收。 |
| macOS「打开方式」 | 已支持 Sublime Text、PyCharm、GoLand 和 JetBrains Toolbox 安装的应用。应用发现和启动参数通过单元测试，真实窗口通过 Terminal 图标读取和解码。 |
| SSH 后台 | macOS 连接远端 ARM64 和 x64 后台时，通过了远端终端、HTML 预览、临时文件上传、浏览器下载回传和远端 core 读取。 |
| Intel Mac | 已构建 x64 `.app` 和 DMG。DMG 校验与应用签名验证通过，内置浏览器烟测已在 Apple 芯片 Mac 的 Rosetta 下通过。Intel 实机待验收。 |
| Antumi 数据迁移 | 迁移任务、会话和后台配置。WebView 夹具通过草稿导入，并验证保留 Rant 已有偏好。 |
| 外部续聊同步 | 在隔离目录用真实 Codex 验证了 Rant 创建与外部导入的会话。手动同步能补齐外部 CLI 续聊，重复同步不会重复插入。开启自动同步后，重新打开会话会补齐新消息。 |
| 手机网关 | macOS 打包版使用手机端同一协议客户端通过配对、仅查看权限、重连和撤销设备验收。Android 真机及中继流程待验收。 |

macOS 已用真实 Codex 验收聊天、流式回复、审批和恢复，同一套后台也完成了 Claude 和 OpenCode 的真实文本会话。其余 Agent 与聊天平台保留原有接入代码，实际流程需分别验收。开发和验收跳过 Antigravity。

## 构建与启动

在仓库根目录运行。需要 Mac、Xcode Command Line Tools、Rust、Node 和 pnpm。安装包自带 Node.js、后台代码和对应架构的 node-pty，不要求运行机器另装 Node。

```sh
npx --yes pnpm@12.5.1 install --frozen-lockfile
pnpm dev
pnpm build
pnpm dist:mac
```

`pnpm dev` 默认使用独立的 `~/.rant-dev`，不会接触正式数据。也可显式指定其他临时目录：

```sh
ANTUMI_HOME="$PWD/work/rant-test-data" pnpm dev
```

`pnpm build` 编译界面、后端和 Tauri 壳，`pnpm dist:mac` 生成本机架构的 `.app` 和 `.dmg`。打包版默认使用 `~/.rant`。首次迁移前需要结束 Antumi 的任务并停止 core 和 daemon，退出窗口后它们仍会运行。历史 Git worktree 继续使用原路径，新 worktree 放在 `~/.rant/worktrees`。请保留 `~/.antumi` 作为原始数据备份和旧工作区的存放位置。`ANTUMI_HOME` 可覆盖数据目录。

Rant 使用 Antumi 的原始 SQLite 表和 Node.js 后台。首次迁移后仍保留 `~/.antumi`，便于回退和检查原始数据。

正式数据目录首次读取 Antumi 桌面配置时，从旧 WebView 本地存储导入界面偏好、草稿和事项收件箱的部分状态。已有的 Rant 同名记录保留。

DMG 路径以当前版本为例：

- Apple 芯片：`packages/desktop-tauri/src-tauri/target/release/bundle/dmg/Rant_0.22.1-beta.3_aarch64.dmg`
- Intel：在 Apple 芯片 Mac 上先运行 `rustup target add x86_64-apple-darwin`，再运行 `RANT_BUILD_ARCH=x86_64 pnpm dist:mac`。产物路径为 `packages/desktop-tauri/src-tauri/target/x86_64-apple-darwin/release/bundle/dmg/Rant_0.22.1-beta.3_x64.dmg`。在 Intel Mac 上直接运行 `pnpm dist:mac`，产物位于 `target/release/bundle/dmg/`。

本地产物使用 ad-hoc 签名，未做公证或公开发布。

发布构建从 `RANT_UPDATE_REPO` 读取更新源。GitHub 工作流将其设为当前发布仓库。本地构建未指定仓库时不检查更新。更新只接受与版本号匹配且带 SHA-256 摘要的 Rant 安装包，并检查新应用的包标识和代码签名。

需要启用「设置 → 后台位置」中的 SSH 连接时，打包前设置 `RANT_LINUX_BACKEND`，指向兼容的远端后台归档目录。目录应有 `backend-linux-<架构>.tar.gz` 和同名 `.json`。默认构建只包含本机后台。

## 本机验收

2026 年 11 月 28 日，macOS 专用构建通过类型检查、60 项相关测试、内置浏览器和应用更新烟测。Apple 芯片版已替换 `/Applications/Rant.app`，从 `~/.rant` 读取到 42 个会话，内置浏览器已就绪。

首个 GitHub Actions 发布构建：`v0.22.1-beta.4`，verify 通过，Apple 芯片和 Intel 的 DMG 都构建并发布，`SHA256SUMS` 校验通过。

同日的完整验证：`pnpm typecheck` 通过；全量测试 4911 通过、15 跳过（Electron 专属测试随实现删除）；`bash packages/desktop-tauri/build.sh build` 完成 release 编译；`build.sh package` 生成 `Rant.app`（180.56 MiB）和 `Rant_0.22.1-beta.3_aarch64.dmg`（58.97 MiB）。安装包使用 ad-hoc 签名，未公证。

清理 Electron 后重跑：`build.sh smoke` 构建 Rant Smoke；`browser-smoke.mjs` 通过（WebView、预览、独立面板和审批）；`update-smoke.mjs` 通过（本地更新源、摘要/包标识/签名校验和重启换包）。Android 真机、Intel 实机，以及菜单、通知中心和 Finder 拖放的人工验收仍未做。

安全审查（同日的聚焦检查）：`antumi-preview://` 的授权目录、符号链接和 MIME 限制；更新包的 SHA-256、包标识和代码签名校验；面板窗口与主窗口的命令白名单；浏览器 Cookie、下载文件名和插件页面沙箱；后台启动环境与 SSH 参数。未发现可确认的可利用问题。剩余风险在发布链路：ad-hoc 签名不能证明发布者，安装包尚未公证；插件页面仍按第三方代码对待，macOS 上 Tauri 只向主框架注入 IPC，插件 iframe 拿不到命令。

2026 年 11 月 27 日，Mac17,3，Apple 芯片，16 GiB，macOS 27.2.1（26B131），Codex CLI 0.172.0。两版都在真实窗口中选择测试项目、发送同一条命令任务、看到原生 Codex 审批请求，在 React 审批卡上点「允许这一次」并提交。Codex 回传了 `accept` 对应的单次放行结果，命令实际执行并输出 `348127`。两版都在回复完成前采到多次可见文本变化；结束桌面进程并重开后，连回同一 core，恢复了完整回复。

项目选择走现有 React 的「最近项目」菜单；macOS 原生选目录弹窗已接入，未纳入这次自动化验收。单独启动正式 Tauri App 验证了 core 和 daemon。真实对话由启用 `ui-smoke` 的同源码 release App 自动驱动；该构建用不同的 bundle ID，正式包不接受 UI 脚本。

2026 年 11 月 27 日曾从同一源码分别构建 Electron 和 Tauri；Tauri 的隔离测试 home 成功连接 core 和 daemon，`usage.scan` 返回 0 个文件，`usage.history` 返回 7 天。两份当时打包的 `core.mjs` SHA-256 相同：`91042d0a6386b9365245a821bc68b0a35ccad9f992f3e62d56d18e55bd8d8498`。该对比为历史记录，当前构建只保留 Tauri。

类型检查通过。2026 年 11 月 28 日全量测试为 4911 通过、15 跳过、0 失败；`environment-check.test.ts` 现在把用户主目录隔离到临时目录，本机安装的 `agy-cli` 不再影响结果。

更名后在本机成功构建 `Rant.app` 和 DMG。Rant Smoke 在隔离目录完成真实 Codex 会话，验证了单次命令审批、三次流式界面变化和重开恢复。验收记录位于 `work/tauri/runs/tauri-K0pU3k/result.json`。

## 体积和内存

`.app` 用 `du -skA` 统计逻辑体积，DMG 用 `stat -f '%z'` 统计字节，统一换算为 MiB。

| 产物 | Electron | Tauri | 减少 |
| --- | ---: | ---: | ---: |
| `.app` | 340.2 | 174.0 | 48.9% |
| `.dmg` | 137.4 | 58.7 | 57.3% |

下表是每个阶段的样本中位数，单位 MiB，主指标为 macOS physical footprint。RSS 同时保存在原始记录中；它会重复计算共享页，适合辅助复查。

| 场景 | Electron 桌面组 | Tauri 桌面组 | Electron 整套 | Tauri 整套 | 整套减少 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 新测试 home 冷启动空闲 | 479.3 | 216.9 | 763.7 | 610.5 | 20.1% |
| 打开同一份会话快照，未启动 Codex | 401.2 | 310.1 | 517.4 | 480.2 | 7.2% |
| 同一任务运行中，包含 Codex | 644.0 | 385.0 | 952.5 | 888.0 | 6.8% |
| 各自原会话重开，Codex 仍驻留 | 417.5 | 252.8 | 726.9 | 683.9 | 5.9% |

每阶段先等窗口就绪并闲置 15 秒，再每秒采样一次，共 10 次。运行阶段从发出消息采到看到完整回复，只保留 Codex 进程在场的样本（Electron 19 个、Tauri 20 个），包含模型生成、等待审批和命令执行。窗口顺序运行；未清系统缓存、未重启 macOS。这里的「冷启动」指新进程和空白测试数据，非操作系统冷启动。各组为一次实测，中位数不代表跨机器预期。

桌面组从主进程及子树取样，另按 macOS responsible PID 归入由 launchd 启动的 WebKit WebContent、GPU 和 Networking。整套再并入 core、daemon 及其子进程，包含 Codex、MCP 和当时还活着的命令；不会把同一 PID 算两次。采样使用 `/bin/ps -axo pid=,ppid=,rss=,comm=` 和本机 `proc_pid_rusage`。responsible PID 是 macOS 私有接口，仅用于测量脚本；复测时应在原始 PID 清单确认 WebKit 三类进程存在。

## 复测

内置浏览器验收使用隔离数据目录和本机 HTTP 测试页。

```sh
bash packages/desktop-tauri/build.sh smoke
node --import tsx packages/desktop-tauri/browser-smoke.mjs
node --import tsx packages/desktop-tauri/update-smoke.mjs
```

浏览器对照烟测覆盖独立窗口、下载与上传、选中文字、截图、网站诊断和敏感字段遮盖。可加 `RANT_TEST_WEB_INSPECTOR=1` 调用所选标签页的原生检查器入口。

烟测中的网页收到可信退格事件，文字随之删除，智能体的按键没有触发用户接管。

SSH 烟测需要独立的 Linux 主机和用户，脚本会在远端安装或启动后台。在远端用户目录下准备测试目录，`main.html` 的标题设为 `Rant SSH HTML`，引用一个向 `parent` 发送 `remote asset` 的 `local.js`。再用 HTTP 服务提供该目录，监听可从远端访问的非回环地址。要测下载回传，增加内容为 `Rant SSH download fixture` 的 `rant-download-fixture.bin`，用 `application/octet-stream` 提供它，并传入最后一个参数。

```sh
RANT_LINUX_BACKEND=/path/to/archives bash packages/desktop-tauri/build.sh smoke
node --import tsx packages/desktop-tauri/ssh-smoke.mjs \
  /path/to/test-ssh-config test-host /home/test/fixture http://10.0.2.15:41840/main.html \
  http://10.0.2.15:41840/rant-download-fixture.bin
```

软件模拟的虚拟机启动较慢时，可用 `RANT_SSH_SMOKE_WAIT_MS` 延长等待 core 和浏览器隧道的时间。

要验证远端回环，在同一端口分别监听 `127.0.0.1` 和 `::1`，用 `RANT_SSH_LOOPBACK_URL` 传入 `http://127.0.0.1:<端口>/loopback.html`。页面加载同目录脚本，脚本向该端口的绝对本机地址发起请求，并在请求结束后把标题设为 `Rant SSH relative asset`。烟测会在 Mac 上监听同一端口，检查收到的请求数为零。可用 `RANT_SSH_LOOPBACK_REDIRECT_URL` 传入一个从远端网络地址返回 HTTP 302 的入口，跳转目标应为 `RANT_SSH_LOOPBACK_URL`。

验收脚本会真实调用模型，并仅对固定的无害测试命令点「允许这一次」。它使用 `CODEX_HOME` 下的有效登录或供应商配置。密钥不进入仓库、采样或安装包。测试目录应位于仓库外，以免 Codex 加载工作仓库配置。

```sh
bash packages/desktop-tauri/build.sh smoke
fixture=$(mktemp -d /tmp/rant-fixture.XXXXXX)
printf 'Rant test fixture\n' > "$fixture/README.txt"
export CODEX_HOME="$PWD/work/tauri/codex-test"
node --import tsx packages/desktop-tauri/smoke.mjs work/tauri/runs "$fixture"
RANT_SMOKE_APPROVAL_POPUP=1 node --import tsx packages/desktop-tauri/smoke.mjs work/tauri/popup "$fixture"

stopped_data="$PWD/work/tauri/runs/<成功的 Tauri 运行目录>/data"
node --import tsx packages/desktop-tauri/smoke.mjs work/tauri/replay "$fixture" "$stopped_data"
node packages/desktop-tauri/summarize.mjs work/tauri/runs/*/memory.json work/tauri/replay/*/memory.json
```

2026 年 11 月 28 日，浮动审批烟测显示真实 Codex 的命令请求，从浮窗放行一次，采到四次回复文本变化，重启后恢复完整会话。记录见 `work/tauri/popup/tauri-yZU2Gx/result.json`。

本次对照的实测记录为 `work/tauri/runs/electron-6kQTXe/`、`work/tauri/runs/tauri-Lu8njJ/`、`work/tauri/replay/electron-zPJCCn/` 和 `work/tauri/replay/tauri-lagThm/`。每个目录的 `memory.json` 有原始采样和进程归组，`result.json` 有验收结果；这些本地运行数据不进 Git。

## Core 内存剖析

前两次 Tauri 实跑的 core 任务阶段中位数分别约 363 和 162 MiB，需用固定负载判断具体模块。独立采样使用打包的 arm64 Node 26.12.0、临时 `HOME` 与 `ANTUMI_HOME`，只启动 core，不启动桌面、daemon 或 Codex。脚本生成合成 Codex 用量日志，不读取日常数据。每 50 毫秒取一次 physical footprint，依次测启动全量扫描、未改动日志的重复扫描、三次连续的 7 天历史查询；阶段间采样 4 秒。RPC 耗时包括客户端接收和校验结果。

定位实验对 0、5,000、50,000 条事件各运行两次。50,000 条时启动扫描采样峰值约 200 MiB，三次历史查询后 4 秒内的中位数升至 359–377 MiB。历史查询原先先集中读出 SQLite 行，再为每一天重新筛选并转换时区。现在用游标读取，只计算一次每条匹配记录的本地日期。协议、存储结构和扫描逻辑未变。

使用同一 Node 可执行文件，以旧、新、新、旧的顺序各测两次 50,000 条事件。每轮均校验扫描文件数和最终请求数：

| 指标 | 修改前 | 修改后 |
| --- | ---: | ---: |
| 三次历史查询期间的最高采样值（MiB） | 366–380 | 218–228 |
| 查询后 4 秒的占用中位数（MiB） | 363–366 | 219–223 |
| 三次查询的单次 RPC 耗时（毫秒） | 521–630 | 172–225 |

这是本机独立 core 的合成负载结果，未重新测量桌面整套进程的内存。physical footprint 包含 Node 堆、SQLite 和原生分配；本次比较功能负载造成的进程变化，没有归因每个 JS 对象的保留模块。原始 `profile.json` 保存在 `work/tauri/core-profiles/`，对应的 A/B 后端快照保存在 `work/tauri/backend-before/` 和 `work/tauri/backend-after/`。仓库根目录复测命令：

```sh
for variant in before after after before; do
  node --import tsx packages/desktop-tauri/profile-core.mjs \
    "work/tauri/backend-$variant" "work/tauri/core-profiles/$variant" 50000
done
```

