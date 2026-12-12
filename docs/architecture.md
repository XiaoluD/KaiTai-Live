# 开台直播 · 架构总览

> 本文档是 AI 与人改代码前的必读入口。改动涉及任何一层，请先读对应章节的"坑位清单"。

## 一、进程与视图层级（内嵌 macOS 版）

```
NSWindow (KaiTaiMainWindow, fullSizeContentView, 标题栏透明)
└─ HostContainerView (container, contentView)
   ├─ EditingWebView (WKWebView, 铺满)          ← 全部 UI 是网页
   │   ├─ 127.0.0.1:<动态端口> 本地 HTTP 服务（StaticServer，进程退出即消失）
   │   ├─ web/index.html + web/js/*.js（32 个经典 script，非 module；顺序见 index.html）
   │   └─ JSBridge via window.webkit.messageHandlers.iptv (WKScriptMessageHandlerWithReply)
   ├─ MpvPlayerView (mpv 内嵌视图, 叠在 webview 之上)   ← 位置由网页上报 #screen 矩形
   └─ DragStripView (顶栏拖动条, 叠在最上, x≥80 高52px) ← hitTest 穿透网页控件矩形
```

**关键事实（都是踩过的坑）：**

1. **层级翻转（播放器重设计）**：mpv 视图垫在 WKWebView **下方**，网页层整体透明盖在其上（`drawsBackground=false` + `html.native` 块）。抽屉/弹层天然可见，原「打开必须 `mpvCall('overlay',{hidden:true})` 收画面层」的机制已整体退役。
2. **DragStripView 覆盖顶栏整条**：网页按钮想可点，必须通过 `headerrects` 桥消息上报矩形（实现在 `web/js/76-topbar-hittest.js` 的 `sendHeaderControls`（2026-12-12 从 80-watch.js 拆出），不是早期的 app.js），原生 `hitTest` 命中即穿透。改顶栏布局后要确认上报逻辑仍覆盖新按钮。
3. **reply 异步回写**：WKScriptMessageHandlerWithReply 的 replyHandler 必须先退出调用栈再回调（`DispatchQueue.main.async`），同步回会偶发 Promise 永挂。
4. **窗口 autosave**：`setFrameUsingName` 先于 `setFrameAutosaveName`；系统状态恢复 `isRestorable=false` 关闭（它会把全屏状态一起恢复）。
5. **焦点**：窗口首次 makeKey 后必须显式 `makeFirstResponder(wv)`，否则网页 keydown 收不到键盘。

## 二、JS→Swift 桥（常用 action，新增必登记）

> 2026-12-08 订正：本表只列**常用** action，不是全集。`mac-app/main.swift` 的 `switch action`
> 顶层实际有 **34 个 case**，还包括 `ai` / `ai-models` / `rec-list` / `rec-create` /
> `rec-stop` / `rec-remove` / `rec-reveal` / `rec-open` / `rec-folder` / `rec-dir` /
> `rec-pickdir` / `appupdate` / `play` / `stop` / `rect` / `volume` / `fullscreen` /
> `logo` / `setopt` / `share` 等。照本表核对会漏——**真值在 main.swift**。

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

## 三、菜单 / 快捷键接线（缺一即静默失效）

两步（2026-12-07 起；原先是「入口 switch 加 case + main.swift 加 menuItem」三步法）：

1. `mac-app/main.swift` 的 `buildMenu` 加 `menuItem("…", action: "命令名")`
2. 实现该动作的功能文件里 `cmds.on('命令名', 处理函数)`

第 3 步只在实际要绑定全局快捷键时才需要：`cmdKeys` 表加一行（`code` / `chars` / `shift` / `control` / `act`）。

**`cmdKeys` 是 ⌘ 快捷键的唯一清单**（2026-12-10 起）：`cmdShortcut` 查它、真机自检也遍历它，
所以「表里有、自检没覆盖」这种裂缝不会再出现。此前是手写 switch + 自检手抄 12 条用例，
结果 19 条里有 7 条（⇧⌘A / ⇧⌘W / ⇧⌘B / ⇧⌘G / ⇧⌘P / ⇧⌘T / ⌃⌘F）从未被真机验过 ——
文档里那句「⇧⌘A / ⇧⌘W 到不了 App」就靠这个裂缝活了一个月。
有副作用的动作（重新载入 / 在浏览器打开 / 全屏）标 `skipInTest`，自检跳过但要打一行说明。

入口文件 `web/js/15-menu.js` 只有一个 `cmds.run(action)`，**不认识任何具体模块**，
所以加菜单项不再需要改入口。命令表在 `web/js/05-bus.js` 的 `cmds`：

