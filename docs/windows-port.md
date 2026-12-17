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
| libmpv | 放 `third_party/mpv-win64/`（gitignore），由 `scripts/setup-mpv-win.ps1` 按固定版本 + sha256 拉取 |
| libmpv 版本钉点 | shinchiro/mpv-winbuild-cmake tag `20261210` · `mpv-dev-x86_64-20261210-git-afd386480c.7z` · 32156873 字节 · sha256 `9f7cb0c52e4e1297aa5ab2e33fe59273b81646a8d93b9361042d8d4c875d3af5` |
| 安装包 | NSIS，`installMode: currentUser`（按用户安装，不需管理员），`dist/nemo-full-x64-setup.exe` + `.sha256` |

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
| P0 | 清点：分支/依赖/基线测试/图标/本文件 | ✅ 完成（基线 63 passed / 15 ignored、`run.sh` 169 ok、verify PASS 27） |
| P1 | 最小竖切：真窗口放视频（wid 宿主 → 透明 WebView2 → 播测试源 → 首帧日志） | 🔄 代码就绪 + 编译/单测/交叉检查通过；**真机启动待验** |
| P2 | 核心链路：bridge 非 mac 分支、录制 30s、单实例、全屏、窗口位置恢复、对话框、safe_join | ✅ 代码完成并验证（`cargo test` 68 passed / 15 ignored；`run.sh` 169 ok；verify 27 PASS） |
| P3 | 手感：主题/布局/几何、拖拽/最大化/Win+方向键/DPI、菜单键盘走查、更新文案、退出无残留 | 🔄 代码侧能做的已做（见 §4 P3）；**真机走查待验** |
| P4 | 打包与自动化：`scripts/package-windows.ps1`、`tools/smoke/tauri-win.ps1`、`.github/workflows/windows.yml`、`tauri.windows.conf.json`、README、`.changes/win-port.md` | ✅ 脚本/配置/CI 已写并过配置校验；**沙箱内未跑真实 NSIS 出包与冒烟**（原因见 §7） |
| P5 | 前瞻（限时）：D3D11VA 4K、托盘、防休眠、HDR/Snap、更新架构设计、旧 v1.9.7 数据接管 | 🔄 部分完成（防休眠、旧数据接管、窗口几何恢复、更新架构设计已落；托盘/媒体键/HDR/Snap 限时降级，见 §6） |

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

| 用途 | 命令 | 基线（v2.1.1，改动前） | 当前（feat/windows） |
|---|---|---|---|
| Rust 单测 | `cargo test --manifest-path src-tauri/Cargo.toml` | 63 passed / 0 failed / 15 ignored | 68 passed / 0 failed / 15 ignored（+5 条 Windows 单测） |
| 编译全目标 | `cargo check --manifest-path src-tauri/Cargo.toml --all-targets` | 通过 | 通过（EXIT=0） |
| 静态闸门 + 单测 | `bash tools/test/run.sh` | 169 / 169 ok | 169 / 169 ok |
| 文档契约 | `node docs/verify-nemo.mjs` | PASS 27 / FAIL 0 / SKIP 1 | PASS 27 / FAIL 0 / SKIP 1 |
| mac 交叉回归 | `cargo check --manifest-path src-tauri/Cargo.toml --target aarch64-apple-darwin --all-targets` | 通过 | 通过（EXIT=0；做法见 §7） |
| 配置 schema 校验 | `tauri info`（`@tauri-apps/cli@2.13.1`） | — | 无 schema 报错 |
| 真机冒烟 | `pwsh tools/smoke/tauri-win.ps1` | — | ⏳ 需有 GUI 的 Windows 真机 |
| 出包 | `pwsh scripts/package-windows.ps1` | — | ⏳ 需网络可达 + 真机工具链（脚本含 7z 内容断言与 sha256） |

## 4. 已完成的改动（按文件 / 提交）

