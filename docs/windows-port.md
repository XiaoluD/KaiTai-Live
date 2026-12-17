# Windows 移植（Tauri 2 + libmpv）· 工作记录

> 本文只记录 **Windows** 的结论。macOS 的架构与约束见 `AGENTS.md` / `docs/architecture.md` /
> `docs/tauri2-migration.md`，那几份文件里的旧 Windows 结论（C# 壳已移除、不再支持 Windows）
> 是当时的真实状态，**不改写**；本文件落地后 Windows 版重新成立。

## 0. 基线与边界

| 项 | 值 |
|---|---|
| 基线 | tag `v2.1.1` = commit `70b1052`（= `origin/main`） |
| 开发分支 | `feat/windows`（只推这一支；不推 `main`、不打 tag、不发 Release） |
| 不改 | `web-next/`（除非改 vendor 并 `npm run build:all`）；`web/vendor/*` 与 `b-manifest.json` 除非 `web-next` 有改动；`tools/test/fixtures/*` 的期望值；`.github/workflows/release.yml` |
| 构建三件套 | Rust stable `x86_64-pc-windows-msvc` + VS 2022 Build Tools（C++ 桌面开发）+ Node ≥ 22 + `@tauri-apps/cli@2.13.1`（与 `release.yml` 对齐） |
| libmpv | 放 `third_party/mpv-win64/`（gitignore），由 `scripts/setup-mpv-win.ps1` 按固定 URL + sha256 拉取 |

## 1. 架构（Windows）

```
   ┌─ 主窗口 HWND（Tauri，decorations=false，transparent=true）
   │   ├─ 宿主子窗口 HWND（STATIC，WS_CHILD，z 序钉在 HWND_BOTTOM）← libmpv wid 直出
   │   └─ WebView2（透明）← 网页 UI（同一份 web/）
   └─ 网页自绘控制条：右上角 菜单 / 最小化 / 最大化 / 关闭（仅 Windows，见 §4）
```

- 画面：**mpv 自己画进子窗口**（`wid` + `vo=gpu-next`（回退 `gpu`）+ `gpu-api=d3d11` + `hwdec=auto-safe`），
  不移植 `mpv/view.rs`（NSView + CALayer）与 `mpv/gl.rs`（离屏 GL），不做 WebView2 截帧。
- 层次：宿主 HWND 永远在 WebView2 之下（建后 `SetWindowPos(HWND_BOTTOM)`；几何重算后依然钉底）。
- 交互：键盘 / 鼠标全由 WebView2 接（网页 `keydown` + Tauri 菜单 `popup_menu`）；不移植 `hotkeys.rs` 的全局拦截。
- 模块取舍：`mpv/view_win.rs` 新增；`view.rs`/`mpv/mod.rs`/`main.rs`/`menu.rs` 以 `#[cfg]` 分叉；
  `dock.rs` / `web_stretch.rs` / `hotkeys.rs` / `remux.rs` / `win_zoom.rs`（mac 动画）不移植；
  `bridge.rs` / `recording.rs` / `updater.rs` / `paths.rs` / `static_server.rs` / `prefs.rs` 复用 + 补 `cfg(not(macos))` 分支。

## 2. 阶段状态

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 清点：分支/依赖/基线测试/图标/本文件 | ✅ 完成（编译 + 单测基线已记录；真机启动待 P1 验证） |
| P1 | 最小竖切：真窗口放视频（wid 宿主 → 透明 WebView2 → 播测试源 → 首帧日志） | 🔄 代码就绪，待真机验证 |
| P2 | 核心链路：bridge 非 mac 分支、录制 30s、单实例、全屏、窗口位置恢复、对话框、safe_join | ⏳ 未开始 |
| P3 | 手感：主题/布局/几何、拖拽/最大化/Win+方向键/DPI、菜单键盘走查、更新文案、退出无残留 | ⏳ 未开始 |
| P4 | 打包与自动化：`scripts/package-windows.ps1`、`tools/smoke/tauri-win.ps1`、`.github/workflows/windows.yml` | ⏳ 未开始 |
| P5 | 前瞻（限时）：D3D11VA 4K、托盘、防休眠、HDR/Snap、更新架构设计、旧 v1.9.7 数据接管 | ⏳ 未开始 |

