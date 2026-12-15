---
area: player
type: perf
since: v1.9.12
---

拖动窗口缩放时，网页界面和视频画面现在是**同一拍**：不再出现"视频窗口变化快于应用窗口"或黑框先变大。

- 网页层（WKWebView 提交延迟时）和原生视频层统一按「网页已提交的那一版布局」换算，同一次 Resized 回调、同一次 CA 提交上屏；
- 网页新布局一提交，两边同时换成新布局；停下后自动回到实时几何；
- 撤掉了之前的「慢一帧 + 右/上外扩 16pt overscan」；
- 急停开关不变：新建空文件 `/tmp/kt-no-web-stretch`（或设环境变量 `KT_NO_WEB_STRETCH=1`）即回到未补偿行为。

---

## 开发记录：从「补网页层」到「两边同一份已提交坐标系」

### 第一轮（已合入，仍保留）：只补网页层

用户反馈「缩放时下面的黑框先于界面变大、界面收放很死板」。定位为 **stock WebKit 的固有提交延迟**
（[Bug 323132](https://bugs.webkit.org/show_bug.cgi?id=323132) / [PR 72971](https://github.com/WebKit/WebKit/pull/72971)）：
AppKit 同步改窗口与 WKWebView 的 bounds，但 WebContent 进程是**异步**布局并提交远程图层树，
两次提交之间 UI 进程里的 `frame clipping` 还停在旧尺寸（实测落后 2~30pt）→ 新露出的边没有网页像素。

第一轮只在网页层做呈现级拉伸：`clip.transform = scale(V/C)`（V=窗口尺寸，C=已提交页面尺寸），
8ms 观察线程复查，提交追上就复位。黑缝消失了。

> 修正上一版文档的一处误判：真实 wry 透明 webview（`drawsBackground=false`）的图层树里
> **没有 `overhang areas` 兄弟层**（2026-12-15 dump 实证，只有 `frame clipping` 这一层承载页面；
> 独立非透明 WKWebView 才有）。代码里对它保留「有就一起设、没有就跳过」的兼容，不依赖它。

### 第二轮（本次）：为什么还会「视频快于界面」

用户复报：「原生模式，放大缩小，还是应用口和视频窗口动作不同步。**视频窗口变化快于应用窗口**」。

把两边的坐标系摆出来就清楚了：

| | 拖动中某一帧实际用的尺寸 | 视觉结果 |
|---|---|---|
| 网页层（已拉伸） | 旧布局 C 被等比拉到窗口 V：透明洞在 `内缩量 × V/C` | chrome 像快照一样跟着窗口走（有 1~3% 拉伸） |
| 原生视频 | 按**实时窗口 V** 摆：内缩量固定不变（l296 t52 r0 b60） | 60fps 实时清晰、右/下边贴窗口 |

两边用的不是同一个坐标系：拉大的侧栏右缘 = `296×sx`，视频左缘 = `296`；缩放时网页提交一到就跳，
拖动期间边界/位置各走各的。之前给原生加的「慢一帧 + overscan」只是把原生也故意拖慢、补右上两条边，
依然各用各的坐标系 —— 所以用户仍觉得视频跑在前面。

### 本次方案：原生几何也从「已提交页面 C」派生

```text
每次 Resized（主线程、同一轮 runloop、按序两步）
  ① web_stretch::on_window_resized
       V=WKWebView.layer.bounds，C=frame clipping.bounds
       C≠V → clip.transform = scale(V/C)；把 C 写进 PRESENTATION
       C=V → transform 复位 identity；PRESENTATION 清空
  ② player.on_window_resized
       view.apply_geometry(l,t,r,b, …, presentation = presentation_size())
         Some(C) → 内缩量按 (V/C) 换算：l'=l·sx、t'=t·sy、r'=Vw−(Cw−r)·sx、b'=Vh−(Ch−b)·sy，
                   每边再外扩 SEAM=1.5pt 盖亚像素（压在 chrome 下面/窗口外），视频落在被拉伸的洞里
         None    → 实时内缩量（静止态，与改前一致）
       底板铺满宿主，和视频同一个 CATransaction 落地
观察线程 8ms → 主线程 tick_main
   提交追上（C 变了）→ ① 重新设 scale，② 通过 mpv::reapply_presentation 按新 C 重算（同一 CA 提交）
   对齐/超时 600ms → transform 复位、PRESENTATION 清空，并按实时几何再落地一次
```

结果：任何一帧里屏幕上只有**一份坐标系** —— chrome 与视频同时从 C 派生、同时换 C、同时复位。

### 改动清单

- `src-tauri/src/web_stretch.rs`：重写。新增 `PRESENTATION`（单独一把锁，不与 `ST` 交叉）与
  `presentation_size()`；`on_window_resized` / `tick_main` 在每次设 scale 时同步写 C，C 变化或复位时
  调 `mpv::reapply_presentation`。日志改 `[resize] 呈现同步 开/关（已对齐|超时兜底）`。
  诊断开关 `/tmp/kt-resize-diag` 保留（150ms `[resize-diag]` + 500ms dump 图层树到 `/tmp/kt-layers.txt`）。
- `src-tauri/src/mpv/view.rs`：`apply_geometry` 去掉 `pad` 参数，新增 `presentation: Option<(cw,ch)>`；
  换算数学抽成纯函数 `stretched_insets(...)` 并加单元测试（对齐时退化为实时+SEAM、纵向同样缩放、
  占位尺寸/离谱比例拒换算）。`attach()` 的 autoresizingMask=0 注释更新。
- `src-tauri/src/mpv/mod.rs`：撤掉 `ApplyMode{Settled,Interactive}`、`RESIZE_OVERSCAN_NATIVE`（16pt）
  与「Interactive 排队晚一轮」；`apply_geometry_with(shared, why)` 一条路：读 `presentation_size()`，
  在主线程就**同步**落地（不在主线程才 `run_on_main_thread`）。新增 `reapply_presentation(app)`。
  180ms debounce（`RESIZE_SETTLE_MS`）保留，只做停下后的实时几何兜底（幂等）。
- `src-tauri/src/main.rs`：`WindowEvent::Resized`（main）里**顺序固定**：先 `web_stretch::on_window_resized`
  写 PRESENTATION，再 `player.on_window_resized()` 读它；两者同一轮、同一帧提交。
- `src-tauri/src/mpv/view.rs` 新增测试 4 条；`cargo test --release view::tests` 6/6 通过。

### 验证状态

- 已做：`cargo build --release` 通过；`bash tools/test/run.sh` 全绿；`cargo test --release view::tests` 6/6；
  重新部署重启后启动日志正常：`[geom] epoch1 内缩 l296 t52 r0 b60 实时 → 落地（网页发布契约）`、
  `[mpv] 首帧已上屏 … frame=(296,60 1092x823) host=1388x935`。
- ⚠️ **未做真机拖动验眼**：验证期间本机处于锁屏状态（`CGSSessionScreenIsLocked=1`），
  AX / 真实鼠标拖拽 / 截屏窗口均被系统拦下，无法驱动窗口 resize。解锁后拖动一次窗口边框，
  看观感是否同步；同时 `~/Library/Application Support/top.wusi321.kaitai/tick.log` 应出现
  `[resize] 呈现同步 开（已提交 …×… → 窗口 …×…）` 与 `[geom] epoch1 内缩 … 已提交 …×…（拉伸换算）→ 落地（窗口缩放）`，
  停下 180ms 后 `[geom] … 实时 → 落地（缩放停止）`。

### 回退

- 急停：`touch /tmp/kt-no-web-stretch`（零重建）：`web_stretch` 空转，PRESENTATION 恒空 → 原生按实时内缩量同步落地。
- 代码级回退：`main.rs` 里把 `p.on_window_resized()` 挪回 `web_stretch` 之前、恢复 `pad`/`ApplyMode` 即可；
  单文件改动集中在 `web_stretch.rs`、`mpv/view.rs::apply_geometry`、`mpv/mod.rs::apply_geometry_with`、`main.rs` Resized 两处顺序。