### P0
- `src-tauri/icons/icon.ico`（新，16/24/32/48/64/256 多尺寸，由 `icons/icon.png` 经 `tauri icon` 生成后拷入；
  **不覆盖** `icons/` 原目录，mac 的 `.icns` 等保持原样）；`src-tauri/tauri.conf.json` 的 `bundle.icon` 追加 `icons/icon.ico`。
- `src-tauri/src/updater.rs`：`swap_script()` 的脚本路径改为显式 `/` 拼接（mac 的 `/bin/sh` 不认 `\`；纯字符串构造，行为与 mac 一致）。
- `web/vendor/b-manifest.json`：因 `tauri.conf.json` 是 vendor 输入（sha256 变化），`cd web-next && npm run build:all` 重生成；产物字节未变。
- `docs/windows-port.md`：本文件。

### P1（`69e775b`）
- `src-tauri/src/mpv/view_win.rs`（新）：宿主子窗口（`STATIC`，`WS_CHILD|WS_CLIPCHILDREN|WS_CLIPSIBLINGS`）创建 / 几何 / 显隐 / 销毁。
  - `apply_geometry(l,t,right,b, host_w, host_h)`：入参 CSS px，乘 `GetDpiForWindow(parent)/96` 换物理像素，按 `GetClientRect(parent)` 收边，
    每次 `SetWindowPos` 带 `HWND_BOTTOM`；`place()` 幂等（缓存上次矩形）。
  - `set_hidden(false)` 用 `ShowWindow(SW_SHOWNA)`（不抢焦点）。
- `src-tauri/src/mpv/view.rs`：`cfg(windows)` 下 `MpvView` 变 `WinView` 薄包装；mac 分支未动；`snapshot_to` 在 Windows 返回明确错误。
- `src-tauri/src/mpv/mod.rs`：Windows 选项分支（`vo=gpu-next`（`NEMO_MPV_VO` 可覆盖）、`gpu-api=d3d11`、`wid`、`force-window=yes`、
  `osc=no`、`input-default-bindings=no`、`input-vo-keyboard=no`、`ao=wasapi`、`stop-screensaver=yes`、`hwdec=auto-safe`）；
  首帧判定改 `mpv_observe_property(core-idle)`；不 spawn `render_loop`。
- `src-tauri/src/main.rs`：`redirect_stderr_to_log()`（`STD_ERROR_HANDLE` → `%APPDATA%\top.wusi321.nemo\tick.log`）+ panic hook 落盘；
  `decorations(false)`；用 `win.hwnd()` 建 `Player`；`ScaleFactorChanged → on_window_resized()`；`smoke_param` 在 Windows 读
  `%APPDATA%\top.wusi321.nemo\smoke.env`；`spawn_smoke_win`（`NEMO_SMOKE_PLAY/PLAY_DELAY/RECT/SWITCH/SWITCH_DELAY`）。
- `src-tauri/src/menu.rs`：Windows 不 `set_menu`，`rebuild()` 存 `Menu` 静态量；新命令 `menu_popup(window)` → `window.popup_menu(&menu)`；
  菜单树与 `handle_native` 四项写法未动（`menu-wiring`/`menu-native` 保持绿）。
- `src-tauri/permissions/app.toml`：`allow-menu-popup`；`capabilities/default.json`：新增 `core:window:allow-minimize|maximize|unmaximize|toggle-maximize|close|is-maximized`。
- `web/js/00-tauri-bridge.js`（**唯一改的网页文件**，新块整体以 `navigator.platform` 前缀 `Win` 为闸门）：
  `<html>` 加 `native-win`；注入 `#winCtl`（`#winMenu/#winMin/#winMax/#winClose`，动作走 Tauri window API）；
  显隐随 `body.fs-mode` / `data-layout=tv` / `cinema` / `focus`；捕获阶段 `contextmenu → preventDefault()` 关 WebView2 默认右键菜单。

