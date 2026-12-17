# 小丑鱼 Nemo · 代码层遗留系统梳理（v2.0.0）

> 审计日期：2026-12-16　基线：`04558ec`（origin/main，14:21；含 13:50 的 `a7d878c`、12:19 的 `c729fee`）　对象：`src-tauri/`（Rust，约 13.6k 行）对照 `mac-app/`（Swift 旧壳，5,534 行，同日 `763a43e` 退役删除）
> 方法：源码对照 + 集合对账 + 实测（`docs/verify-nemo.mjs`、`tools/test/run.sh`、`tools/smoke/run-web.sh`、`gh run view`）
> 实测：`cargo check`（macOS）通过；`cargo test updater` 5/5；未做真机录播/自更新换包复测。推送前远端新合入 3 个提交（`763a43e` 退役 mac-app、`e7d56e8` vendor 指纹、`04558ec` 删除 Windows 支持），本轮已 rebase 并按其结论改写 R2 / R6。

## 0. 结论

| 结论 | 说明 |
|---|---|
| macOS 壳功能对等**基本闭环** | 2026-12-13 对等审计的 12 行问题（3×P0 / 5×P1 / 4×P2）逐条核验均有落地实现（换台慢按原审计自述已修，本轮未回归）；`tauri2-migration.md` §8 原 2 项中「红绿灯下移」12-14 已做（文档滞后，本轮已校订），只剩「Windows 端 Tauri 壳 mpv 视图」 |
| 代码层实质遗留 **已清零** | 原先唯一实质项（`updater.rs` 比 Swift 版少一道 `codesign --verify` 签名完整性闸门）已于 12-16 补上 `verify_signature`（与 Swift 同参，解包后换包前执行，失败清临时目录并拒装）。其余只剩测试资产类（R3–R7）与平台边界（R2） |
| 平台边界：**Windows 支持已整体移除（`04558ec`，最后版本 v1.9.7）** | 远端 `04558ec` 拍板不做 Tauri 迁移：`tauri.yml` matrix 去 `windows-latest`（只跑 macos-14）、删 `windows_subsystem` / `explorer` / `certutil` 等 Windows 专属分支与 11 个 Windows 图标、文档统一「不再支持」。本轮原针对 windows-latest 编译闸门补的 3 处非 macOS 桩（R2）仍保留（与仓内既有 `cfg(not(macos))` 桩同一模式，macOS 行为不变），定义见下 |
| 契约漂移这一类**已被闸门锁死** | 12-16 远端 7 个提交把三处长期靠人记的契约变成静态测试：桥 action（`docs/bridge-actions.json` 三方比对）、`state` 写入口（`stateW`）、localStorage 键（`STORE_KEYS`） |
| 测试资产 3 处过期/脆弱（非产品 bug）**均已处置** | ① `stage.js` 4 条断言没跟上界面改版（R4）→ 已改，`STAGE: OK` ② `rail-manage.js` 固定 `sleep(1600ms)` 打 `#boot`（R5）→ 改轮询 `#boot` 摘除，`RAIL-MANAGE: OK` ③ 5 项视觉快照基线停在 12-12/13（R3）→ 已重采；重采后 `drawers` 在本机工作区 FAIL，经**干净 HEAD worktree 复核：基线对 HEAD（`a7d878c`）10 个视形 0 差异**，本机失配仅因工作区存在非本轮的未提交改动「主设置界面原型」（见 §6 附）——待原型落库后需再执行一次 `--face drawers --write` |
| 注释/文档漂移 | 源码过时注释 5 处已全部修正（§4）；文档若干处已修（§5） |

**不要重做的清单**（已闭环，见 §2）：画中画、一起看会议窗、键盘兜底、台标叠加、画质档位/GPU 渲染、窗口记忆、红绿灯、菜单结构、录制 mp4 转封装、Info.plist 隐私声明、⌘V 粘贴、全屏走 `window-fs`、`rec-cancel` 分支、旧壳桥动作清理、桥/state/存储三条契约测试。

---

## 1. 审计口径与集合对账