## 3. 命令

```powershell
# 依赖准备（一台干净机器从零）
winget install Git.Git Rustlang.Rustup   # 或官网装 rustup 后 rustup default stable-x86_64-pc-windows-msvc
winget install OpenJS.NodeJS.LTS          # Node 22+
winget install Microsoft.VisualStudio.2022.BuildTools --override "--passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
rustup target add x86_64-pc-windows-msvc
npm i -g @tauri-apps/cli@2.13.1
git clone <repo> && cd Nemo
git config core.autocrlf false            # 先关 autocrlf 再 checkout；tools/test/run.sh 不能带 CRLF
pwsh scripts/setup-mpv-win.ps1            # 拉 libmpv 到 third_party/mpv-win64/
```

| 用途 | 命令 | 基线（v2.1.1，改动前） |
|---|---|---|
| Rust 单测 | `cargo test --manifest-path src-tauri/Cargo.toml` | 63 passed / 0 failed / 15 ignored |
| 编译全目标 | `cargo check --manifest-path src-tauri/Cargo.toml --all-targets` | 通过（52 warnings） |
| 静态闸门 + 单测 | `bash tools/test/run.sh` | 169 / 169 ok |
| 文档契约 | `node docs/verify-nemo.mjs` | PASS 27 / FAIL 0 / SKIP 1 |
| mac 交叉回归 | `cargo check --manifest-path src-tauri/Cargo.toml --target aarch64-apple-darwin --all-targets` | 通过（在 mac 上直接跑；Windows 上交叉检查见 §7） |
| 真机冒烟 | `pwsh tools/smoke/tauri-win.ps1` | （P4 建） |

## 4. 已完成的改动（按文件）

### P0
- `src-tauri/icons/icon.ico`（新，16/24/32/48/64/256 多尺寸，由 `icons/icon.png` 经 `tauri icon` 生成后拷入；
  **不覆盖** `icons/` 原目录，mac 的 `.icns` 等保持原样）；`src-tauri/tauri.conf.json` 的 `bundle.icon` 追加 `icons/icon.ico`。