### P2 第一批（`a15c547`）
- `src-tauri/Cargo.toml`：`[target.'cfg(windows)'.dependencies] windows-sys 0.61`，features 终态：
  `Win32_Foundation`、`Win32_UI_WindowsAndMessaging`、`Win32_UI_HiDpi`、`Win32_System_Console`、`Win32_System_Power`、
  `Win32_System_LibraryLoader`、`Win32_Storage_FileSystem`、`Win32_System_Time`、`Win32_UI_Shell`、`Win32_System_Registry`。
  `Cargo.lock` 只在 `nemo` 依赖表多一行 `windows-sys 0.61.2`（无新 crate 进树）。
- `src-tauri/src/mpv/ffi.rs`：`candidates()` Windows 顺序 `NEMO_MPV` → `<exe dir>/{mpv-2.dll,libmpv-2.dll,libmpv.dll}` →
  开发目录 `third_party/mpv-win64/...`（exe 上溯 3/4 级、`CARGO_MANIFEST_DIR` 两种）；加载前 `SetDllDirectoryW(dll 目录)`（否则依赖 dll 报 126）。
- `src-tauri/src/updater.rs`：非 mac `check()` 直接 `Ok(None)`（不联网）；`install()` 返回
  `Err("Windows 版暂不支持应用内更新（请手动下载新版安装包）")`；mac 主体 `install_macos` 原样。
- `src-tauri/src/recording.rs`：`mp4` 在非 mac 落 `.ts` 并在任务上写 `error="Windows 版暂不支持 mp4 转封装，已保存为 .ts（可正常播放）"`
  + 日志 `[rec] … 已降级为 .ts`；`reveal()`/`open_path()` 走 `explorer /select,"…"`；通知失败落 `eprintln` + 任务日志；
  `free_bytes()` 用 `GetDiskFreeSpaceExW`；`chrono_like()` Windows 走 `FILETIME → SystemTimeToTzSpecificLocalTime`。

### P2 第二批（`c00ea5f`）
- `src-tauri/src/bridge.rs`：`shell_open()`（`ShellExecuteW`）、`reveal_in_explorer()`；`open`/`openurl`/`config-reveal` Windows 分支；
  `app_update_check` 非 mac 返回 `{hasUpdate:false, current, unsupported:"Windows 版暂不支持应用内更新，请手动下载新版安装包"}`；
  仅 mac 用的 `ExtPlayer`/`encode_component`/`update_payload` 加 `cfg_attr(not(macos), allow(dead_code))`。
- `web/js/18-app-update.js`：拿到 `unsupported` 时按钮复位、`#aboutVersionDetail` 显示 `v<当前> · <原因>`（仅数据驱动，无平台判断）——白名单内改动。
- `src-tauri/src/paths.rs`：`default_recording_root()` Windows = `%USERPROFILE%\Videos\小丑鱼`（Videos 不存在退 `%LOCALAPPDATA%\Nemo\recordings`）；
  `safe_join()` Windows 规则：拒绝 `\`、`:`（盘符/ADS）、`//` 开头（UNC）、NUL、任一段以 `.`/空格结尾、保留名
  `CON/PRN/AUX/NUL/COM0-9/LPT0-9`（取首个 `.` 前的大写 stem），再 `starts_with(root)`，再双方 `canonicalize` 后复查前缀（防 junction/symlink 逃逸）；
  新增 4 条 `#[cfg(all(test, windows))]` 单测（正常相对路径、注入/遍历黑名单 20 例、仅「包含」保留词的合法名、录制根目录在 Videos 下）。
- `src-tauri/src/win_rect.rs`（新）：`winRect` 存 `{x,y,w,h,maximized}`；`restore()` 校验矩形与任一 `available_monitors()` 有足够重叠
  （≥120×60 可见），不可见则 `center()`；测试 `rect_visible_requires_enough_overlap`（5 例）。
