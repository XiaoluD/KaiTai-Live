---
area: shell
type: feat
since: v2.0.0
---

外壳从 Swift + WKWebView 换成 Tauri 2（Rust + 系统 WebView），**网页层 38 个文件一行不改**。

- **为什么换**：macOS 一套 Swift、Windows 另写一套 C#/WinUI，两份壳各自维护一套 IPC、菜单、
  录制、更新逻辑。Tauri 2 用一套 Rust 覆盖两端，WebView 由系统提供，包体不再重复带一份。
- **怎么做到零改动**：Swift 的 `window.webkit.messageHandlers.iptv.postMessage(msg)` 与 Tauri 的
  `invoke('bridge', {msg})` 都是「发一个对象、回一个 Promise」。新增
  `web/js/00-tauri-bridge.js` 把老契约映射到 invoke，`03-bridge.js` 里 `nativeBridge`
  的判据一个字没动；反向通道从拼字符串执行 JS 换成四个事件（mpv / upd / updErr / menu）。
- **自定义命令也要进 ACL**：Tauri 2 的 ACL 默认拒绝，`#[tauri::command]` 不因「自己写的」就放行。
  缺 manifest 时 invoke 报 `bridge not allowed. Plugin not found`（"Plugin not found" 实际指
  ACL 里没有 `__app-acl__` 这支，与插件无关），而网页侧只表现为「按钮全没反应」。
  新增 `src-tauri/permissions/app.toml`（`allow-bridge`）并在 capability 里裸名引用。
- **画面怎么上屏**：仍是「mpv 视图垫在透明网页层下面」。Swift 的 `drawsBackground=false`
  → `.transparent(true)`；`fullSizeContentView + titlebarAppearsTransparent + hiddenTitle`
  → `.title_bar_style(Overlay) + .hidden_title(true)`；`DragStripView.hitTest` 那套顶栏穿透
  → `data-tauri-drag-region`（子元素照旧可点）。
- **libmpv 改成 dlopen**：不在链接期依赖，没有 libmpv 的机器照样 `cargo build`，
  应用退化为外部播放器形态（等价于 Swift 的 `VARIANT=lite`）。
- **一起看会议窗（2026-12-14 补完）**：不是搬 mpv 视图，而是加载 `meeting.html` 的第二扇
  普通窗口。三个要点：① `open` 幂等判重 —— 复用已有窗只换地址，因为每个会议窗都是独立的
  LiveKit 客户端，开两个就是两个同名参与者互相踢轨道；② 几何记忆存 `prefs.watchWinRect`
  （**物理像素**，与 `.inner_size()` 的逻辑点混用会在 Retina 上恢复成一半大小）；
  ③ `meeting.html` 补挂 `js/00-tauri-bridge.js` —— 它原先直接读 Swift 的
  `window.webkit.messageHandlers.iptv`，在 Tauri 里为 null，导致「离开」只走到
  `window.close()`（在 WKWebView 里是空操作：会话断了、窗还在）。
- **仍未迁移**：红绿灯下移（视觉细节）、Windows 端 mpv 视图（要走 HWND 子窗口）。
  逐项见 `docs/tauri2-migration.md` §8。
