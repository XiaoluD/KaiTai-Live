# 摸鱼台 KaiTai-Live · 代码层遗留系统梳理（v2.0.0）

> 审计日期：2026-12-16　基线：`c729fee`（origin/main，12:19）　对象：`src-tauri/`（Rust，13,552 行）对照 `mac-app/`（Swift 旧壳，5,534 行）
> 方法：源码对照 + 集合对账 + 实测（`docs/verify-kaitai-live.mjs`、`tools/test/run.sh`、`tools/smoke/run-web.sh`、`gh run view`）
> 局限：本轮**未跑** `cargo check` / `cargo test`（本机 Rust 工具链在 `~/.cargo/bin`，不在默认 PATH）；未做真机录播/自更新换包复测。

## 0. 结论

| 结论 | 说明 |
|---|---|
| macOS 壳功能对等**基本闭环** | 2026-12-13 对等审计的 12 行问题（3×P0 / 5×P1 / 4×P2）逐条核验均有落地实现（换台慢按原审计自述已修，本轮未回归）；`tauri2-migration.md` §8 原 2 项中「红绿灯下移」12-14 已做（文档滞后，本轮已校订），只剩「Windows 端 Tauri 壳 mpv 视图」 |
| 代码层实质遗留 **已清零** | 原先唯一实质项（`updater.rs` 比 Swift 版少一道 `codesign --verify` 签名完整性闸门）已于 12-16 补上 `verify_signature`（与 Swift 同参，解包后换包前执行，失败清临时目录并拒装）。其余只剩测试资产类（R3–R7）与平台边界（R2） |
| 平台边界（已从「待决策」变为「已决定」） | 原 `windows-app/`（C# WinForms 壳）与 `windows-build.yml` 已于 12-16 整目录移除（`de692ac`），Windows 包自 v1.9.7 停发；Tauri 壳本身仍 macOS-only（大量 `cfg(target_os = "macos")`），Windows 端待 Tauri 壳迁移（mpv 视图 + 打包）后恢复 |
| 契约漂移这一类**已被闸门锁死** | 12-16 远端 7 个提交把三处长期靠人记的契约变成静态测试：桥 action（`docs/bridge-actions.json` 三方比对）、`state` 写入口（`stateW`）、localStorage 键（`STORE_KEYS`） |
| 测试资产 3 处过期/脆弱（非产品 bug）**均已处置** | ① `stage.js` 4 条断言没跟上界面改版（R4）→ 已改，`STAGE: OK` ② `rail-manage.js` 固定 `sleep(1600ms)` 打 `#boot`（R5）→ 改轮询 `#boot` 摘除，`RAIL-MANAGE: OK` ③ 5 项视觉快照基线停在 12-12/13（R3）→ 已重采，4 面通过；`drawers` 面在重采窗口内（13:39–13:40）工作区出现了**非本轮**的未提交改动「主设置界面原型」（`web/js/17-settings-ui.js` / `theme.css` / `b-theme.css`，设置由模态改为视图），导致该面再次失配，待该改动落库后需重采 |
| 注释/文档漂移 | 源码过时注释 5 处（§4，未动代码）；文档若干处（本轮已修，见 §5） |

**不要重做的清单**（已闭环，见 §2）：画中画、一起看会议窗、键盘兜底、台标叠加、画质档位/GPU 渲染、窗口记忆、红绿灯、菜单结构、录制 mp4 转封装、Info.plist 隐私声明、⌘V 粘贴、全屏走 `window-fs`、`rec-cancel` 分支、旧壳桥动作清理、桥/state/存储三条契约测试。

---

## 1. 审计口径与集合对账

| 维度 | Swift 旧壳（mac-app） | Tauri 2 壳（src-tauri） | 结论 |
|---|---|---|---|
| 顶层桥 action | ~27 | **29**（`docs/bridge-actions.json` 为唯一真值；`bridge.rs` match 分支由 `tools/test/bridge-contract.test.js` 三方比对锁死） | 网页发出的 action 在 Rust 侧均有分支，无「点了没反应」的静默空壳；`fullscreen` / `logo` 保留为**明确报错**（分别改用 `window-fs` 与网页层叠加）；旧壳 `rec-open` / `rec-folder` / `mpv fullscreen` 已清（`c729fee`） |
| `mpv` 子操作 | 10 | **13**（清单 `mpvOps`） | 覆盖对齐（`geometry` / `render` / `getopt` / `close` 为 Tauri 侧新增） |
| `watch-win` / `appupdate` 子操作 | — | 各 **2**（`watchWinOps` / `appupdateOps`） | `appupdate.check` 由垫片拦截改走 `app_update_check` 命令 |
| 菜单 | `buildMenu()` 顶层 6 组 | `menu.rs` 顶层 6 组（摸鱼台/播放/频道/显示/高级/关于） | 逐项对齐；「编辑」组按用户要求 12-13 删除，⌘C/V/X/A 由 `hotkeys.rs` 转发 |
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
| 7 | 窗口位置/大小不记忆（P1） | `hotkeys.rs::install_frame_autosave` → `setFrameAutosaveName("KaiTaiMainWindow")` | ✅ |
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