- `src-tauri/src/updater.rs`：`swap_script()` 的脚本路径改为显式 `/` 拼接（mac 的 `/bin/sh` 不认 `\`；纯字符串构造，行为与 mac 一致）。
- `web/vendor/b-manifest.json`：因 `tauri.conf.json` 是 vendor 输入（sha256 变化），`cd web-next && npm run build:all` 重生成；产物字节未变。
- `docs/windows-port.md`：本文件。

### P1（代码已落，编译/单测/交叉检查已过，真机待验）
- `src-tauri/Cargo.toml`：新增 `[target.'cfg(windows)'.dependencies] windows-sys 0.61`
  （features：`Win32_Foundation`、`Win32_UI_WindowsAndMessaging`、`Win32_UI_HiDpi`、`Win32_System_Console`、`Win32_System_Power`）。
  `Cargo.lock` 只在 `nemo` 的依赖表里多一行 `windows-sys 0.61.2`（tauri/wry 已带同版本，无新 crate 进树）。
- `src-tauri/src/mpv/view_win.rs`（新）：宿主子窗口（`STATIC`，`WS_CHILD|WS_CLIPCHILDREN|WS_CLIPSIBLINGS`）的创建 / 几何 / 显隐 / 销毁。
  - `apply_geometry(l,t,right,b, host_w, host_h)`：入参是 CSS px（与 mac 的 `Geometry` 同口径），
    乘 `GetDpiForWindow(parent)/96` 换成物理像素，再按 `GetClientRect(parent)` 收边：
    `x=(l*s).round()`、`w=((vw-l-right)*s).round()`（`vw = host_w>0 ? host_w : client_w/s`），`y/t/b` 同理。
  - `place()` 带上次矩形缓存，幂等，不重复 `SetWindowPos`；每次 `SetWindowPos` 都带 `HWND_BOTTOM`。
  - `set_hidden(false)` 用 `ShowWindow(SW_SHOWNA)`：**不抢焦点**（否则键盘会被 mpv 宿主窗口接走）。
- `src-tauri/src/mpv/view.rs`：`MpvView` 在 `cfg(windows)` 下变为 `WinView` 的薄包装
  （`attach/host_hwnd/fit_host/apply_geometry/set_hidden/debug_state/snapshot_to/set_pixels`）；
  mac 分支一字未动；`snapshot_to` 在 Windows 返回明确错误（画面由 mpv 直出，无视图自拍）。
- `src-tauri/src/mpv/mod.rs`：
  - `Player::new`：Windows 不再要求 `below` WebView 指针，`host_hwnd()` 传入 `apply_options`。
  - `apply_options` Windows 分支：`vo=gpu-next`（环境变量 `NEMO_MPV_VO` 可覆盖，回退 `gpu`）、`gpu-api=d3d11`、
    `wid=<十进制 HWND>`、`force-window=yes`、`osc=no`、`input-default-bindings=no`、`input-vo-keyboard=no`、`ao=wasapi`、
    `hwdec` 默认 `auto-safe`（`set_option("hwdec", …)` 把 mac 的 `videotoolbox*` 映射到 `auto-safe`）。
  - **首帧判定**：Windows 没有离屏渲染循环，改用 `mpv_observe_property(core-idle)`；`core-idle` 变 false 且已 `playing`
    且未记过首帧 → 记 `[mpv] 首帧 {w}x{h}（wid 自渲染），loadfile 后 {n}ms · hwdec=…`，主线程 `set_hidden(false)`，
    发 `firstframe` 事件。`gpu` 标志 Windows 恒 true（不再有 SW 路径）。
  - 不 spawn `render_loop` 线程（Windows 不需要，也避免空转）。
  - `RawProps::flag()` 读 `MPV_FORMAT_FLAG`。日志级别：`NEMO_MPV_LOG` 非空非 `0` 或旧标志文件存在时 `v`。
- `src-tauri/src/main.rs`：
  - 启动最前：`redirect_stderr_to_log()` 把 `STD_ERROR_HANDLE` 指到 `%APPDATA%\top.wusi321.nemo\tick.log`
    （GUI 无控制台，`eprintln` 必须落盘）；安装 panic hook 写 `[panic] …` 到同一文件。
  - 主窗口：`#[cfg(windows)] wb = wb.decorations(false)`（`.transparent(true)` 原有）。
  - 内嵌内核：用 `win.hwnd()` 的 HWND 建 `Player`，成功记 `[boot] 内嵌播放内核已就绪（Windows wid 自渲染）`，失败降级外部播放器形态（都写 tick.log）。
  - 窗口事件：`ScaleFactorChanged` → `player.on_window_resized()`（Windows 跨屏/改缩放时发的是这个事件，不是 `Resized`）。
  - `smoke_param` 在 Windows 读 `%APPDATA%\top.wusi321.nemo\smoke.env`（不写 `/tmp`）。
  - `spawn_smoke_win`：`NEMO_SMOKE_PLAY` / `NEMO_SMOKE_PLAY_DELAY`(默认 6s) / `NEMO_SMOKE_RECT` / `NEMO_SMOKE_SWITCH` / `NEMO_SMOKE_SWITCH_DELAY`，日志 `[smoke] …`。
  - `invoke_handler` 增加 `menu::menu_popup`。
- `src-tauri/src/menu.rs`：Windows 不调 `app.set_menu`（无窗口菜单栏），`rebuild()` 把 `Menu` 存进静态量；
  新命令 `menu_popup(window)` 调 `window.popup_menu(&menu)`；非 Windows 返回 `Err("menu_popup 仅在 Windows 使用")`。
  菜单树、`handle_native` 四项、`menu-wiring`/`menu-native` 扫描的写法全部未改。
