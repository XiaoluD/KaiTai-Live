# Tauri 2 能力图：本项目能用的、不该用的

> 依据：`v2.tauri.app` 官方文档（plugin 总览页 + Calling the Frontend from Rust）+ 本仓库现状。
> 每条都标注了落点，能核对的写了文件路径与行号。
> 统计时间：2026-12-14。

## 一、已在用（别重复造）

| 能力 | 落点 | 说明 |
|---|---|---|
| 多窗口 | `main.rs:118` `WebviewWindowBuilder` | 主窗口 + 画中画（本轮新增 `pip`） |
| 原生菜单 | `menu.rs`（`tauri::menu` API） | 顶层 6 组与 Swift 版 `buildMenu()` 逐项对齐；uistate 变化整棵重建，启动后清理 AppKit 注入的系统项 |
| 事件（Rust→Web） | `main.rs:154` `emit("mpv", …)` | 视频状态推送 |
| 全局单实例 | `tauri-plugin-single-instance` | 二次启动唤醒已有窗口 |
| 系统对话框 / 打开链接 / 通知 | `dialog` / `opener` / `notification` | 三项都已接入 |
| AppKit 私有 API | `macos-private-api` + `transparent(true)` | 透明窗口 + mpv 视图垫底的**前提** |
| 初始化脚本注入 | `main.rs:110` `initialization_script` | 等价 Swift 的 `WKUserScript` |
| IPC 权限 | `capabilities/default.json` | `windows: ["main","pip"]` + `remote.urls` 放行本地端口 |

## 二、官方插件：值得接的（按收益排序）

| 插件 | 本项目落点 | 收益 | 代价 |
|---|---|---|---|
| **`system-tray`**（内置，需开 feature） | 关窗口不退出、后台继续播声音、托盘里切收藏台 | 直播工具的标准形态；现在关窗就退 | 中：Cargo 要开 `tray-icon` feature，且「关窗≠退出」会改变现有退出语义，要同步改菜单与 `on_window_event` |
| **`global-shortcut`** | 静音 / 暂停 / 录制开关在**应用失焦时**仍可用 | 现在 `hotkeys.rs` 是进程内 NSEvent，窗口失焦就收不到 | 低：但要注意与进程内监听谁先谁后 |
| **`autostart`** | 开机自启 | 看直播的用户会想要 | 极低 |
| **`deep-link`** | `kaitai://play?url=…`、`kaitai://room/<码>` | 分享链接直接进播放；与「一起看」房间码天然配合。现在 single-instance 只接 `_argv` | 低：需注册 scheme + 处理冷启动 |
| **`clipboard-manager`** | 复制频道地址（`10-mpv-pip.js:575`）、房间码（`83-watch-share.js:288`） | 现在是 `navigator.clipboard`。在 `http://127.0.0.1` 上通常可用，但它依赖 secure context 与 WebKit 的剪贴板权限，失败时**静默无提示** | 极低 |
| **`positioner`** | 画中画窗口初始定位 | 本轮手写了「贴主窗口右下角」（`bridge.rs` `pip_set`）；positioner 能做多屏与边界钳制 | 极低 |

## 三、官方插件：明确不接的（附理由，避免重复讨论）

| 插件 | 为什么不接 |
|---|---|
| **`updater`** | `updater.rs` 头部的三条理由仍然成立：`HEAD releases/latest` 跟随重定向绕开 api.github.com 限流、数值比较防降级、sha256 缺失即拒绝。官方插件要求静态 JSON + 签名密钥，换过去是**能力倒退** |
| **`store`** | `prefs.rs` 的边界划得对：网页设置归 localStorage，原生只存录制目录与窗口几何。换成通用 KV 会制造两份真相 |
| **`window-state`** | `hotkeys.rs:289` 已写明不用它的理由（要多一个依赖 + JS 侧配合），而现有 `ensure_window_visible` 还多做了「显示器拔掉后居中」这件事 |
| **`localhost`** | `static_server.rs` 头部的三条理由没变：稳定 origin 保住 localStorage、中继要能改 CORS 头、网页零改动 |
| **`fs` / `shell` / `persisted-scope`** | 都要配 scope，而我们的文件访问全走 `paths.rs` 的白名单目录，走插件反而扩大攻击面 |
| **`sql` / `stronghold` / `websocket` / `upload`** | 没有对应需求 |
| **`single-instance` / `dialog` / `opener` / `notification`** | 已接入 |