### R2 · 平台边界：Windows 已停发，Tauri 壳仍 macOS-only（已决策，非缺陷）

| 项 | 内容 |
|---|---|
| 证据 | 整文件 `#![cfg(target_os = "macos")]`：`hotkeys.rs` / `dock.rs` / `mpv/gl.rs` / `remux.rs` / `win_zoom.rs`；`main.rs` / `bridge.rs` / `mpv/view.rs` / `mpv/mod.rs` / `updater.rs` / `recording.rs` 大量 macos 分支。`.github/workflows/tauri.yml` 在 `windows-latest` 只跑 `cargo check` / `cargo test` / `clippy`，不打包 |
| Windows 现状 | `de692ac` 已删 `windows-app/`（C# WinForms 壳）与 `windows-build.yml`；README / 用户手册 §2.3 统一为「v2.0.0 起不提供 Windows 版，Windows 包自 v1.9.7 停发，待 Tauri 2 壳迁移（mpv 视图 + 打包）后恢复」 |
| 影响 | 无代码缺陷；剩余是「未来工作」：Windows 端 mpv 视图需走 HWND 子窗口（不能照搬 NSView），且 5 个 macOS-only 模块要拆平台分支 |
| 备注 | `tauri2-migration.md` §8 的「Windows 端 mpv 视图」即指此，不阻塞 v2.0.0 |

### R3 · P2 · 测试资产：视觉基线过期（已重采 4/5，drawers 待并发改动落库后再采）

| 项 | 内容 |
|---|---|
| 证据 | `tools/test/fixtures/face-style-*.json` 停在 12-12/13（`rail` 12-12 00:43、`now` 12-13 01:53、`stage` 12-13 01:45、`drawers` 12-12 21:47、`chrome` 12-12 00:43），而界面在 12-13～12-15 持续改版（改名、Dock 图标、图标格、台标规格、外观等） |
| 实测 | `bash tools/smoke/run-web.sh` → 7 项 FAIL：`face-style --face rail/now/drawers/stage/chrome`（如 `button.chan` 高 53→58、`img`→`img.wide`、`playbar` 结构变化）+ `stage.js`（见 R4）+ `rail-manage.js`（见 R5） |
| 影响 | 本地默认命令必红；CI `smoke-web.yml` 用 `SMOKE_VISUAL=0` 跳过 5 项视觉快照，不阻塞 CI，但基线已失去回归价值 |
| 本轮处置 | 13:34 对 5 面执行 `--write` 重采并逐面比对通过；随后 `run-web.sh` 中 `drawers` 失配——查明 13:39–13:40 工作区出现未提交的「主设置界面」改动（`17-settings-ui.js` 加 `body.settings-view`，设置从模态改为右侧视图）。该改动非本轮所写、未提交，故 `drawers` 基线目前对应 HEAD 界面；**待该改动落库后再执行一次 `--face drawers --write`** |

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
| 证据 | 脚本打开页面后固定 `await sleep(1600)`，随后按 `document.elementFromPoint(...)` 的坐标拖拽 `.rail-resizer`。实测（headless Chrome，带 `kaitai-auth-ok` cookie）：1600ms 时 `#boot` 仍为 `display:flex; opacity:1` 且遮住热区（`elementFromPoint` 返回 `#boot`），约 3s 后才露出 `railResizer`；拖拽事件全打在 `#boot` 上 → 5 条拖拽断言失败（宽度不变/存储 `undefined`） |
| 性质 | 测试脆弱（硬编码 sleep），**不是拖拽功能回归**：在 3.4s 后同一拖拽可正常改宽（临时复现脚本已验证；本机实测；未写入仓库） |
| CI 证据 | run `49717314648`：`RAIL-MANAGE: FAIL（5 条）`（同 R4，CI 机器上也复现） |
| 本轮处置 | 新增 `waitBootGone(page)`：`page.waitForFunction(() => !document.getElementById('boot'))` 上限 5s + 120ms 落定；`goto` 与 `reload` 两处 `sleep(1600)` 均替换。实测 `RAIL-MANAGE: OK` |

### R6 · P3 · 测试资产：`tools/smoke/topbar-style-app.js` 仍指向已退役的 Swift 壳

