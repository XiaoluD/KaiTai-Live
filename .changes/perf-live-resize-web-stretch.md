---
area: player
type: perf
since: v1.9.12
---

拖动窗口缩放时界面更跟手：画面外的黑色区域不再抢在界面之前变大，收放更顺滑。

- 拖动边框期间，网页层用已提交的画面等比铺满新窗口尺寸，等新内容就绪后无缝复位；
- 对拖动、双击标题栏缩放、进出全屏等所有改窗口尺寸的操作都生效；
- 急停开关：新建空文件 `/tmp/kt-no-web-stretch`（或设环境变量 `KT_NO_WEB_STRETCH=1`）即回到旧行为。

---

## 开发记录：为什么黑框先变大（WebKit Bug 323132）

用户反馈（视频几何模块化之后）：「缩放的时候，下面的黑框会先于界面变大，而且这个界面收放很死板，
不够丝滑」。之前的几轮一直在原生侧找（底板/视频的 autoresizingMask、慢一帧、overscan、
统一几何出口）——那些管的是「视频和 #screen 对齐」。这次把证据链补全后确认，缺的那一块在**网页侧**：

- AppKit 同步改窗口与 WKWebView 的 bounds；WebContent 进程是**异步**布局并提交远程图层树。
- 两次提交之间，UI 进程里已提交的页面图层树（`frame clipping`，`overhang areas`）还停在旧尺寸
  → 新露出的右/下边缘没有任何网页像素 → 透出下面的原生视频/底板（暗色）＝「黑框先变大」。
- 这是 stock WebKit 的已知缺陷：[Bug 323132](https://bugs.webkit.org/show_bug.cgi?id=323132) /
  [PR 72971](https://github.com/WebKit/WebKit/pull/72971)，最小 Wry/Tauri 工程可复现；修复未进系统 WebKit。
- 本机实测：拖动时已提交尺寸落后窗口 4~30pt（`tick.log` 的 `[resize]` 行）；JS 侧 rAF 稳定 16ms、
  `#screen` 同帧跟随，所以问题不在我们的布局/几何链路。

### 方案（照 PR 72971 思路在 UI 进程做呈现级补偿）

新模块 `src-tauri/src/web_stretch.rs`，由 `main.rs` 的 `WindowEvent::Resized`（仅 `main` 窗口）主线程调用：

```text
V = WKWebView.layer.bounds（AppKit 已同步）
C = frame clipping.bounds（已提交的页面尺寸，可能落后）
C ≠ V → CATransaction(disableActions) 内给 frame clipping 与 overhang areas 设
        transform = scale(V/C)（anchorPoint 已是 0,0，左上角为锚）
8ms 观察线程 → 主线程复查：
        C 追上 V → transform 复位 identity
        600ms 兜底超时 → 也复位（绝不让界面长期停在拉伸态）
```

- 两层一起缩放：`frame clipping` 是主框架裁剪层（页面内容都在它下面），`overhang areas` 是页面底色层。
- 图层按**名字**现找（每次重找，不缓存深层指针；找不到就安静退出＝旧行为），比例闸 0.2~5.0 防止把
  过渡瞬间的 0/1 占位尺寸放大糊屏。
- 日志 `[resize] 网页层拉伸补偿 开/关（已对齐|超时兜底）`，400ms 节流。
- 不动 `apply_geometry` / overscan / 网页几何契约：原生几何与本模块正交，互不依赖。

### 验证

- 独立 WKWebView 实验（`/tmp/wklayerdump2.swift`）：同尺寸差下，不加补偿时右下角未覆盖（透明），
  加补偿后内容铺满（`frame clipping` + `overhang areas` 两层 transform 生效），提交到达后复位正常。
- 真机 `cargo build --release` + 部署，拖动日志确认补偿在拖动中开、追上即关；PiP 窗口不参与。
- `bash tools/test/run.sh` 全绿。