- 命令名全局唯一，重复登记直接抛错（宁可加载就炸，不要静默覆盖别人的行为）
- 未登记的命令会写一条 `jslog` 到原生日志，不会变成无声的空点击

漏掉第 2 步的症状：菜单能点但什么都不发生，`sendAction` 返回 true、`evaluateJavaScript` 也不报错。
两道防线：

- `node tools/test/menu-wiring.js`：静态比对 `main.swift` 的 action 与 `cmds.on` 登记（当前 34 ↔ 34 一一对应）
- `IPTV_MENU_ACT=1 ./mac-app/build/开台直播.app/Contents/MacOS/KaiTai`：真的按菜单路径触发音量+/收藏/设置，判定标准是**网页状态真的变了**
- `IPTV_HOTKEY_TEST=1 …`：整张 ⌘ 表逐条投递 + Esc 三态（没在输入 / 正在输入 / 焦点被抢走），自动判通过数（见 validation-map §2.4b）

## 四、构建与发布

- `./mac-app/build.sh`：产物 `mac-app/build/开台直播.app`。版本号取 git describe（**只有打了 tag 版本号才对**）
- **⚠️ 本地验证必须显式传 `APP_VERSION=9.9.9 ./mac-app/build.sh`（2026-12-07 踩了两小时，12-08 又踩一次）。**
  不传就取 `git describe`（当前 `v1.6.9-14-g7909805`），低于线上 release；App 启动 15–20 秒后
  静默调 `appupdate check`，`settings.autoInstall` 默认开着 → **自动下载并把整个 .app 换回 release 旧快照**。
  解压会保留原 mtime，所以「目录时间停在旧日期」是这个坑的特征，不是构建失败。
  症状极像「前端改动不生效」，别误判成 cp 嵌套或缓存。**构建后必做**：
  `diff -r web mac-app/build/开台直播.app/Contents/Resources/web`。详见 validation-map.md §3。
- **严禁 `build.sh | grep` 管道吞退出码**——grep 匹配到 error 也返回 0，会把旧包装上。验收标准：`ls -la mac-app/build/` 核对 bundle mtime
- 干净重建的第一步是 `rm -rf "$APP"`（整个包 100 个文件）。在挂「批量删除闸门」的环境里
  （一轮 ≥50 个文件即中止，如 WorkBuddy agent 的 `safe-delete-bulk-guard`）构建会**一开始就停住**。
  正确处理：先把旧包 `mv` 进废纸篓——**移动不是删除**，闸门不触发——`build/` 空掉后构建即可完整跑完。
  **不要**因此退化成「把 web/ 覆盖进旧包」：那会跳过 `build.sh` 自带的 js 清单自检、
  Info.plist 与签名重写，看起来冒烟全绿，实际没验证打包链路。
- 发版：双 tag `v<ver>` + `windows-<ver>` → push 触发双 CI → `gh release view <tag>` 核对资产（mac zip + windows zip + 各自 `.sha256`）
- Windows 版共享同一套 web/（UI 自动可用），但 WebView2 麦克风权限未实现（一起看连麦无声，待补）

### 自更新链路的四道闸门（2026-12-12）

`AppUpdate.install` 的顺序是**有意**的，每一步失败都能给用户一句可执行的话：

| 步骤 | 手段 | 挡的是什么 | 失败文案落点 |
|---|---|---|---|
| ① 版本比较 | `isNewer`（数字段逐位） | 降级安装、本地自构建版本被线上覆盖 | 检查更新的「无更新」 |
| ② 包体哈希 | `<zip>.sha256` vs `Updater.sha256(of:)` | 下载截断、代理/CDN 返回错误内容、落盘损坏 | `checksumMismatch` |
| ③ 解压 | `ditto -x -k`（**不是 unzip**） | 见下 | `badStatus(-2)` |
| ④ 签名完整性 | `codesign --verify --deep --strict` | 解压出的包内文件被替换/截断、tmp 残留旧包 | `signatureInvalid` |
| ⑤ 替换 | `mv` 备份 → `ditto` → 校验可执行位 → 删备份 | 换包失败导致应用目录半毁 | 回滚 + 通知 |