| 项 | 内容 |
|---|---|
| 证据 | 默认 App 路径 `mac-app/build/摸鱼台.app`，提示语 `先跑 APP_VERSION=9.9.9 ./mac-app/build.sh`；依赖 `IPTV_BRIDGE_TEST` + `IPTV_EVAL`（Tauri 壳无此注入开关） |
| 影响 | v2.0.0 起无法运行；`docs/validation-map.md` 仍把它列为「真机（WKWebView）复核」命令 |
| 建议改动 | 归档/删除，或标注「仅适用于 Swift 旧壳」；`validation-map.md` 对应行改指向 `tools/smoke/tauri-shell.sh`（本轮未动此文件，留作待办） |

### R7 · P3 · 19 条 `#[ignore]` Rust 测试（需手动环境）

`cargo test` 默认不跑，分布在：`bridge.rs`×1（真开外部播放器）、`mpv/ffi.rs`×10（需 libmpv / 本地视频 / 联网流 / .ts）、`relay/ysp.rs`×6（联网）、`remux.rs`×1（.ts）。属设计内（需手工环境/网络），不是缺陷；建议在发版清单里列一条「有网络时手动跑 `cargo test -- --ignored`」。

---

## 4. 源码内过时注释（未动代码，仅列出）

| 位置 | 现文案 | 实际 |
|---|---|---|
| `src-tauri/src/bridge.rs:7` | 「网页层 38 个 js 文件一行都不用改」 | 现 42 个 |
| `src-tauri/src/bridge.rs:528` 附近 | `// [ ] 这几条依赖 Swift 独有的窗口/悬浮面板，见迁移文档` | 其下 `fullscreen` 按设计报错、`pip` 已做（标 `[✓]`）、`logo` 已退役——总注记已过时 |
| `src-tauri/src/mpv/mod.rs:8-22` 头注释 | 表格与正文写「GPU 渲染路径 **未迁移**，先把能验证的搬完」 | 12-14 已落地 `mpv/gl.rs`，仅失败时回退 SW（`render_loop` 自动选择） |
| `src-tauri/src/mpv/mod.rs:14` 同段 | 「画质档位按钮无效」的旧说法 | 同上，已由 GPU / lavfi 两条路解决 |
| `web/js/00-tauri-bridge.js:63` | 「其余 24 条都是本地操作」 | 顶层 action 现 29 个，数字口径过期（低风险） |

> 均为注释；改注释不影响行为，但建议随下次功能改动一起顺手修，避免后来者按错误前提判断（本轮记忆：12-16 我就曾据 `mpv/mod.rs` 头注释差点把「GPU 未迁」写进 README）。

---

## 5. 本轮已修正的文档/口径（对照 commit）

