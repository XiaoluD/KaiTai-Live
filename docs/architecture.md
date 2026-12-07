# 开台直播 · 架构总览

> 本文档是 AI 与人改代码前的必读入口。改动涉及任何一层，请先读对应章节的"坑位清单"。

## 一、进程与视图层级（内嵌 macOS 版）

```
NSWindow (KaiTaiMainWindow, fullSizeContentView, 标题栏透明)
└─ HostContainerView (container, contentView)
   ├─ EditingWebView (WKWebView, 铺满)          ← 全部 UI 是网页
   │   ├─ 127.0.0.1:<动态端口> 本地 HTTP 服务（StaticServer，进程退出即消失）
   │   ├─ web/index.html + web/app.js（经典 script，非 module）
   │   └─ JSBridge via window.webkit.messageHandlers.iptv (WKScriptMessageHandlerWithReply)
   ├─ MpvPlayerView (mpv 内嵌视图, 叠在 webview 之上)   ← 位置由网页上报 #screen 矩形
   └─ DragStripView (顶栏拖动条, 叠在最上, x≥80 高52px) ← hitTest 穿透网页控件矩形
```

**关键事实（都是踩过的坑）：**

1. **mpv 视图在网页之上**：任何居中弹层（抽屉/设置面板）打开时必须 `mpvCall('overlay', {hidden:true})` 收画面层，关闭时 `closeDrawer` 按暂停态恢复。漏了的表现是"只见背景模糊、面板弹不出来"。
2. **DragStripView 覆盖顶栏整条**：网页按钮想可点，必须通过 `headerrects` 桥消息上报矩形（见 web/app.js `sendHeaderControls`），原生 `hitTest` 命中即穿透。改顶栏布局后要确认上报逻辑仍覆盖新按钮。
3. **reply 异步回写**：WKScriptMessageHandlerWithReply 的 replyHandler 必须先退出调用栈再回调（`DispatchQueue.main.async`），同步回会偶发 Promise 永挂。
4. **窗口 autosave**：`setFrameUsingName` 先于 `setFrameAutosaveName`；系统状态恢复 `isRestorable=false` 关闭（它会把全屏状态一起恢复）。
5. **焦点**：窗口首次 makeKey 后必须显式 `makeFirstResponder(wv)`，否则网页 keydown 收不到键盘。

## 二、JS→Swift 桥（action 一览，新增必登记）

| action | 方向 | 用途 |
|---|---|---|
| `probe` | JS→Swift→JS | 外部播放器列表 / embedded 标记 / 版本号 |
| `open` | JS→Swift→JS | 用外部播放器打开 URL |
| `mpv` | JS→Swift | 播放控制（play/pause/seek/overlay/pip 等，op 分发） |
| `save` / `download` | JS→Swift | 写文件（playlists 目录）/ 下载源 |
| `editing` | JS→Swift | 搜索框聚焦态（键盘监视器兜底用） |
| `uistate` | JS→Swift | 主题/密度等设置（菜单勾选态用） |
| `headerrects` | JS→Swift | 顶栏控件矩形（DragStripView 穿透判断） |
| `rec-notif-status` / `rec-notif-test` | JS→Swift→JS | 录制通知授权状态/测试通知 |
| `pip` | JS→Swift | 画中画开关 |
| `jslog` | JS→Swift | JS 错误回传统一日志（任何 setup 失败都要打） |

新增 action 的三件事：JSBridge switch 加 case / 本表登记 / 前端调用处写 `.catch(()=>{})`。

## 三、快捷键注册三步法（缺一即静默失效）

1. `web/app.js` 的 `window.__kaitaiMenu` switch 加 case（原生菜单 action 同名）
2. `mac-app/main.swift` 的 `buildMenu` 加 `menuItem("…", action: "同名")`
3. 需要全局快捷键时 `cmdShortcut` 表加 `(keyCode, shift)` 映射

三处漏任何一边的症状：菜单能点但什么都不发生，sendAction 返回 true、evaluateJavaScript 不报错。改完跑 `IPTV_MENU_ACT=1 /Applications/开台直播.app/Contents/MacOS/KaiTai` 自检，判定标准是**网页状态真的变了**。

## 四、构建与发布

- `./mac-app/build.sh`：产物 `mac-app/build/开台直播.app`。版本号取 git describe（**只有打了 tag 版本号才对**）
- **严禁 `build.sh | grep` 管道吞退出码**——grep 匹配到 error 也返回 0，会把旧包装上。验收标准：`ls -la mac-app/build/` 核对 bundle mtime
- 发版：双 tag `v<ver>` + `windows-<ver>` → push 触发双 CI → `gh release view <tag>` 核对资产（mac zip + windows zip）
- Windows 版共享同一套 web/（UI 自动可用），但 WebView2 麦克风权限未实现（一起看连麦无声，待补）

## 五、前端分层（P2，2026-12-07）

零构建 + 全局脚本共享作用域的老架构保留，只把「谁认识谁」理成单向。三条通道：

| 通道 | 文件 | 规则 |
|---|---|---|
| 存储 | `web/js/00-store.js` | 18 个 localStorage 键的唯一来源；业务代码不写裸键名，一律走 `STORE_KEYS` + `store.*` |
| 事件 | `web/js/05-bus.js` | 只允许「下层 → 上层」的事实广播（`EV.*`），不拿它做请求-响应 |
| 状态写 | `web/js/00-core.js` 的 `stateW` | `state.x = v` 只允许状态所有者写；跨层一律走 `stateW.x(v)` |

源/EPG 拆成两层，方向单向：

- `web/js/30-sources-domain.js` —— 数据与业务（清单解析、源增删改、EPG 抓取、收藏历史、回看探测）。
  **不含 `$()`、不含 `document`（唯一例外：`probeOne()` 的离屏 `<video>` 探活）、不调 `render*` / `toast`。**
- `web/js/31-sources-ui.js` —— 只做 DOM 渲染与交互，可以调下层任何函数。

下层要让界面变化时 emit 事实事件，由 `31-sources-ui.js` 末尾的订阅块统一重画：

- `sources:reloaded` → `renderGroups + renderList + renderSourceList`
- `prefs:changed` → `renderGroups + renderList`（收藏/历史变化）
- `ui:toast` → `toast(text)`（下层要提示用户时用，不直接调 UI 函数）

约束由 `tools/test/layers.test.js` 静态守住（越层、重名、`epgListFor` 重复定义都会红）。
运行期链路由 `tools/smoke/layer-probe.js` 验证。

## 六、文档索引

- `docs/validation-map.md`：改了什么，最低成本跑什么验证
- `docs/ui-contract.md`：网页 UI 的结构约定（抽屉同构/选中态/响应式降级）
- `.changes/`：发布笔记（每个用户可见改动一份，发版汇总）