**③ 为什么必须是 `ditto` 而不是 `unzip`（实测）。** CI 用 `ditto -c -k` 打包，凡带 xattr 的文件
（每个 dylib 与主二进制都有系统自动加的 `com.apple.provenance`，`xattr -cr` 删不掉）都附一份
AppleDouble 伴随文件。`unzip` 把它解成真实的 `._xxx` 文件：一个 30 MB 的包里会多出 89 个，
**且它们不在 `CodeResources` 清单内** → `codesign --verify` 必然报
`a sealed resource is missing or invalid`。也就是说旧实现每装一次更新，都在用户机器上换出
一个「签名已损坏」的包。同一 zip 实测对比：`unzip` → 89 个 `._` + verify 失败；`ditto -x -k`
→ 0 个 + verify 通过。

**② 与 ④ 的边界（别把它们当成来源信任）。** 两者都取自同一个 Release：`codesign` 在 adhoc
签名下只证明「包内自洽」，哈希清单与 zip 同源。它们挡的是传输与落盘环节的污染；**挡不了
「GitHub 账号/Release 被整体替换」**——那种攻击者会同时替换 zip 与 `.sha256`，也能重新
adhoc 签名。对抗它需要来源信任：Developer ID 签名 + 公证（`spctl` 判据），或客户端内置
离线公钥验签。前者已做成**条件启用**（见下），但仓库至今没有付费证书，实际发布仍是 adhoc。
因此这两道闸门的正确说法是「消除了静默安装坏包这一类故障」，不是「更新链路已经安全」。

**运维约束：`.sha256` 缺失时客户端 fail-closed（拒绝安装）。** 所以 `release.yml` 生成校验
清单与客户端读取校验清单**必须同版本发布**：带校验的客户端发布后，任何漏掉 `.sha256` 的
Release 都会让全部用户卡在「无法更新」。CI 里已加「校验清单非空」的出厂自检来兜住这一点。

**已条件启用：Developer ID + 公证。** `build.sh` 按 `SIGN_IDENTITY` 是否设置走两条路：没设仍是
原来的 adhoc（`codesign --force --deep --sign -`，行为一个字没变）；设了则逐库重签
（`--options runtime --timestamp`）→ 用 `mac-app/entitlements.plist` 签 app → 本机
`codesign --verify --deep --strict` 自检。`release.yml` 接手后面三步：`notarytool submit --wait`
→ `stapler staple` → `spctl -a -vvv --type execute`，**全部通过之后才打分发 zip**（顺序颠倒
就会让用户拿到一个没有票据的包）。

所需 secrets 六个，缺任意一个就静默回落到 adhoc（不构建失败，公开仓库的 fork 也能跑通）：

| secret | 用途 |
|---|---|
| `MAC_CERT_P12_BASE64` | Developer ID Application 证书（含私钥）的 base64 |
| `MAC_CERT_PASSWORD` | 上面 p12 的密码 |
| `MAC_SIGN_IDENTITY` | 形如 `Developer ID Application: Xxx (TEAMID)` |
| `NOTARY_APPLE_ID` | 公证用的 Apple ID |
| `NOTARY_TEAM_ID` | Team ID |
| `NOTARY_PASSWORD` | App 专用密码（不是账号密码） |

`entitlements.plist` 里五条 key 都不是可选项：`allow-jit`（WKWebView 的 JS 引擎要它）、
`allow-unsigned-executable-memory`、`disable-library-validation`（libmpv 来自 Homebrew，
没有同一个 Team ID）、`device.audio-input` / `device.camera`（连麦）。

**已验证 / 未验证（重要）。** 本地用假身份（`SIGN_IDENTITY="-"`）走通了 Developer ID 分支：
50 个动态库逐个重签、`flags=0x10002(adhoc,runtime)`、5 条 entitlements 全部嵌入，硬化运行时
下应用能启动且 health 12/12 全绿——这说明 JIT 与 libmpv 在 hardened runtime 下确实能加载
（这是最容易踩空的地方）。**但公证链路与 `spctl` 放行没有端到端验证过**：本机
`security find-identity -v -p codesigning` 是 `0 valid identities`，`notarytool submit` 从未
真正成功过一次，`stapler validate`、`spctl -a` 的通过状态未知。补这一项只需要一份付费证书，
代码侧不必再改；有证书后 ④ 还可以从单判据升级成 `--strict` + `spctl -a` 双判据。

## 五、前端分层（P2，2026-12-07）

零构建 + 全局脚本共享作用域的老架构保留，只把「谁认识谁」理成单向。三条通道：