- `src-tauri/src/main.rs`：启动 `adopt_legacy_win_shell()` 日志；`win_rect::restore()` 在建窗后；窗口事件 `Moved/Resized → note_geometry`、`CloseRequested → save`。
- `src-tauri/src/paths.rs`：`legacy_playlists_src()` Windows 取 `<exe>/web/playlists`；`adopt_legacy_win_shell()` 在 `EBWebView` 不存在且无
  `.legacy-adopted-win` 时，从 `<exe>.WebView2`/`KaiTai.exe.WebView2`/`nemo.exe.WebView2`（exe 目录 + `%LOCALAPPDATA%`）只拷不删地复制
  `EBWebView\Default\Local Storage` 到 `%LOCALAPPDATA%\top.wusi321.nemo\`。

### P2 第三批（`90cbea9`、`5062aa9`）
- `web/js/00-tauri-bridge.js`：Windows 闸门内的捕获阶段 `keydown` —— `F11` 全屏；`Ctrl+R` 刷新、`Ctrl+Shift+R` 重试、`Ctrl+P` 暂停、
  `Shift+Ctrl+P` 画中画、`Shift+Ctrl+F` 全屏、`Ctrl+,` 设置、`Ctrl+=/-` 音量、`Shift+Ctrl+C/D/T/B/A/G/W/U/O` 对应
  `copy/fav/rec/book/ai/epggrid/watch/update/openurl`、`Ctrl+U` 检查更新；输入框内不拦；统一经 `window.__nemoMenu(id)` 走原有命令分发。
- `src-tauri/src/main.rs`：`webview2_runtime_installed()`（注册表 `HKLM\...\WOW6432Node\...\EdgeUpdate\Clients\{F3017226-…}` 与 HKCU，
  `pv` 非空且 ≠ `0.0.0.0`）；缺失时 `MessageBoxW` 中文提示后 `exit(1)`。

### P3（代码侧已做，随上面提交落地）
- 窗口几何记忆（`win_rect`）覆盖最大化标记；DPI 变更走 `ScaleFactorChanged`；无边框拖动/双击最大化沿用 wry `drag.js`
  与 `data-tauri-drag-region`；WebView2 默认右键菜单在网页捕获阶段关掉；更新文案（`unsupported`）在「关于」页可见；
  `Ctrl+Shift+F`/`F11` 全屏与 `Esc` 退全屏走网页原逻辑（`52-fs.js`）。

### P4
- `scripts/setup-mpv-win.ps1`（新，UTF-8 BOM + CRLF，`#Requires -Version 5.1`）：钉版本/大小/sha256；`-Force` 重拉；
  环境变量 `MPV_DEV_FILE`（离线本地 7z）/`MPV_DEV_URL`/`MPV_DEV_SHA256` 覆盖；缓存 `.backups\mpv-cache\`；先下 `.part` 再改名；
  sha256 不符即失败退出；`tar.exe`（bsdtar 支持 7z）优先，否则 `7z.exe`；解压到 `third_party\mpv-win64\`，`libmpv-2.dll` 归一成 `mpv-2.dll`；同时拷 `LICENSE-GPL-2.0.txt`。
- `src-tauri/tauri.windows.conf.json`（新，仅 Windows 合并）：`bundle.targets=["nsis"]`；
  `bundle.resources` 映射 `../third_party/mpv-win64/mpv-2.dll → mpv-2.dll`、`../web/ → web/`、`../LICENSE-GPL-2.0.txt → LICENSE-GPL-2.0.txt`；
  `bundle.windows.webviewInstallMode={type:"downloadBootstrapper"}`、`bundleVCRuntime=true`；
  `bundle.windows.nsis={installMode:"currentUser", languages:["SimpChinese","English"]}`。`tauri info` 校验无错。
- `scripts/package-windows.ps1`（新）：版本号三方一致（参数 / `tauri.conf.json` / `Cargo.toml`）→ 调 `setup-mpv-win.ps1` →
  `tauri build --bundles nsis` → 找最新安装包（>1MB、排除卸载器）→ `7z l` 断言包含 `mpv-2.dll`、`LICENSE-GPL-2.0.txt`、`web\index.html` →
  拷到 `dist\nemo-full-x64-setup.exe` + `.sha256`。
- `tools/smoke/tauri-win.ps1`（新）：写 `%APPDATA%\top.wusi321.nemo\smoke.env` → 起 exe（自动探测 `小丑鱼.exe`/`nemo.exe`）→ 两次截客户区
  （`CopyFromScreen`，DPI 感知）→ 采样亮度均值/标准差（非纯色）→ 关进程 → 读 `tick.log` 增量 → 断言 `[mpv] 已加载`、`[mpv] 首帧`、
  `[boot] 内嵌播放内核已就绪`；失败列出 FAIL 原因并退出 1。
- `.github/workflows/windows.yml`（新）：push/PR/dispatch；`windows-latest`；`bash tools/test/run.sh` → `node docs/verify-nemo.mjs` →
  `setup-mpv-win.ps1` → `cargo check --all-targets` → `cargo test` → `package-windows.ps1` → 产物断言（exe/sha 存在、hash 一致、≥5MB）→
  upload-artifact `nemo-windows-x64`。**未改 `release.yml`**。
- `.gitignore`：追加 `third_party/mpv-win64/`。
- `README.md`：在「📚 文档」之前**新增**「### Windows（x64 · 开发分支 `feat/windows`）」小节（mac 发版段一字未改）。
- `.changes/win-port.md`（新）：`area: build` / `type: feature` / `since: 待发版统一`（发版时改成实际版本号）。
- P5 顺手项：`mpv/mod.rs` Windows 选项显式 `stop-screensaver=yes`（播放期间不进睡眠/不锁屏，mpv 内部 `SetThreadExecutionState`）。

## 5. 已知坑（Windows）

| # | 坑 | 现状 / 对策 |
|---|---|---|
| 1 | 缺 `icon.ico` 时 NSIS 打包失败 | 已加多尺寸 `icon.ico` 到 `bundle.icon`（原 png/icns 保留） |
| 2 | 无边框窗口丢拖动/缩放/双击 | 拖动：已有 `data-tauri-drag-region`（topbar/rail 走 wry drag.js）；双击：非 Mac 跳过 mac 的 `win_zoom_toggle` 拦截，走 drag.js 内置 toggle；**四边/四角缩放待真机确认**（不行再加 `WM_NCHITTEST`，见 §6） |
| 3 | 宿主 mpv 窗口抢焦点/盖住网页层 | 宿主永远 `HWND_BOTTOM`；首帧 `ShowWindow(SW_SHOWNA)` 不激活；mpv 禁键盘/默认绑定；**点击视频能否暂停需真机验证** |
| 4 | WebView2 透明（最高风险） | `.transparent(true)` + `.decorations(false)` 已配；真机若仍不透明，下一步 `with_webview` + `ICoreWebView2Controller2::SetDefaultBackgroundColor({0,0,0,0})`；再不行按预案停此项并记录 |
| 5 | GUI 无控制台，日志丢失 | `STD_ERROR_HANDLE` 重定向到 `tick.log` + panic hook 落盘 |
| 6 | 无系统菜单栏 → muda 快捷键不可靠 | 菜单走 `popup_menu`；快捷键全部走网页 `keydown`（已按菜单树逐条对表） |
| 7 | 跨屏/改 DPI 时子窗口矩形不更新 | 监听 `ScaleFactorChanged` 重算几何（真机 125%/150% 验证见 §6） |
| 8 | `webviewInstallMode` 放错层级 → 配置校验失败 | schema 里它在 `bundle.windows.webviewInstallMode`，**不在** `bundle.windows.nsis` 下；`nsis` 只放 `installMode/languages/...` |
| 9 | PowerShell 5.1 解析中文 `.ps1` 需 UTF-8 **带 BOM** | 三个 `.ps1` 均以 `utf-8-sig` + CRLF 写入；仓库 `core.autocrlf=false` 且无 `.gitattributes`，提交时保持工作区字节 |
| 10 | shinchiro Release 资产经代理下载被中间断开（curl 56 `schannel: server closed abruptly`） | 元数据（tag/asset/digest）可从 GitHub API 读到；下载失败时用 `MPV_DEV_FILE` 喂本地 7z，脚本仍校验 size+sha256 |
| 11 | `safe_join` 的 Windows 细节 | `//server/share/x` 不以 `\` 开头，必须显式拒 `//`；`COM0`/`LPT0` 也是保留名（不是只 1-9）；`"file. .txt"` 不是尾点/尾空格形态，测试改成 `"file.txt. "` 这类真实写法 |
| 12 | 非 mac 分支常量 `None` 导致类型推导失败（E0282） | `let job: Option<Job> = { … }` 显式标注 + `cfg_attr(not(macos), allow(dead_code))` |
| 13 | 更新检查在 Windows 的契约 | 不只返回 `hasUpdate:false`，还带 `unsupported` 文案；网页拿到就写进「关于」页版本详情，用户不会以为「已是最新」 |
| 14 | `Cargo.toml` 里 windows-sys 的 `SetDllDirectoryW` 在 `Win32_System_LibraryLoader` | 放错 feature 编译期不会报（`windows-sys` 按 feature 裁剪符号），但会链接失败；缺哪个 feature 就补哪个 |