- `src-tauri/permissions/app.toml`：新增 `allow-menu-popup`（`commands.allow = ["menu_popup"]`）。
- `src-tauri/capabilities/default.json`：新增 `allow-menu-popup`、`core:window:allow-minimize|maximize|unmaximize|toggle-maximize|close|is-maximized`。
- `web/js/00-tauri-bridge.js`（唯一改的网页文件；新增块整体以 `navigator.platform` 前缀 `Win` 为闸门，mac/浏览器不执行）：
  - 给 `<html>` 加 `native-win` 类；注入 `<style id="winCtlStyle">`（每条选择器都挂 `html.native-win`，不动 `theme.css`）。
  - 注入 `#winCtl`（右上角）：`#winMenu`（→ `invoke('menu_popup')`）/ `#winMin` / `#winMax`（按 `isMaximized` 切图标）/ `#winClose`；
    窗口动作优先走 `window.__TAURI__.window.getCurrentWindow()`，缺 API 时退回 `invoke('plugin:window|…', {label})`。
  - 显隐：`body.fs-mode` 或 `data-layout=tv` 整组隐藏；`cinema` / `focus`（顶栏被隐藏的布局）只留菜单键（悬浮半透明圆角按钮）。
  - 捕获阶段 `contextmenu → preventDefault()` 关掉 WebView2 默认右键菜单（不拦传播，网页自定义菜单仍能收到 `contextmenu`）。

## 5. 已知坑（Windows）

| # | 坑 | 现状 / 对策 |
|---|---|---|
| 1 | 缺 `icon.ico` 时 NSIS 打包失败 | 已加多尺寸 `icon.ico` 到 `bundle.icon`（原 png/icns 保留） |
| 2 | 无边框窗口丢拖动/缩放/双击 | 拖动：已有 `data-tauri-drag-region`（topbar/rail 走 wry drag.js）；双击：非 Mac 跳过 mac 的 `win_zoom_toggle` 拦截，走 drag.js 内置 toggle；四边缩放见 §6 待办 |
| 3 | 宿主 mpv 窗口抢焦点/盖住网页层 | 宿主永远 `HWND_BOTTOM`；首帧 `ShowWindow(SW_SHOWNA)` 不激活；mpv 禁键盘/默认绑定；**点击视频能否暂停需真机验证**（P1 检查项） |
| 4 | WebView2 透明（最高风险） | `.transparent(true)` + `.decorations(false)` 已配；真机若仍不透明，下一步 `with_webview` + `ICoreWebView2Controller2::SetDefaultBackgroundColor({0,0,0,0})`；再不行按预案停此项并记录 |
| 5 | GUI 无控制台，日志丢失 | `STD_ERROR_HANDLE` 重定向到 `tick.log` + panic hook |
| 6 | 无系统菜单栏 → muda 快捷键不可靠 | 菜单走 `popup_menu`；快捷键后续全部走网页 `keydown`（P2/P3 逐条核对用户手册） |
| 7 | 跨屏/改 DPI 时子窗口矩形不更新 | 监听 `ScaleFactorChanged` 重算几何（真机 125%/150% 验证见 P3） |

## 6. 待决 / 待办（按阶段，滚动更新）

- **需真机验证**（当前开发环境是无管理员权限的 Windows 沙箱，无法起 GUI / WebView2 Runtime）：
  P1 全部检查项——真实窗口启动、`tick.log` 出现 `[mpv] 已加载 …client api` / `[mpv] 首帧` / `[boot] 内嵌播放内核已就绪`、
  截图亮且非纯色、点击视频暂停、无 Chromium 右键菜单。