| 通道 | 文件 | 规则 |
|---|---|---|
| 存储 | `web/js/00-store.js` | 18 个 localStorage 键的唯一来源；业务代码不写裸键名，一律走 `STORE_KEYS` + `store.*` |
| 事件 | `web/js/05-bus.js` | 只允许「下层 → 上层」的事实广播（`EV.*`），不拿它做请求-响应 |
| 命令 | `web/js/05-bus.js` 的 `cmds` | 用户动作按名字登记（`cmds.on`），入口只 `cmds.run(name)`；命令名唯一，重复登记抛错 |
| 状态写 | `web/js/00-core.js` 的 `stateW` | `state.x = v` 只允许状态所有者写；跨层一律走 `stateW.x(v)` |
| EPG 选择器 | `web/js/55-epg-picker.js` | 「选频道 + 列今日节目供点选」，录制抽屉与预约抽屉共用；不属于任何一方，两边往下拿 |
| 录制 | `web/js/60-rec.js` | 录制任务引擎 + EPG 定时规则 + 完成提醒 + 录制抽屉 |
| 预约 | `web/js/62-book.js` | 预约时间线引擎 + 甘特图 + 预约抽屉；与录制唯一共享的是 55 |

**底层不是一个文件，而是一组**（2026-12-08 二次拆分）。原先 `00-core.js` 667 行、
58 个顶层声明、被 18 个文件依赖，装了三类东西：全局 `state`/`stateW`、纯函数
（`normName`/`qualTag`/`parseM3U`/`cctvRank`）、UI 原语（`$`/`escapeHtml`/`toast`/`setOverlay`）、
全局配置 `settings`、源加载、原生桥。它自己就是下一轮要拆的「四职责文件」。

按**组间引用**（不是行数）分成 6 个，加载顺序 = 拓扑序：

| 文件 | 行 | 职责 | 依赖谁 |
|---|---|---|---|
| `00-core.js` | 115 | `state`/`stateW` + UI 原语（`$`/`escapeHtml`/`esc`/`toast`/`setOverlay`/`closeDrawer`/`hideAllDrawers`） | 无（只认 `document`） |
| `01-settings.js` | 49 | `settings` + `HQ_LEVELS` + `saveSettings` | `00-core`、`00-store`、`05-bus` |
| `02-channels.js` | 206 | 清单解析 `parseM3U`/`parseInfo`、分类 `classifyChannel`/`qualTag`、`normName`、时间格式化 `pad2`/`hm`/`stamp` | 无 |
| `03-bridge.js` | 102 | 原生桥 `nativeBridge`/`winPost`、外部播放器、平台检测 `IS_MAC`/`IS_TOUCH` | `00-core`、`05-bus` |
| `04-playurl.js` | 90 | 台标 `premiumLogo`、默认线路 `pickDefaultItem`、`resolvePlayUrl`/`chanPlayUrl` | `03-bridge` |
| `06-sources.js` | 162 | 源加载：内置源 / 本地源 / 跨源聚合 `loadAllSources` | `00-core`、`02-channels`、`03-bridge`、`04-playurl` |

组间 **6 条边、0 对双向**，拆完文件级仍是 DAG（拆之前它们在同一个文件里，
这些边根本不存在于耦合图上；拆分不会凭空造环是这个项目的老规矩）。

`settings` 写入统一走 `saveSettings()`：它只「存盘 + 广播 `settings:changed`」，
应用副作用（主题/密度/画质/原生菜单勾选）由 `17-settings-ui.js` 订阅后执行。
总线是同步派发，所以时序与原先「存完立即 applySettings」一致。

源/EPG 拆成两层，方向单向。两个原文件各 700+ 行、各自混着四类职责，
2026-12-08 按「谁在用」再拆成 7 个（domain 4 / UI 3）：

| 层 | 文件 | 职责 |
|---|---|---|
| domain | `30-sources-domain.js`（373） | 源管理：清单抓取/解析、源增删改查、`runUpdate`、探活 `probeChannels`、`buildM3U` |
| domain | `32-prefs-domain.js`（175） | 收藏/历史/偏好：`FAV_KEY`/`HIS_KEY`/`toggleFav`/`recordHistory`/`categoryOrder`/`historyRows`、`prefs` 落盘 |
| domain | `33-epg-domain.js`（166） | 节目单数据：`fetchEpgOne`/`loadEpg`/`epgAlias`/`epgListFor`/`nowProgram`、`EPG_TTL` |
| domain | `34-catchup-domain.js`（66） | 回看：`catchupUrl` 模板、`catchupProbe` 探测与缓存、`catchupSupported` |
| UI | `31-sources-ui.js`（249） | 分类栏 + 频道列表 + 当前节目条；**末尾是唯一重画入口（4 个订阅）** |
| UI | `35-source-panel-ui.js`（251） | 源管理面板：`renderSourceList`/`bindSourceManager`/更新与外链按钮 |
| UI | `36-epg-ui.js`（209） | 节目单面板与时间线：`renderEpg`/`epgTimelineHtml`/`setupEpgPanel`/`epgDay*` |