## 6. 待决 / 待办（按阶段，滚动更新）

**需真机验证（当前开发环境是无管理员权限、无 GUI 会话的 Windows 沙箱，起不了窗口也装不了 WebView2 Runtime）**

- P1：真实窗口启动、`tick.log` 出现 `[mpv] 已加载 …client api` / `[mpv] 首帧 …` / `[boot] 内嵌播放内核已就绪`；
  截图亮且非纯色（`tools/smoke/tauri-win.ps1` 自动断言）；点击视频暂停（鼠标命中）；无 Chromium 右键菜单。
- P3：4 主题 × 5 皮肤 × 浅深 × 密度；`cinema`/`tv`/全屏几何；拖拽/最大化/还原/`Win+方向键`吸附/最小尺寸 900×600/四边缩放；
  125%/150% DPI 与跨屏拖动（`#screen` 与视频边缘误差 ≤2 物理像素，改缩放无偏移）；菜单弹出位置与勾选态；键盘全走查；
  退出后无残留进程。
- P2 真机项：单实例第二次启动聚焦已有窗口；30 秒录制出 `.ts` 可播放；对话框与路径校验；置顶/全屏命令。

**限时降级（P5 未做，按预案记录）**

- 托盘图标（需给 `tauri` 开 `tray-icon` feature，会引入新 crate 并影响 mac 交叉构建；且无法在沙箱验证）→ 未做，默认行为仍是关闭即退出。
- 媒体键（`WM_APPCOMMAND`）、Win11 Snap Layouts（`WM_NCHITTEST`→`HTMAXBUTTON`）、Win11 圆角/DWM 属性、HDR（`target-colorspace-hint`）→ 未做。
- `WM_DISPLAYCHANGE` 主动重算：显示器拔插由 `ScaleFactorChanged`/`Resized` 兜住，保存的窗口矩形在恢复时有可见性校验；
  运行中拔掉显示器若未收到事件则不重算 → 待真机确认。