- 四边/四角缩放：先看无边框窗口在 Tauri 2 下是否已有边缘命中；没有则加 `WM_NCHITTEST`（P3）。
- 画中画 `pip_set`（Windows 暂 `Err`）、外部播放器 `probe.players=[]`、`open`/`openurl`/`rec-reveal`/`config-reveal` 等 bridge 非 mac 分支（P2）。
- 录制：`mp4` 在 Windows 降级为 `.ts`（P2，阶段 2 再评估 remux 方案 A/B）；默认录制目录 `%USERPROFILE%\Videos\小丑鱼`。
- 应用内更新：Windows 阶段 1 恒返回「暂不支持」，绝不下载 mac 的 `nemo-full-arm64.zip`；`latest.json` 不改（P2）。
- 安装包代码签名：需付费 EV / Azure Trusted Signing 证书 → 归入「待决清单」，未签名不影响安装（SmartScreen 提示写入文档）。
- 旧 v1.9.7（C# 壳）数据接管（P5 可选）。

## 7. 本地开发环境备注（非仓库内容，仅记录做法）

当前开发机是**无管理员权限、无 GUI 会话的 Windows 沙箱**，因此：

- MSVC 14.44 + Windows SDK 10.0.26100 以离线目录方式拼装进 `_tools/msvc`（`_tools/env.sh` 设 PATH/INCLUDE/LIB），
  静态 CRT（`-C target-feature=+crt-static`，写在 `~/.cargo/config.toml` 的 `[target.x86_64-pc-windows-msvc]`）。
- 沙箱 SDK 缺真实的 `msvcrt.lib`：用 `libcmt + libvcruntime + libucrt` 合并，再补一个只导出 4 个符号的
  `ucrt-extra.lib`（DEF 生成），得到可链接的 `msvcrt.lib`。
- mac 交叉检查：`DOCS_RS=1` + PATH 前置 `_tools/fakebin/{cc,ar}.exe` 垫片，`unset RUSTFLAGS`，避免 `objc2-exception-helper`/`ring` 的构建脚本在 Windows 上找 C 编译器失败。
- 镜像：rustup `rsproxy.cn`；cargo `sparse+https://rsproxy.cn/index/`；npm `registry.npmmirror.com`；GitHub 走本机代理。

## 8. 功能对照表（macOS vs Windows）

> 行按 `docs/nemo-user-manual.md` 的功能面拆。状态：✅ 已实现且验证 · ⚠️ 实现但有差异/待验证 · ❌ 不支持。
> 证据列写验证方式（命令 / 日志行 / 截图路径 / 单测名）。

| 功能面 | macOS（基线） | Windows（当前） | 证据 / 说明 |
|---|---|---|---|
| 内嵌播放内核（libmpv 动态加载） | ✅ | ⚠️ 代码就绪待真机 | `ffi::candidates()` Windows 路径顺序待 P2 补（当前仍是 mac 列表！） |
| 画面嵌入（wid 子窗口 / NSView） | ✅ NSView+Layer | ⚠️ wid 子窗口 | 待真机首帧日志 + 截图 |
| 主题/布局/皮肤（4 布局 × 5 皮肤 × 浅深） | ✅ | ⚠️ 同一份 web 资源，透传待验 | — |
| 快捷键（单键 / 方向键 / ⌘ 19 条） | ✅`hotkeys.rs` + 网页 | ⏳ 待实现：网页 `keydown` + 菜单 | Windows 无全局热键 |
| 菜单 / 关于 | ✅ 系统菜单栏 | ⚠️ `popup_menu` + 网页按钮 | 真机待验弹出位置与勾位 |
| 频道/源/收藏/EPG/预约/录制/AI 管家/一起看 | ✅ | ⏳ 复用 web + bridge | bridge 非 mac 分支 P2 补齐 |
| 画中画 | ✅ | ❌（P2 阶段 1 返回 Err，网页有提示） | — |
| 录制 mp4 | ✅（remux） | ⏳ 降级 `.ts`（P2） | — |
| 应用内更新 | ✅ | ⏳ 阶段 1 明确不支持（P2） | 绝不下载 mac 包 |
| 安装/卸载 | ✅ `.app` / dmg | ⏳ NSIS per-user（P4） | — |
| 单实例 | ✅ | ⏳ 插件已有，待验 | — |