## 四、核心能力（不是插件，但被忽略了）

### 1. `Channel` —— 事件系统不适合的东西

官方文档明确：事件系统（`emit`）底层是 eval JS，**不为低延迟/高吞吐设计**；`Channel`
才是流式数据的实现（内部用于下载进度、子进程输出）。

对本项目的判断：

| 场景 | 现在用什么 | 该用什么 |
|---|---|---|
| 视频状态、换台、全屏（低频小消息） | `emit("mpv")` ✅ | 不变 |
| 更新下载进度（`upd` 事件） | `emit` | 可留：每秒几次，量很小 |
| **渲染耗时实时曲线**（诊断用） | 现在写 `tick.log`，人工看 | 若要做成 UI 里的小图表，用 `Channel` |
| **日志实时流**（设置页里看 tick.log） | 无 | 用 `Channel` |

### 2. `emit_to` / `emit_filter` —— 现在发给了所有窗口

`bridge.rs` 里的 `emit("mpv", …)` 是**全局广播**，画中画窗口也会收到（它没监听，所以没害处）。
但本轮新加的 `pip` 状态广播就是真需要定向的：画中画窗口自己不该收到"进入画中画"。
现在用 `emit` 是因为它没监听；**将来 pip 页面若要显示状态，必须换成 `emit_to("main", …)`**。

### 3. 同一窗口多个 webview（`WebviewBuilder`）

Tauri 2 允许在一个窗口里加多个 webview。对本项目**现在没必要**，但如果平台迁移的
"透明叠加"方案在 Windows 上不成立（见 `platform-migration-preflight.md` 第四节），
它是一条备选：把画面区与 UI 区分成两个 webview 区域。

### 4. `capabilities` 的粒度

现状是「一个 `allow-bridge` + 一个命令入口」，25 个 action 走 `bridge.rs` 的 match。
好处是权限面极小、加功能不用改配置；代价是**权限不可分割** —— 画中画窗口理论上能调
`appupdate`、`open`、`save`。目前 pip 页面只调 `pip`，靠自觉。
若将来要多窗口分层，得把高危 action 拆成独立命令单独授权。

## 五、社区插件里的两个特例

| 插件 | 为什么值得看 |
|---|---|
| **`tauri-nspanel`** | 把窗口转成 NSPanel。**原版的画中画就是 NSPanel**。我们现在的 `WebviewWindow` 已经能用（本轮实测通过），但 NSPanel 还差三件事：全屏空间上也能浮、不进 Mission Control、彻底不抢焦点。想做到"和原版一样"就得用它 |
| **`nosleep`** | 看直播时阻止系统休眠。目前没有任何拦截，长时间观看会黑屏/休眠 |

其余社区插件（screenshots / tracing / context-menu / prevent-default）与自建实现重叠，
`view.rs:538` 已有 `snapshot_to`，日志自建也已够用 —— **不建议为了"用插件"而换掉能跑的代码**。

## 六、顺手发现的一个真实缺陷

`bridge.rs:804` 的 `append_line` 是纯 `OpenOptions::append`，**没有大小上限、没有轮转**。
`tick.log` 会随运行时间无限增长：换台、rect 同步、画质档每次都会写行，长期常驻
（直播工具经常开着几天）会累积成几十上百 MB，而这个文件还会被设置页读出来展示。

修法有两条，成本都极低：

1. 自建：写入前 `metadata().len()` 超过阈值就 `rename` 成 `tick.log.1`（约 15 行）。
2. 换 `tauri-plugin-log`：自带轮转，但会引入一套新的日志门面，与现在的「一行文本落盘 + 网页读」模式要重新对接。

**建议第 1 条**。这也是本文件里唯一一条"不涉及新能力、纯粹是缺陷"的项。