- D3D11VA 4K CPU 占用与首帧耗时：需真机 + mpv dll 才能量，未测（`NEMO_HWDEC`/`NEMO_MPV_VO` 两个环境变量可做对照实验）。

**需第三方资源 / 属待决清单（不阻塞开发）**

- 安装包代码签名：需付费 EV 证书或 Azure Trusted Signing → **待决清单**（未签名不影响安装，首启会有 SmartScreen 提示，需在发布说明写明）。
- 应用内更新阶段 2 设计（仅设计，未实现）：资产名 `nemo-full-x64.zip` + `.sha256`；`latest.json` **新增** `platforms.windows-x64`，
  不动 mac 字段；下载 → 校验 → 解压到 `%LOCALAPPDATA%\Nemo\update\<ver>` → 等待主进程退出的替换器 → 替换 exe/dll → 重启。
- 画中画（阶段 1 返回 `Err`，网页有 toast 提示）；录制 `mp4` 转封装（现降级 `.ts`，阶段 2 再评估打包 `ffmpeg.exe -c copy` vs 纯 Rust）；
  `probe` 返回 `players: []`。
- 仅评估未做：MSIX/商店、`nemo://` 协议与文件关联、便携模式、Windows ARM64、WebView2 Fixed Version 分发。

## 7. 本地开发环境备注（非仓库内容，仅记录做法）