| 维度 | Swift 旧壳（mac-app） | Tauri 2 壳（src-tauri） | 结论 |
|---|---|---|---|
| 顶层桥 action | ~27 | **29**（`docs/bridge-actions.json` 为唯一真值；`bridge.rs` match 分支由 `tools/test/bridge-contract.test.js` 三方比对锁死） | 网页发出的 action 在 Rust 侧均有分支，无「点了没反应」的静默空壳；`fullscreen` / `logo` 保留为**明确报错**（分别改用 `window-fs` 与网页层叠加）；旧壳 `rec-open` / `rec-folder` / `mpv fullscreen` 已清（`c729fee`） |
| `mpv` 子操作 | 10 | **13**（清单 `mpvOps`） | 覆盖对齐（`geometry` / `render` / `getopt` / `close` 为 Tauri 侧新增） |
| `watch-win` / `appupdate` 子操作 | — | 各 **2**（`watchWinOps` / `appupdateOps`） | `appupdate.check` 由垫片拦截改走 `app_update_check` 命令 |
| 菜单 | `buildMenu()` 顶层 6 组 | `menu.rs` 顶层 6 组（2026-12-17 菜单 V2 起：小丑鱼/播放/任务/外观/高级/关于，与设置七类对齐） | 旧版曾逐项对齐 Swift 原版；V2 按用户选定重排（原「频道」「显示」并入 播放/外观，「录制与预约」「智能」改名 任务/高级）；「编辑」组按用户要求 12-13 删除，⌘C/V/X/A 由 `hotkeys.rs` 转发 |
| ⌘ 快捷键 | `cmdKeys` 19 条 | `hotkeys.rs` `CMD_KEYS` 19 条 + 裸键 19 条 | 逐字照搬，注释自述一致 |
| 自更新闸门 | 版本比较 → `.sha256` → `ditto` → **`codesign --verify`** → swap | 版本比较 → `.sha256` → `ditto` → **`verify_signature`（`codesign --verify --deep --strict`）** → swap | ✅ 已对齐（12-16 补） |
| 渲染 | GPU（OpenGL 离屏 FBO） | `mpv/gl.rs`（296 行，12-14 落地）+ 软件回退（`sws-scaler` + `lavfi`） | 已闭环 |
| 平台 | macOS | macOS-only（Tauri 壳）；Windows 壳已删 | 见 §3 R2 |

---

## 2. 已闭环项逐条证据（别再重做）