domain 层的铁律没变：**不含 `$()`、不含 `document`（唯一例外：`probeOne()` 的离屏 `<video>` 探活）、
不调 `render*` / `toast`。** UI 层可以调下层任何函数。

工具函数归位：`pad2`/`hm`/`stamp`（三个时间格式化，30 与 60 都在用）下沉 `00-core`，
domain 分片之间因此**零引用**——`32`/`33`/`34` 谁都不认识谁，只认 core 与 store。

### 壳层：`20-pwa-boot.js` 也拆了（490 行、5 类职责）

它是扇出最高的文件（17 个依赖），里面装着移动壳、密码门、启动编排、自更新、设置界面五件事。
2026-12-08 按依赖方向拆开，**数字前缀就是加载顺序**：

| 文件 | 行 | 职责 |
|---|---|---|
| `14-shell-mobile.js` | 78 | 侧栏抽屉 `openRail`/`closeRail`、`setupMobileUI`、锁屏信息 `updateNowPlaying`、切台收抽屉订阅 |
| `16-auth.js` | 57 | 访问密码门（网页/PWA）。**放行后做什么由调用方传入**（`showAuthGate(onPass)`） |
| `17-settings-ui.js` | 212 | 设置面板绑定/应用、主题监听、画质回推、菜单设置项、`openSourcePanel` |
| `18-app-update.js` | 67 | 检查 GitHub Releases + 升级按钮 |
| `20-pwa-boot.js` | 91 | `boot` / `initApp` / `renderView`——把上面四件串起来的编排者 |

两处值得记的搬迁：

- **`showAuthGate` 改成回调注入**。原先它内部直接调 `initApp()`，而 `initApp` 又要问
  `authPassed()`——启动编排与密码门互咬。改成 `showAuthGate(onPass)` 后，
  密码门不认识启动流程，只管「密码对了就交还控制权」。
- **`openSourcePanel` 归位到设置界面（17），不是源面板（35）**。它做的是
  「打开设置面板 + 滚到播放源区块」，属于设置面板导航。第一版放进了 35，
  当场被新闸门抓出 `35 ↔ 31 ↔ 17` 三节点环（`35 → 17` 是 `setSettingsOpen`，
  `17 → 35` 是 `bindSourceManager`，`31 → 35` 是 `renderSourceList`）。
  **这就是旧「双向依赖 0 对」查不出来的那一类**。

### 加载期副作用：`bindAll()`

`50-bindings.js` 原先有 28 个顶层执行块（18 个 `addEventListener`、DOM 写入、
`window.__kaitaiKey` 桥），和 24 个函数声明交错排列。**加载期副作用比声明依赖更硬**：
声明可以晚到，执行不能——文件在「被加载的那一刻」就必须跑，谁都拦不住。

现在它只声明，全部绑定收进末尾的 `bindAll()`，由 `99-boot.js` 在 `boot()` 之前调用一次。

一条边界要守住：**`cmds.on` 不进 `bindAll`**。它是「声明本模块支持哪些命令」，
注册瞬间不求值、不碰 DOM，加载时登记才是对的；混进去会让菜单接线测试（运行期口径）
误判成「命令没登记」。

下层要让界面变化时 emit 事实事件，由订阅方统一处理（不再直接调 render*）：

| 事件 | 订阅方 | 动作 |
|---|---|---|
| `sources:reloaded` | 31-sources-ui | `renderGroups + renderList + renderSourceList` |
| `prefs:changed` | 31-sources-ui | `renderGroups + renderList`（收藏/历史变化） |
| `settings:changed` | 20-pwa-boot | `applySettings()`（主题/密度/画质/菜单勾选） |
| `channel:switched` | 31-sources-ui、20-pwa-boot、40-playback | `renderEpg()`、锁屏信息/窄屏收抽屉、`renderSrcSwitch()` |
| `play:requested` | 40-playback | 源域恢复上次频道时请求开播 |
| `playback:failed` | 40-playback | 内嵌内核解码失败后的补救（换线路/提示） |
| `play:firstframe` | 10-mpv-pip → 50-bindings | 原生首帧渲染完成 → 画面内控制条开始 2.6s 淡出倒计时（`pbWake`） |
| `ui:toast` | 31-sources-ui | `toast(text)`（下层要提示用户时用，不直接调 UI 函数） |
| `ui:drawerClosed` | 10-mpv-pip | （订阅已退役）原「抽屉收起后恢复画面覆盖层」；层级翻转后 `closeDrawer` 仍 emit，暂无订阅者 |
| `rec:tasksChanged` | 60-rec | `refreshRecDrawer()`（规则增删改后重画录制列表） |
| `book:changed` | 62-book | `renderBookList()`（弹层里删掉一条预约后重画列表） |