当前开发机是**无管理员权限、无 GUI 会话的 Windows 沙箱**，因此：

- MSVC 14.44 + Windows SDK 10.0.26100 以离线目录方式拼装进 `_tools/msvc`（`_tools/env.sh` 设 PATH/INCLUDE/LIB），
  静态 CRT（`-C target-feature=+crt-static`，写在 `~/.cargo/config.toml` 的 `[target.x86_64-pc-windows-msvc]`）。
- 沙箱 SDK 缺真实的 `msvcrt.lib`：用 `libcmt + libvcruntime + libucrt` 合并，再补一个只导出 4 个符号的
  `ucrt-extra.lib`（DEF 生成），得到可链接的 `msvcrt.lib`。
- mac 交叉检查：`DOCS_RS=1` + PATH 前置 `_tools/fakebin/{cc,ar}.exe` 垫片，`unset RUSTFLAGS`，避免 `objc2-exception-helper`/`ring` 的构建脚本在 Windows 上找 C 编译器失败。
- 镜像：rustup `rsproxy.cn`；cargo `sparse+https://rsproxy.cn/index/`；npm `registry.npmmirror.com`；GitHub 走本机代理。
- **未能在沙箱内做的两件事**：① `tauri build --bundles nsis`（需真实 WebView2/NSIS 工具链与可链接的 MSVC 运行库，且 mpv-dev 32MB 资产经代理下载失败：`curl` 报 56 `server closed abruptly`，`--http1.1` 续传 2 分钟只拿到 2.4MB ≈ 20KB/s，按此速度需 ~27 分钟）；
  ② 真实启动冒烟（无 GUI 会话）。因此 P1–P3 的「真机待验」项与 P4 的实际出包都留给有桌面的 Windows 机器 / `windows.yml` 跑。
- **脚本层已做的验证**：三个 `.ps1` 经 PowerShell 5.1 语法解析（`Parser::ParseFile`）均为 0 error；`setup-mpv-win.ps1` 喂一个伪造的 2MB 包（`MPV_DEV_FILE`）
  走完整校验路径 → 打印 `sha256 mismatch: got dac74944…, want 9f7cb0c5…` 并以退出码 1 失败，`third_party/mpv-win64/` 未被创建（fail-closed 成立）；
  `tauri info` 对 `tauri.windows.conf.json` 无 schema 报错；`git ls-files --eol` 确认三个 `.ps1` 以 `crlf` 入库（BOM 保留），其余改动文件仍 `lf`。

## 8. 功能对照表（macOS vs Windows）

> 行按 `docs/nemo-user-manual.md` 的功能面拆。状态：✅ 已实现且验证 · ⚠️ 实现但未在真机验证或有差异 · ❌ 不支持。
> 「验证」列写的是代码/单测/静态闸门层的证据；标注「真机」的项必须在有桌面的 Windows 上复核。