| # | 原审计项（12-13） | 当前证据 | 状态 |
|---|---|---|---|
| 1 | 画中画未实现但提示成功（P0） | `bridge.rs` `"pip" => pip_set(...)`（12-14，第二 WebviewWindow 承载播放视图） | ✅ |
| 2 | 一起看会议窗未迁（P0） | `bridge.rs` `"watch-win" => watch_win(...)`（12-14，加载 `meeting.html` 第二窗口，open 幂等 + 几何记忆） | ✅ |
| 3 | 键盘兜底整层缺失（P0） | `hotkeys.rs`（12-13）：进程内 NSEvent 拦截，19 条 ⌘ 表 + 裸键 + ⌘C/V/X/A 转发 `copy:/paste:/cut:/selectAll:` | ✅ |
| 4 | 台标叠加未迁（P1） | 改由网页 DOM 叠加层 `web/js/11-overlay.js` 实现；原生 `logo` op 保留为明确报错 | ✅（换实现，非缺失） |
| 5 | 连续换台越换越慢（P1） | 原审计页自述已修；本轮未复测（无真机播流环境） | ⏸ 未回归 |
| 6 | 画质增强三档不生效（P1） | GPU 路径 `mpv/gl.rs`（12-14）；软件回退走 `mpv/ffi.rs` 的 `sws-scaler` + `lavfi=[deband,…,unsharp]` | ✅ |
| 7 | 窗口位置/大小不记忆（P1） | `hotkeys.rs::install_frame_autosave` → `setFrameAutosaveName("NemoMainWindow")` | ✅ |
| 8 | 红绿灯位置未对齐（P1） | `mpv/view.rs::lower_traffic_lights(ns, 12.0)`，`main.rs` 启动与退出全屏后调用（12-14） | ✅（迁移文档 §5/§8 滞后，本轮已改） |
| 9 | 多余的「窗口」菜单（P2） | `menu.rs` 顶层恰为 6 组；注释记录了这次教训 | ✅ |
| 10 | 录制选 mp4 实际落 `.ts`（P2） | `recording.rs` 录完按 `format` 触发 `remux_async`（`remux.rs`，12-14） | ✅ |
| 11 | Info.plist 缺麦克风/摄像头用途声明（P2） | `src-tauri/Info.plist` 已含 `NSMicrophoneUsageDescription` / `NSCameraUsageDescription`；`package-macos.sh` 有校验 | ✅ |
| 12 | ⌘V 粘贴可能失效（P2） | `hotkeys.rs` 把 ⌘C/V/X/A 转成 `sendAction:to:from:` 标准动作（编辑菜单按用户要求删除后的等价实现） | ✅ |
| — | 央视频中继未迁（§8 已关闭清单） | `src-tauri/src/relay/`（`ysp.rs` 1524 行等） | ✅ |
| — | 全屏 | 改走 `window-fs` 桥，`mpv fullscreen` 明确报错防误用 | ✅ |
| 13 | `rec-cancel` 无桥分支（12-16 实测，排队任务点取消报 unknown action） | `f573f0b` 补分支；`bridge-actions.json` 收入 `rec-cancel`；`bridge-contract.test.js` 守住 | ✅ |
| 14 | 旧 Windows WebView2 桥残留（`WIN_BRIDGE` / `winPost` / 探针） | `f70c3cc` 清理；`de692ac` 删 `windows-app/` 与 `windows-build.yml` | ✅ |
| 15 | 裸 `localStorage` 键散在业务文件 | `1ec3895` 归位 `STORE_KEYS` + `storage-contract.test.js` 静态闸门 | ✅ |
| 16 | `state` 字段声明不全、跨层直写 | `55a299c` 补齐字段声明并清直写，`stateW` 成真闸门（`state-contract.test.js`） | ✅ |
| 17 | 桥 action 清单无单一真值、加删易漂移 | `cd87750` 建 `docs/bridge-actions.json` + `bridge-contract.test.js` 三方比对（清单 ↔ `bridge.rs` ↔ JS 调用点） | ✅ |
| 18 | `updater.rs` 缺 `codesign --verify` 签名闸门（原 §3 R1） | `updater.rs::verify_signature`：解包后、换包前跑 `/usr/bin/codesign --verify --deep --strict <new.app>`，失败取 stderr 末行拼进错误、`remove_dir_all` 临时目录后拒装；`cargo check` 通过、`cargo test updater` 5/5 | ✅ |

---

## 3. 仍未闭环（按优先级）

*（R1 已于 12-16 闭环：见 §2 #18，不再列为未闭环项。）*

### R2 · 平台边界：Windows 支持已整体移除（`04558ec`，2026-12-16 拍板），非 macOS 编译桩补齐