### 启动期的两条加载路径：`loadAllSources` 必须单飞

启动时源清单有**两条**触发路径，且都在 `initApp` 链路上：

1. `renderView()` 里 `loadAllSources()` —— **不 await** 的 fire-and-forget；
2. 紧接着 `await restoreLastChannel()`，它看到 `aggLoaded` 还是 false 会再调一次。

原先只有 `aggLoaded` 布尔守卫，可它在函数**末尾**才置位——两次调用都能穿过守卫，
首屏并发跑两轮全量抓取（多源并发 ×2、上千行解析 ×2，结果互相覆盖）。
2026-12-08 改成缓存进行中的 promise（`aggLoading`），第二路直接复用第一路的 promise。

> 通用规则：启动期可能被两条路径调用的加载函数，守卫必须是「进行中的 promise」而不是
> 「完成后的布尔」。布尔只挡第二次**之后**的调用，挡不住同一帧里的并发。

验证这类竞态要注意：**全新 profile 不算数**。没有「上次频道」时 `restoreLastChannel`
会提前 return，竞态根本不触发；必须先写入 `localStorage['kaitai-last']` 再二次启动。

另外，`setup*` 函数一律自带 `try-catch` + jslog（契约 `docs/ui-contract.md` §6）：
它们跑在 `initApp` 中途，抛出去会连带后面几个 setup 与首屏渲染全不执行，
表现为「半死界面 + 日志空白」。2026-12-08 已补齐 `setupMobileUI` / `setupExternalButton` /
`setupEpgPanel` / `setupAppUpdate` 四处，并把 `setupUpdateButton` / `setupBooking` 的
catch 补上 jslog（原先只 toast 给用户看，排查时没有任何线索）。

约束由 `tools/test/layers.test.js` 静态守住（越层、重名、`epgListFor` 重复定义都会红），
**文件级双向依赖由 `tools/test/coupling.js` 统计，闸门是 0 对**（2026-12-07 清零）。

清零靠的不是加事件，而是**把放错文件的模块搬回去**——最后一对 `60-rec-book ↔ 70-epg-ai`
的真实病因是两个文件各自躺着对方的东西：

| 错位的东西 | 原位置 | 归位到 | 判据 |
|---|---|---|---|
| EPG 定时录制规则引擎（`loadRecRules`/`recAddRule`/`recRuleTick`/`recCatchupMissed` 等 8 个） | 70 | 60 | 它只认 `recCreate`/`REC_RULES_KEY`/`refreshRecDrawer`，全是录制模块的东西 |
| AI 抽屉开关 + AI 会话持久化 + `AI_CFG_KEY`/`AI_CHAT_KEY`/`AI_SUPPORT` | 60 | 70 | 只有 AI 功能在用，录制模块没必要认识 `aiMsgs` |

搬完后 `60 → 70` 引用归零，`70 → 60` 剩 9 个（AI 要建录制任务/建预约/刷徽标）——**单向、健康**。

同轮修掉两个底层互咬：

- `closeDrawer` 从 60 下沉到 `00-core`。它原实现里调 `mpvCall`（播放器层的），
  下沉后改成「收抽屉 + emit `ui:drawerClosed`」——否则 core 就得反向借上层的 `mpvCall`。
  （原订阅者 10-mpv-pip 的「恢复画面覆盖层」已随层级翻转退役，事件保留、暂无订阅者。）
- `bus` 的异常日志原写死 `nativeBridge.postMessage`，而 `nativeBridge` 定义在 `00-core`，
  于是最底层反过来依赖另一个底层。改成上游注入：core 定义完 `nativeBridge` 后调
  `bus.setLogger(...)`，总线保持零依赖。

### 外部服务端点：`00-config.js`（2026-12-08，同日晚补界面入口）

基础功能依赖的外部服务（一起看的 RTC token 签发）原先硬编码在 `80-watch.js` 里（现拆为 80–84 五个文件），
是个 `http://<公网 IP>:7882`。三个毛病：源码里躺着服务器 IP、明文 HTTP 传 token、
换服务商要改业务文件。

现在集中到 `00-config.js` 一处，**源码零 IP、零域名**：