| 文件 | 改动 |
|---|---|
| `AGENTS.md` | 重写为 Tauri 2 入口：路由表 `src-tauri/`（含新桥 action 必登记 `docs/bridge-actions.json` + 三方比对）；脚本 42 个；验证命令改为 `tools/test/run.sh` / `run-web.sh` / `tauri-shell.sh` / `verify-kaitai-live.mjs`；仓库速览补 `web-next/` `scripts/` `deploy/` 等，删 `windows-app/` 并注明 12-16 移除 |
| `README.md` | 已知限制补「应用内更新只校验版本号 + `.sha256`，不做代码签名校验」；Windows 行统一为「原 C# 壳已于 12-16 移除，Windows 包自 v1.9.7 停发，待 Tauri 2 壳迁移」 |
| `docs/architecture.md` | 脚本数 38→42；GPU 渲染改为已落地（`gl.rs` + SW 回退 + lavfi 等效），并注明 `mpv/mod.rs` 头注释已过时；菜单改为 `tauri::menu` 构建（非「手搓 AppKit」）；桥一段 42 个脚本 |
| `docs/tauri2-capability-map.md` | 原生菜单行改为 `tauri::menu` API 实现 |
| `docs/tauri2-migration.md` | 头注、§4 状态矩阵与计数（改为以 `bridge-actions.json` 为准：29 action / 13 mpvOps / 2 watchWinOps / 2 appupdateOps；清理 `rec-open`/`rec-folder`/`mpv fullscreen`）、§5 红绿灯行、§6 GPU 段、§7 转封装条、§8 未迁移清单（Windows 现状改写为已停发、待 Tauri 壳迁移）、§9 冒烟项数（29 项） |
| `docs/tauri2-parity-audit.html` | 顶部加「12-16 校订」提示条：12 行问题已闭环，余 1 项代码差异 |
| `docs/kaitai-live-user-manual.md` | 覆盖范围、§2.1 Windows 资产行、§2.3 Windows（改为「v2.0.0 起不提供 Windows 版，停发说明 + 待 Tauri 2 迁移」）、§14 数据目录行、排障第 14 条、§16 已知限制 |
| `docs/kaitai-live-test-cases.md` | 单测 110→124、verify PASS 26→27（D3 已转 PASS）、`.changes` 131→132；TC-REL-08 由「Windows 工作流」改为「Windows 停发状态核对」；回归注意第 8 条改「Windows 无新包属预期」 |
| `docs/verify-kaitai-live.mjs` | C6 断言跟随 `1ec3895`：由检查 `const ENDPOINT_STORE` 改为检查 `STORE_KEYS.endpointStore`（`00-store.js` 定义 + `00-config.js` 使用）——修复远端重构后 C6 假红 |
| `docs/kaitai-live-legacy-audit.md` | 本文件 |
| `src-tauri/src/updater.rs` | 新增 `verify_signature`（macOS `codesign --verify --deep --strict`，非 macOS 空操作）；`install` 在解包后、换包前调用，失败清临时目录并拒装 |
| `README.md` / `docs/architecture.md` / `docs/tauri2-migration.md` / `docs/tauri2-parity-audit.html` / `docs/kaitai-live-user-manual.md` | 应用内更新闸门描述由「无签名校验」改为「哈希 → 解包 → `codesign --verify --deep --strict`（12-16 补 `verify_signature`）」 |
| `tools/smoke/stage.js` | R4：4 条断言跟上 12-15 界面（11 子节点含 `muteBadge`、浮层 5 块、控制条 40×40） |
| `tools/smoke/rail-manage.js` | R5：`sleep(1600)` → `waitBootGone(page)` 轮询 `#boot` 摘除（上限 5s） |
| `tools/test/fixtures/face-style-*.json` | R3：5 面重采（`rail` / `now` / `drawers` / `stage` / `chrome`）；`drawers` 需在主设置界面改动落库后再采 |
| `.gitignore` | 加 `node_modules/`（`npm i --no-save playwright-core` 的 L1 临时依赖，仓库自身零 npm 依赖） |

> 远端 `a4dbe74` 已先行提交 `architecture.md` / `ui-contract.md` / `validation-map.md` / `HANDBOOK.html` / `CODEMAP.html` / `README.md` 的校订（本轮沿用其结论，不重复改）。

---

## 6. 实测记录（2026-12-16，基线 `c729fee`）

| 命令 | 结果 |
|---|---|
| `node docs/verify-kaitai-live.mjs` | **PASS 27 · FAIL 0 · SKIP 0**（修 C6 后；装 `playwright-core` 后 D3 由 SKIP 转 PASS） |
| `bash tools/test/run.sh` | **124 例通过 / 0 失败** + 耦合/菜单/图标/桥·state·存储契约闸门全过 |
| `bash tools/smoke/run-web.sh`（修 R4/R5 前） | 22/29 通过，7 项失败：`stage.js`（R4）、`rail-manage.js`（R5）、5 项 `face-style`（R3） |
| `bash tools/smoke/run-web.sh`（修 R4/R5 + 重采基线后） | **28/29 通过**：`STAGE: OK`、`RAIL-MANAGE: OK`、`rail/now/stage/chrome` 四面 `FACE-STYLE: OK`；`drawers` 因 13:39–13:40 并发的「主设置界面」未提交改动而 FAIL（非本轮改动所致，待其落库后重采） |
| `cargo check --manifest-path src-tauri/Cargo.toml` | 通过（40.5s，改动 `updater.rs` 后） |
| `cargo test --manifest-path src-tauri/Cargo.toml updater` | **5 passed / 0 failed**（75 filtered out） |
| GitHub Actions `smoke-web` | `49717314648`（c729fee）failure：`STAGE: FAIL` + `RAIL-MANAGE: FAIL（5 条）` → `RUN-WEB: FAIL（2 项）`；`49717003390`（a4dbe74）同样 failure。即 CI 红 = R4 + R5，非产品 bug |

### 附：工作区临时状态说明
- `node_modules/`（`playwright-core`，14MB）保留，`.gitignore` 已加 `node_modules/`；删除后 `D3` 回到 SKIP（`rm -rf node_modules`）。
- **并发改动提醒**：13:39–13:40 `web/js/17-settings-ui.js`、`web-next/src/theme/theme.css`、`web/vendor/b-theme.css` 出现未提交的「主设置界面」原型改动（`body.settings-view`，把设置从模态改为右侧视图），非本轮所写、未纳入本次提交；它改变了 settings 抽屉的计算样式，故 `face-style-drawers.json` 需在其落库后重采。