| 项 | 内容 |
|---|---|
| 远端决定 | `04558ec`「删除 Windows 端支持与全部 Windows 专属代码（不再支持 Windows）」：`tauri.yml` matrix 去掉 `windows-latest`（只跑 `macos-14`）；删 `main.rs` 的 `windows_subsystem`、`recording.rs` 的 `explorer`/`xdg-open` 分支、`updater.rs` 的 `certutil` 分支、`bundle.icon` 的 `icon.ico` 与 11 个 Windows 图标、`pw-launch.js` win32 Chrome 分支；README / 手册 §2.3 / TC-REL-08 等统一为「Windows 已停止支持，最后版本 v1.9.7，不再恢复」。**「Windows 端 Tauri 壳迁移」不再是待办** |
| 本轮修复（原针对 `tauri-check` windows-latest 的 4 个编译错误） | ① `recording.rs`：转封装仅 macOS 有（`remux.rs` 整文件 `cfg(macos)`、走 AVFoundation），非 macOS 下 `#[cfg(not(target_os = "macos"))]` 分支如实报错、任务标 `done` 并保留 `.ts`；② `mpv/view.rs`：补非 macOS `apply_geometry(..) -> bool`（恒 `false`）与 `split_host_and_webview(..) -> (null, null)` 桩，与既有 `fit_host`/`set_pixels`/`reattach` 桩同模式；③ `main.rs`：画中画窗口被外部销毁后的「视图挂回主窗口」分支整块 `#[cfg(target_os = "macos")]`（`ns_window()` 为 macOS 专有 API），`emit("pip", false)` 留在块外 |
| 保留理由 | rebase 到 `04558ec` 后 CI 已不再跑 windows-latest（历史失败 run `49728769813` / `49717314589` 随 matrix 移除自然消失），但这 3 处改动不依赖 CI、不改变 macOS 行为（`cargo check` macOS 通过 3.2s），且让 `cfg(not(macos))` 桩与仓内其余同类桩保持完整 —— 属防御性一致，不是新能力 |
| 验证 | `cargo check --manifest-path src-tauri/Cargo.toml`（macOS）通过；Windows 目标本地交叉 check 因 crates 下载过慢（约 26 KB/s）未跑完，未作 CI 要求（matrix 已移除） |

### R3 · P2 · 测试资产：视觉基线过期（✅ 已重采，并经干净 HEAD worktree 复核一致）

| 项 | 内容 |
|---|---|
| 原问题 | `tools/test/fixtures/face-style-*.json` 停在 12-12/13（`rail` 12-12 00:43、`now` 12-13 01:53、`stage` 12-13 01:45、`drawers` 12-12 21:47、`chrome` 12-12 00:43），而界面在 12-13～12-15 持续改版（改名、Dock 图标、图标格、台标规格、外观等），本地 `run-web.sh` 7 项 FAIL |
| 本轮处置 | 13:34 对 5 面执行 `--write` 重采并提交（`a7d878c`）；rail/now/stage/chrome 四面此后一直 `FACE-STYLE: OK` |
| `drawers` 复核 | 重采后本机工作区 `drawers` 失配：工作区存在**非本轮**的未提交「主设置界面原型」（`web/js/17-settings-ui.js`、`web-next/src/theme/theme.css`、`web/vendor/b-theme.css`，设置由模态改为右侧视图）。为区分「基线过期」与「工作区脏」：用 `git worktree add --detach /tmp/kt-head-check a7d878c` 取干净 HEAD，静态服务其 `web/`，`node tools/smoke/face-style.js --face drawers http://127.0.0.1:39201` → 10 个视形 **0 处差异**，`FACE-STYLE(drawers): OK`。结论：**基线对 HEAD 一致** |
| 待办（非本轮可闭环） | 那 3 个未提交文件落库后，执行一次 `node tools/smoke/face-style.js --face drawers --write` 并连同其业务改动一起提交（否则该改动合入后 drawers 面会红） |

### R4 · P2 · 测试资产：`tools/smoke/stage.js` 断言落后于界面（✅ 已修）

| 项 | 内容 |
|---|---|
| 失败 4 条 | ① 画面区子节点数：断言 10 个，实际 11（新增 `muteBadge`）② 子节点顺序断言未含新增项 ③ 首屏浮层断言「三块齐全（ico/title/sub）」，实际多出 `ov-keys` / `ov-keys-hint`（快捷键提示，`web-next/src/components/Screen.vue`）④ 控制条按钮断言 36×36，实际 40×40（`theme.css` 的尺寸调整） |
| 性质 | 界面有意改版 → 测试未同步；**不是产品 bug** |
| CI 证据 | run `49717314648`（c729fee，12-16 12:19）`STAGE: FAIL`；run `49717003390`（a4dbe74）同样 FAIL；`smoke-web` 末行 `RUN-WEB: FAIL（2 项）`（即 stage.js + rail-manage.js） |
| 本轮处置 | 更新 4 条断言：子节点 11 + 顺序末尾补 `muteBadge`；浮层 5 块 `['ov-ico','ov-title','ov-sub','ov-keys','ov-keys-hint']`；控制条点击区 40×40（图标 24）。实测 `STAGE: OK` |