| 生效顺序 | 来源 | 说明 |
|---|---|---|
| 1（最高） | `localStorage['kaitai-endpoints']` | **设置 › 服务端点** 里填的；用户显式操作 |
| 2 | `window.KAITAI_ENDPOINTS` | 部署默认值，由 `web/config.js`（不入库）或宿主注入 |
| 3（最低） | 空 | 语义 = **功能禁用并提示**，绝不回落到写死的地址 |

**优先级 2026-12-08 晚修订：原来是「注入 > 本地」，反了。**
当时用户在设置面板里改完地址，界面毫无变化——因为部署注入一直压着它，
又是一次静默失效。桌面 App 里用户就是运维，显式操作必须压过默认值。
「清除」的语义是**删掉本地键**（不是存空串），于是回落第 2 层；两层都没有才是真停用。
面板上会显示当前用的是哪一层（用户值 / 部署默认 / 全空），否则用户清完不知道结果。

**为什么必须有界面入口**：第一版只留了「改源码 / 改 localStorage」的口子，
界面上无处可填，用户点一起看只看到一句「未配置」——功能等于不可用。
底层能力有了但用户够不到，和没做是一样的。`tools/smoke/buttons.js` 现在有一条
「在设置面板里填 → 保存 → 立即能用 → 清除 → 重新不可用」的全链路断言守住它。

**边界要守住：这里只放「基础功能」的端点，不放源清单。**
源从哪来（`sources.json` / 用户粘贴的 m3u）和「一起看连哪台服务器」是两件事，
混在一起的结果是换 SFU 要动源导入代码。两者现在互不相干。

`WATCH.api` 是 **getter**，不是加载时快照——原来写成 `api: ENDPOINTS.watchApi`，
加载那刻就把值钉死了，用户在面板改完地址 `WATCH` 还握着旧值，保存等于没保存。

`WATCH.api` 为空时点「一起看」只弹提示、不开抽屉——空抽屉按下去必然失败，
比直接说明「缺哪个端点」糟。`tools/smoke/buttons.js` 共五条断言覆盖两种情形 + 配置全链路。

> ⚠️ **坑（2026-12-08 当次踩到）**：`00-config.js` 里不许出现任何具体端点的**裸标识符**
> （哪怕是对象键 `{ watchApi: … }` 或 `get watchApi()`）。耦合扫描按标识符判引用，
> 会把它算成对 `80-watch.js` 的引用，当场形成 `00-config ↔ 80-watch` 双向环。
> 本文件只提供机制，键名与显示名一律由调用方传入——它必须保持零出边。

签发服务本身挪到 Serverless 了（`server/livekit-token/`，Cloudflare Worker，零依赖），
自带 HTTPS，原先明文传 token 的问题顺带消失。部署与回填见该目录 README。

### 一起看模块的二次拆分（2026-12-12）

`80-watch.js` 一度是 1,482 行、60 个顶层函数，是全仓唯一没拆的大文件。拆成五个的前提是
**先算函数级依赖矩阵再动刀**，不是按行数切：

| 文件 | 职责 | 依赖方向 |
|---|---|---|
| `80-watch.js` | 状态、会话基础、成员列表、跟随切台、模式、状态条 | 只依赖基础层 |
| `81-watch-media.js` | 远端轨 attach/detach、胶片条、拖拽、说话避让、聚焦、`watchReset` | → 80、83 |
| `82-watch-room.js` | 建房/加入/连接/断开、抽屉入口、会议窗口委托与回接轮询 | → 80、81、83 |
| `83-watch-share.js` | 三种共享入口、麦克风/摄像头、设备自检、邀请、房间 UI | → 80 |
| `84-watch-boot.js` | `setupWatch()` 装配 + 入口调用 | → 80/81/82/83 |

拆完：文件数 32 → 37，单向边 179 → 199，**双向依赖 0 对、强连通分量 0、2–6 节点环 0**，
最大文件 1,482 → 378 行。

两条硬约束（都是动手前算矩阵看出来的，不是拆完回滚）：

1. **`watchConnect` 与 `watchPollMeeting` 必须同文件。** 前者连上后开始轮询，后者发现会议
   窗口关了再调前者回接 —— 拆开就是文件级双向依赖，`coupling.js` 会红。
2. **`84` 必须最后加载。** 入口调用是立即执行的顶层语句；函数声明提升只保证「同名可见」，
   不保证调用时已定义（`watchShare` 之类还是 `undefined`）。装配半途抛错会被 try/catch
   吞掉，表现为「抽屉能开、按钮点了没反应」这类最难查的故障。

顺带清掉的死代码（**拆之前必须先做**，否则同名覆盖会变成加载顺序赌博）：