| 功能面 | macOS（基线） | Windows（当前） | 证据 / 说明 |
|---|---|---|---|
| 内嵌播放内核（libmpv 动态加载） | ✅ | ⚠️ | `ffi::candidates()` Windows 顺序 + `SetDllDirectoryW`；`cargo check` 过；真机看 `[mpv] 已加载` |
| 画面嵌入（wid 子窗口 / NSView） | ✅ | ⚠️ | `view_win.rs`：`wid` + `HWND_BOTTOM` + 首帧 `SW_SHOWNA`；真机看 `[mpv] 首帧` + 截图 |
| 主题/皮肤/浅深/密度（4 布局 × 5 皮肤） | ✅ | ⚠️ | 同一份 `web/`；`run.sh` 169 ok 锁定页面层；真机走查 |
| 无边框窗口 / 自绘标题栏按钮 | —（mac 原生红绿灯） | ⚠️ | `00-tauri-bridge.js` 的 `native-win` 块；拖动/双击走 drag.js；四边缩放待真机 |
| 窗口位置/最大化记忆 | ✅ | ⚠️ | `win_rect.rs` + `rect_visible_requires_enough_overlap` 单测；真机看重启恢复 |
| 快捷键（单键/方向键/⌘ 19 条） | ✅ `hotkeys.rs` + 网页 | ⚠️ | Windows 走网页 `keydown`（`90cbea9`），逐条对菜单树；媒体键未接 |
| 菜单 / 关于 | ✅ 系统菜单栏 | ⚠️ | `menu_popup` + `#winMenu`；菜单树未改（`menu-wiring`/`menu-native` 绿） |
| 频道/源/收藏/EPG/预约/录制/AI 管家/一起看 | ✅ | ⚠️ | 复用 `web/` + `bridge.rs`；`run.sh`/`verify-nemo`/`cargo test` 绿 |
| 录制 | ✅ mp4 转封装 | ⚠️ 选 mp4 落 `.ts` | `recording.rs` 非 mac 分支；`explorer /select,`；`GetDiskFreeSpaceExW`；Win32 本地时间戳 |
| 录制通知 | ✅ 系统通知 | ⚠️ | `tauri-plugin-notification`（WinRT toast 在便携/无快捷方式下可能静默：失败落日志 + 任务 `error` 文案） |
| 画中画 | ✅ | ❌ | 阶段 1 返回 `Err`，网页有提示 |
| 应用内更新 | ✅ | ❌（明确提示） | `app_update_check` 返回 `unsupported`；`updater::install` 拒绝；`18-app-update.js` 展示文案 |
| 路径安全 `safe_join` | ✅ | ✅（单测） | 4 条 Windows 单测（遍历/盘符/UNC/ADS/保留名/尾点尾空格/junction 逃逸） |
| 数据目录与旧版接管 | ✅ | ⚠️ | 录制根 `Videos\小丑鱼`；`adopt_legacy_win_shell()` 只拷不删 + `.legacy-adopted-win` 标记 |
| 单实例 | ✅ | ⚠️ | 插件沿用；真机看第二次启动是否聚焦 |
| 安装/卸载 | ✅ `.app` | ⚠️ | NSIS per-user（`tauri.windows.conf.json`）；资源含 `mpv-2.dll`/`LICENSE-GPL-2.0.txt`/`web/`；真机出包 + 静默装 + 卸载 |
| 启动前 WebView2 Runtime 探测 | — | ✅（探测逻辑）/⚠️ 真机 | 注册表 `pv` 判定 + `MessageBoxW` 中文提示；`tauri.windows.conf.json` 配 `downloadBootstrapper` |
| 防休眠 | ✅（mac 机制） | ⚠️ | `stop-screensaver=yes`（mpv 在 Windows 调 `SetThreadExecutionState`） |
| 日志 | ✅ | ✅ | `STD_ERROR_HANDLE → tick.log` + panic hook；`smoke_param` 读 `smoke.env` |
| 打包/CI | ✅ `release.yml` | ✅ `windows.yml`（未跑） | 单测/闸门/check/test/出包/产物断言/artifact；`release.yml` 未动 |