### R5 · P2 · 测试资产：`tools/smoke/rail-manage.js` 等待启动遮罩的方式脆弱（✅ 已修）

| 项 | 内容 |
|---|---|
| 证据 | 脚本打开页面后固定 `await sleep(1600)`，随后按 `document.elementFromPoint(...)` 的坐标拖拽 `.rail-resizer`。实测（headless Chrome，带 `nemo-auth-ok` cookie）：1600ms 时 `#boot` 仍为 `display:flex; opacity:1` 且遮住热区（`elementFromPoint` 返回 `#boot`），约 3s 后才露出 `railResizer`；拖拽事件全打在 `#boot` 上 → 5 条拖拽断言失败（宽度不变/存储 `undefined`） |
| 性质 | 测试脆弱（硬编码 sleep），**不是拖拽功能回归**：在 3.4s 后同一拖拽可正常改宽（临时复现脚本已验证；本机实测；未写入仓库） |
| CI 证据 | run `49717314648`：`RAIL-MANAGE: FAIL（5 条）`（同 R4，CI 机器上也复现） |
| 本轮处置 | 新增 `waitBootGone(page)`：`page.waitForFunction(() => !document.getElementById('boot'))` 上限 5s + 120ms 落定；`goto` 与 `reload` 两处 `sleep(1600)` 均替换。实测 `RAIL-MANAGE: OK` |

### R6 · P3 · 测试资产：`tools/smoke/topbar-style-app.js` 指向已退役的 Swift 壳（✅ 远端 `763a43e` 已随 `mac-app/` 退役删除）

| 项 | 内容 |
|---|---|
| 原问题 | 默认 App 路径 `mac-app/build/小丑鱼.app`、依赖 `IPTV_BRIDGE_TEST` + `IPTV_EVAL`（Tauri 壳无此注入开关），v2.0.0 起无法运行；`docs/validation-map.md` §2.6e 仍把它列为真机复核命令 |
| 本轮处置 | 本地曾改为「文件头标注 Swift-only + `validation-map.md` 指向 `tauri-shell.sh`」；rebase 时发现远端 `763a43e` 退役 `mac-app/` 并已删除 `tools/smoke/topbar-style-app.js`、同步改写 `validation-map.md` §2.6e（真机统一走 `tauri-shell.sh`）——**采纳远端删除**，本地该文件的标注不再保留 |

### R7 · P3 · 19 条 `#[ignore]` Rust 测试（✅ 已写入发版清单）

`cargo test` 默认不跑，分布在：`bridge.rs`×1（真开外部播放器）、`mpv/ffi.rs`×10（需 libmpv / 本地视频 / 联网流 / .ts）、`relay/ysp.rs`×6（联网）、`remux.rs`×1（.ts）。属设计内（需手工环境/网络），不是缺陷。

| 本轮处置 | `docs/nemo-test-cases.md` 新增 **TC-REL-09**（发版段 8→9 条，总计 141→142，P2 29→30）：「有网络时手动跑 `cargo test --manifest-path src-tauri/Cargo.toml -- --ignored`，19 条逐条记录通过/失败」；`AGENTS.md` 工具链一节补命令与条数说明 |

---

## 4. 源码内过时注释（✅ 5 处已全部修正）

| 位置 | 原文案（过时） | 已改为 |
|---|---|---|
| `src-tauri/src/bridge.rs:7` | 「网页层 38 个 js 文件一行都不用改」 | 「42 个 js 文件」 |
| `src-tauri/src/bridge.rs:534` 附近 | `// [ ] 这几条依赖 Swift 独有的窗口/悬浮面板，见迁移文档` | 改写为三条 op（`fullscreen` 按设计报错 / `pip` 12-14 已落地 / `logo` 退役）的去向说明 |
| `src-tauri/src/mpv/mod.rs:8` 头注释表 | `setupGPURenderContext` →「**未迁移**，见下」 | 「`mpv/gl.rs`（2026-12-14 落地；失败自动回退 SW）」 |
| `src-tauri/src/mpv/mod.rs:14-18` | 「GPU 渲染为什么先不迁…画质档位按钮无效」 | 「GPU 渲染（2026-12-14 已落地，原注记已过期）」+ `gl.rs` / `render_loop` 回退 / `ffi.rs` 的 `sws-scaler`+`lavfi` 说明 |
| `web/js/00-tauri-bridge.js:63` | 「其余 24 条都是本地操作」 | 「其余 28 条（清单见 `docs/bridge-actions.json`，顶层共 29 条）」 |

