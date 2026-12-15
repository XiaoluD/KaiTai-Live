---
area: player
type: fix
since: v1.9.12
---

双击顶栏最大化 / 还原时，界面和视频画面现在同步缩放，不再出现"界面先到位、视频停一下再跳过去"。

- 最大化 / 还原改为应用自己逐帧驱动（约 300ms 缓入缓出），每一步窗口尺寸变化都同时带动网页界面与视频画面；
- 与鼠标拖动边框缩放走同一套同步机制，手感一致；
- 还原时会回到最大化之前的窗口大小与位置。

---

## 开发记录：为什么双击最大化时界面和视频不同步（2026-12-15）

### 根因（实测证据）

问题只在**双击顶栏**时出现；同一条路径的鼠标拖边框同步（上一轮已修好并验收）。
差异在于触发源：

- Tauri 内置 `drag.js` 在 Mac 上收到 `mouseup` 且 `detail === 2`、光标未动、命中
  `data-tauri-drag-region` 时，调 `plugin:window|internal_toggle_maximize`
  → tao `set_maximized_async` → `NSWindow.zoom:`（系统动画）。
- 用 `CGWindowListCopyWindowInfo` 8ms 轮询 + 60fps 录屏 + 应用日志（`tick.log`）对时：
  系统 zoom 动画约 **270~280ms、18 步**（本机 1440×900@(135,64) ↔ 1710×997@(0,39)），
  **整段动画期间 `windowDidResize` / Tauri `Resized` 一条都不发**，动画最后一帧才补一条
  最终尺寸（日志里整段只有一次 `[resize] 呈现同步 开`，时间戳 ≈ 动画终点）。
- 视频视图（mpv 子视图）的 `autoresizingMask` 是关掉的、几何全靠 `Resized` 驱动
  （见 `docs/architecture.md` 视频几何模块）→ 整段动画停在旧 frame 不动，动画结束
  才按新尺寸「啪」跳到终点；而 WKWebView 作为系统管理的图层会跟着窗口动画逐帧重排。
  ⇒ 眼睛看到的就是「界面动作正常，视频先往左下走、然后才放大」。

### 修复：换掉触发源，不动同步链路

同步链路本身（`Resized` → `web_stretch` 呈现同步 + `mpv` 几何按同一份已提交坐标系落地）
上一轮已经验收，这次不碰它，只把**驱动窗口变化的方式**从「系统 zoom 动画」换成
「应用自己逐帧改 frame」：

| 文件 | 改动 |
|---|---|
| `web/js/00-tauri-bridge.js` | 捕获阶段（window，早于 drag.js 挂在 document 冒泡阶段的 mouseup）截下双击，`preventDefault + stopImmediatePropagation`，调 `win_zoom_toggle`；失败再退回内置 `internal_toggle_maximize`。只认 Mac / 左键 / `detail===2` / 光标未动 / 命中拖动区；单击拖动（`start_dragging`）不拦。沙箱没有 `addEventListener` 时整段跳过（契约测试不回归） |
| `src-tauri/src/win_zoom.rs`（新） | `win_zoom_toggle`：主线程上记当前 frame、取窗口所在屏 `visibleFrame`，判定目标（当前 ≈ 可见区则还原到 prefs 里 `zoomStdFrame` 记录的标准 frame，否则最大化到 `visibleFrame` 并先存标准 frame）。后台线程 60fps（16ms 绝对时刻表）、300ms smoothstep，每步 `run_on_main_thread → setFrame:display:YES`，最后一步吃精确 target。每步都是真实小 resize → 每步发 `Resized` |
| `src-tauri/src/mpv/view.rs` | `sys` 增 `msg_rect_bool`（`setFrame:display:`）与 `msg_2f`（`setFrameOrigin:`，给画中画右上角用） |
| `src-tauri/permissions/app.toml` + `capabilities/default.json` | 登记 `allow-win-zoom-toggle`（Tauri 2 ACL 默认拒绝自定义命令） |

状态判定与边界：

- 不走 tao 的 `set_maximized`，tao 的 `is_maximized` 标志不翻；全仓 grep 过没有别处依赖它。
  当前是否最大化 = 当场比较 frame 与 `visibleFrame`（容差 1.5pt），所以先点过系统绿灯再双击
  也能正确「还原」。
- 标准 frame 存 prefs（`zoomStdFrame`，Cocoa 坐标，左下原点），用户把窗口拖到别的尺寸后
  双击最大化、再双击还原会回到那个尺寸；记录来自另一块屏/已拔掉的屏时夹回当前可见区。
- 全屏（`styleMask & 1<<14`）不接；动画进行中再触发被 `ANIMATING` 忽略；最后一步投递失败
  也会放锁。

### 验证

- **日志**：双击后 `[zoom] 逐帧动画 最大化 → 屏幕可见区（1440×900@(135,148) → 1710×997@(0,76)，300ms）`，
  随后每帧 `[resize] 呈现同步 开` + 连续的 `[geom] … 已提交 C（拉伸换算） → 落地（窗口缩放）`，
  已提交尺寸逐帧推进，停下后 `呈现同步 关（已对齐）`。
- **60fps 录屏逐帧**（还原 1710×997 → 1440×900，141 帧）：动画 16 帧内舞台（视频容器）左缘相对
  窗口左缘恒为 **295px**（最快两帧因运动模糊测出 284~291，偏差 ≈ 单帧位移的一半）、舞台顶缘
  相对窗口顶缘恒为 **50±1px**；窗口左缘 0→135、顶缘 40→64 与舞台同向单调推进，无滞后帧。
- **窗口坐标**：`CGWindowList` 终态 1710×997@(0,39) ↔ 1440×900@(135,64)，与设计一致。
- **回归**：真实鼠标拖右边框（`CGEvent` 拖拽 1440→1285）仍同步、走同一条链路；最大化→还原
  多轮往返正常；动画中重复双击被忽略；还原回到最大化前的实际尺寸（1285×900）。
- **单测**：`win_zoom.rs` 4 条（smoothstep 端点/中点、容差四边、夹回可见区、默认 1440×900 居中）；
  `tools/test/tauri-bridge.test.js` 全部恢复通过。

### 回退

`git revert <本次提交>` 即恢复为双击走系统 zoom（视频不同步的老行为），无数据/配置迁移。