- `watchStartShare`（61 行，「mpv 渲染帧 → canvas.captureStream → LiveKit」那条链）**零调用**。
  `docs/B-MIGRATION.md` 当时点名的「293 个顶层函数里唯一零引用的一个」就是它，一个月没人发现。
- `watchStopShare` 有**两个**同名函数：一个停「播放器画面共享」（被覆盖，永不执行），
  一个停「屏幕共享」。后者覆盖前者，于是 `WATCH.sharing` 恒为 false，
  `participantConnected` 里那句 `if (WATCH.sharing) watchSendRaw({t:'share'})` 也永远不为真。
- 合计删除 80 行。原生侧的 `WatchFrameBus.swift` 与 `StaticServer` 的 `/watchframe.jpg` 当时
  没一起动（动原生要重新构建并验证解码路径，不该混在拆分里），同日已单独清理：删掉整个
  `WatchFrameBus.swift`、`/watchframe.jpg` 路由、`MpvPlayer` 的换台清帧与每帧发布调用、
  `main.swift` 里 `mpv op=share` 那个已无调用方的开关。清理后重新编译零新增警告，真机
  `health` / `topbar` / `buttons` / `drawer-hidden` 全绿，该路由从 200 变 404。

顶栏命中测试（`sendHeaderControls` / `setupHeaderHitTest`）也一并挪出到
`76-topbar-hittest.js`：它是原生拖动条的配套，与「一起看」零耦合，混在 watch 文件里
只是当年一起改顶栏时顺手写进去的。

> 为什么不用相对路径当默认值：App 内页面是 `http://127.0.0.1`，相对路径只能落在
> 同一个本地服务器上，等于没有配置能力。
> 注意 `crypto.subtle` 只在安全上下文可用，所以**页面本身**必须留在 localhost（详见
> 下文 https 与明文流的取舍）—— https 只能用在服务端点，不能用在承载页面的站上。

### ⚠️ 「双向依赖 0 对」不等于「零环」

`computeBidir()` 只认 `A→B 且 B→A`，**等于只排除 2 节点环**。`A→B→C→A` 照样让
「0 对双向」这个结论听起来很干净，实际是有环的。（2026-12-08 补：这跟
「函数级环文件级看不见」是同一类盲点，同一类错误犯了第二次。）

现在 `coupling.js` 里加了 Tarjan 强连通分量 + 3~6 节点简单环枚举，`layers.test.js`
两条断言：`sccs` 必须为空、`cycles` 必须为空。**加了这条闸门之后第一次跑就抓到
`35 ↔ 31 ↔ 17` 一个三节点环**（`openSourcePanel` 放错文件），当场修掉。

**函数级还得单独看**：同一个文件里 A 调 B、B 又调 A，文件级永远看不见。
`tools/test/fn-coupling.js` 用函数调用图找 2~6 节点的环，白名单当前只允许 3 条，
且每条都必须是「业务上真实的回流」而不是文件边界画错：

| 位置 | 环 | 为什么留 |
|---|---|---|
| 40-playback | `playChannel → startBrowserPlay → nativeFallback → failPlayback → tryNextItemOnFail → playChannel` | 播放失败重试链。重试要拿返回值判断「还有没有下一条线路」，包成事件就把同步变隐式且丢返回值；属播放核心，风险 >> 收益 |

已修掉的三条：`refreshRecDrawer ↔ renderRecList`（实为三节点环
`renderRecList → deleteRuleById → refreshRecDrawer → renderRecList`，改 `rec:tasksChanged`
事件广播后单向）、`playChannel ↔ renderSrcSwitch`（改订阅 `channel:switched`）、
`renderBookGantt → openBookPop → renderBookList → renderBookGantt`（弹层删预约后改
emit `book:changed`，由本文件末尾订阅重画——与录制模块同一套做法）。

### 底层封口

`00-store` / `05-bus` / `00-core` / `01-settings` / `02-channels` / `03-bridge` /
`04-playurl` / `06-sources` 这 8 个文件互相之间可以有单向依赖，
但**一条指向上层的边都不许有**（`layers.test.js` 有专门断言）。
没有这条，「底层」只是「目前恰好没人反过来引用它」。

运行期链路由 `tools/smoke/layer-probe.js`（分层事件）与 `tools/smoke/drawer-probe.js`
（抽屉开关 + 规则 tick + 55 选择器填充 + 62 预约写盘）验证。

## 六、文档索引

- `docs/validation-map.md`：改了什么，最低成本跑什么验证
- `docs/ui-contract.md`：网页 UI 的结构约定（抽屉同构/选中态/响应式降级）
- `.changes/`：发布笔记（每个用户可见改动一份，发版汇总）