> 均为注释；12-16 曾据 `mpv/mod.rs` 旧头注释差点把「GPU 未迁」写进文档，故本轮一并修掉，避免后来者按错误前提判断。

---

## 5. 本轮已修正的文档/口径（对照 commit）

| 文件 | 改动 |
|---|---|
| `AGENTS.md` | 重写为 Tauri 2 入口：路由表 `src-tauri/`（含新桥 action 必登记 `docs/bridge-actions.json` + 三方比对）；脚本 42 个；验证命令改为 `tools/test/run.sh` / `run-web.sh` / `tauri-shell.sh` / `verify-nemo.mjs`；仓库速览补 `web-next/` `scripts/` `deploy/` 等，删 `windows-app/` 并注明 12-16 移除 |
| `README.md` | 已知限制补「应用内更新只校验版本号 + `.sha256`，不做代码签名校验」；Windows 行统一为「原 C# 壳已于 12-16 移除，Windows 包自 v1.9.7 停发，待 Tauri 2 壳迁移」 |
| `docs/architecture.md` | 脚本数 38→42；GPU 渲染改为已落地（`gl.rs` + SW 回退 + lavfi 等效），并注明 `mpv/mod.rs` 头注释已过时；菜单改为 `tauri::menu` 构建（非「手搓 AppKit」）；桥一段 42 个脚本 |
| `docs/tauri2-capability-map.md` | 原生菜单行改为 `tauri::menu` API 实现 |
| `docs/tauri2-migration.md` | 头注、§4 状态矩阵与计数（改为以 `bridge-actions.json` 为准：29 action / 13 mpvOps / 2 watchWinOps / 2 appupdateOps；清理 `rec-open`/`rec-folder`/`mpv fullscreen`）、§5 红绿灯行、§6 GPU 段、§7 转封装条、§8 未迁移清单（Windows 现状改写为已停发、待 Tauri 壳迁移）、§9 冒烟项数（29 项） |
| `docs/tauri2-parity-audit.html` | 顶部加「12-16 校订」提示条：12 行问题已闭环，余 1 项代码差异 |
| `docs/nemo-user-manual.md` | 覆盖范围、§2.1 Windows 资产行、§2.3 Windows（改为「v2.0.0 起不提供 Windows 版，停发说明 + 待 Tauri 2 迁移」）、§14 数据目录行、排障第 14 条、§16 已知限制 |
| `docs/nemo-test-cases.md` | 单测 110→124、verify PASS 26→27（D3 已转 PASS）、`.changes` 131→132；TC-REL-08 由「Windows 工作流」改为「Windows 停发状态核对」；回归注意第 8 条改「Windows 无新包属预期」 |
| `docs/verify-nemo.mjs` | C6 断言跟随 `1ec3895`：由检查 `const ENDPOINT_STORE` 改为检查 `STORE_KEYS.endpointStore`（`00-store.js` 定义 + `00-config.js` 使用）——修复远端重构后 C6 假红 |
| `docs/nemo-legacy-audit.md` | 本文件 |
| `src-tauri/src/updater.rs` | 新增 `verify_signature`（macOS `codesign --verify --deep --strict`，非 macOS 空操作）；`install` 在解包后、换包前调用，失败清临时目录并拒装 |
| `README.md` / `docs/architecture.md` / `docs/tauri2-migration.md` / `docs/tauri2-parity-audit.html` / `docs/nemo-user-manual.md` | 应用内更新闸门描述由「无签名校验」改为「哈希 → 解包 → `codesign --verify --deep --strict`（12-16 补 `verify_signature`）」 |
| `tools/smoke/stage.js` | R4：4 条断言跟上 12-15 界面（11 子节点含 `muteBadge`、浮层 5 块、控制条 40×40） |
| `tools/smoke/rail-manage.js` | R5：`sleep(1600)` → `waitBootGone(page)` 轮询 `#boot` 摘除（上限 5s） |
| `tools/test/fixtures/face-style-*.json` | R3：5 面重采（`rail` / `now` / `drawers` / `stage` / `chrome`）；`drawers` 需在主设置界面改动落库后再采 |
| `.gitignore` | 加 `node_modules/`（`npm i --no-save playwright-core` 的 L1 临时依赖，仓库自身零 npm 依赖） |
| `src-tauri/src/recording.rs` | R2：非 macOS 下不走 `crate::remux`，如实报错并保留 `.ts`（转封装仅 macOS 有 AVFoundation 路线） |
| `src-tauri/src/mpv/view.rs` | R2：补 `#[cfg(not(target_os = "macos"))]` 的 `apply_geometry` / `split_host_and_webview` 桩 |
| `src-tauri/src/main.rs` | R2：画中画「窗口被外部销毁 → 视图挂回主窗口」分支整块 `#[cfg(target_os = "macos")]` |
| `docs/nemo-test-cases.md` | R7：新增 TC-REL-09（`--ignored` 手动跑）；发版段 8→9、合计 141→142（P2 29→30） |
| `AGENTS.md` | 工具链补：`--ignored` 测试命令（19 条，发版前有网补跑） |
| `tools/smoke/topbar-style-app.js`、`docs/validation-map.md` | R6：远端 `763a43e` 已删文件并改写 §2.6e（本地标 Swift-only 的改法被删除取代，rebase 时采纳远端） |
| `src-tauri/src/bridge.rs`、`src-tauri/src/mpv/mod.rs`、`web/js/00-tauri-bridge.js` | §4 五处源码过时注释修正 |

> 远端 `a4dbe74` 已先行提交 `architecture.md` / `ui-contract.md` / `validation-map.md` / `HANDBOOK.html` / `CODEMAP.html` / `README.md` 的校订（本轮沿用其结论，不重复改）。

---

## 6. 实测记录（2026-12-16，基线 `c729fee`）

| 命令 | 结果 |
|---|---|
| `node docs/verify-nemo.mjs` | **PASS 27 · FAIL 0 · SKIP 0**（修 C6 后；装 `playwright-core` 后 D3 由 SKIP 转 PASS） |
| `bash tools/test/run.sh` | **124 例通过 / 0 失败** + 耦合/菜单/图标/桥·state·存储契约闸门全过 |
| `bash tools/smoke/run-web.sh`（修 R4/R5 前） | 22/29 通过，7 项失败：`stage.js`（R4）、`rail-manage.js`（R5）、5 项 `face-style`（R3） |
| `bash tools/smoke/run-web.sh`（修 R4/R5 + 重采基线后） | **28/29 通过**：`STAGE: OK`、`RAIL-MANAGE: OK`、`rail/now/stage/chrome` 四面 `FACE-STYLE: OK`；`drawers` 因 13:39–13:40 并发的「主设置界面」未提交改动而 FAIL（非本轮改动所致，待其落库后重采） |
| `cargo check --manifest-path src-tauri/Cargo.toml` | 通过（40.5s，改动 `updater.rs` 后） |
| `cargo test --manifest-path src-tauri/Cargo.toml updater` | **5 passed / 0 failed**（75 filtered out） |
| GitHub Actions `smoke-web` | `49717314648`（c729fee）failure：`STAGE: FAIL` + `RAIL-MANAGE: FAIL（5 条）` → `RUN-WEB: FAIL（2 项）`；`49717003390`（a4dbe74）同样 failure。即 CI 红 = R4 + R5，非产品 bug |
| GitHub Actions `smoke-web` 复验 | `49728769974`（a7d878c）→ **success**（修复生效，CI 转绿） |
| GitHub Actions `tauri-check` | `49728769813`（a7d878c）→ cancelled：`windows-latest` failure（4 个 Windows 编译错误，R2）、`macos-14`/`bundle` 1s 内 cancelled；本轮修 R2 后待下一次 CI 复验 |
| `cargo check`（macOS，R2 改动后） | 通过（3.2s） |
| `cargo check --target x86_64-pc-windows-msvc --all-targets` | 未跑完：`rustup target add` 成功，但 windows 依赖 crates 下载经代理约 26 KB/s，数分钟无进展后放弃；rebase 后 CI matrix 已去 windows-latest，不再作为闸门 |
| `bash tools/test/run.sh`（clean worktree @ `56f7a83`） | **128 passed / 0 failed**（`e7d56e8` 新增 4 条 B 版 vendor 指纹用例）；主工作区跑会有 2 条失败，原因仅在工作区未提交的 `web/vendor/b-theme.css` 原型改动与指纹清单不一致 |
| `node docs/verify-nemo.mjs`（clean worktree @ `56f7a83`） | **PASS 26 · FAIL 0 · SKIP 1**（worktree 无 `node_modules` → D3 SKIP；主工作区装了 `playwright-core` 时 D3 为 PASS → PASS 27） |
| GitHub Actions `smoke-web`（rebased 后） | `49734670346`（56f7a83）→ **success**；此前 `763a43e` / `e7d56e8` 亦 success |
| GitHub Actions `tauri-check`（rebased 后） | `49734670376`（56f7a83）→ **cancelled**：`cargo check + test (macos-14)` 与 `bundle` 两个 job 在创建后 1 秒内被 cancelled、0 个 step 执行；`49734089728`（04558ec）同样形态。属账号/平台侧 macOS runner 问题（配额或调度），非代码失败——本轮本机 `cargo check`（macOS）通过 |
| `face-style --face drawers`（干净 HEAD worktree `a7d878c`） | **OK**：10 个视形（light/dark × settings/notify/ai/epggrid/watch）0 差异 |
| GitHub Actions `tauri-check` 取消原因定位（2026-12-17） | 全部 30 次运行 `cancelled` 的根因：`runs-on: macos-14` 标签已不可调度——job 创建后 1 秒内 cancelled、`runner_name` 为空、0 个 step；同仓库 `release.yml` / `smoke-web.yml` 用 `macos-15` 正常。另 `cargo test --lib --bins` 对纯 bin crate 会报 no library targets。修复：两 job 改 `macos-15`、`cargo test` 原样、补 `workflow_dispatch` |

### 附：工作区临时状态说明
- `node_modules/`（`playwright-core`，14MB）保留，`.gitignore` 已加 `node_modules/`；删除后 `D3` 回到 SKIP（`rm -rf node_modules`）。
- **并发改动提醒（截至本次收尾仍在工作区、未提交、未纳入提交）**：`web/js/17-settings-ui.js`、`web-next/src/theme/theme.css`、`web/vendor/b-theme.css` 的「主设置界面」原型改动（`body.settings-view`，把设置从模态改为右侧视图），非本轮所写；它改变了 settings 抽屉的计算样式，故其落库时须同时重采 `face-style-drawers.json`（`node tools/smoke/face-style.js --face drawers --write`）。
- **rebase 记录**：推送 `bbb9eee` 被拒，远端新合入 `763a43e`（退役 `mac-app/` 并删 `topbar-style-app.js` 等）、`e7d56e8`（vendor 指纹清单）、`04558ec`（删除 Windows 支持）；本轮 `git rebase origin/main` 后解决冲突（`docs/nemo-test-cases.md` 取远端 TC-REL-08 + 本地 TC-REL-09；`docs/validation-map.md` 取远端；`topbar-style-app.js` 取删除），并按远端结论改写 §0 / R2 / R6。
- 本机现在多了两个 Rust 目标相关产物：`~/.rustup` 下 `x86_64-pc-windows-msvc` 标准库、`src-tauri/target/x86_64-pc-windows-msvc/` 未完成构建产物（如要清理：`rustup target remove x86_64-pc-windows-msvc` + 删对应 target 子目录）。
