---
area: internal
type: refactor
since: v1.9.1
---

无用户可见变化（纯内部重构）。这轮不是「再拆两个文件」，而是补上解耦的另外三层：
底层大文件、加载期副作用、共享可变状态，外加一条能抓长环的闸门。

## 一、先装闸门：`0 对双向` 曾被当成 `零环`

`coupling.js` 原来只算 `A→B 且 B→A`，**等于只排除 2 节点环**。`A→B→C→A` 完全查不出来，
却被「双向依赖 0 对」这句话盖过去了。现在加了 Tarjan 强连通分量 + 3~6 节点简单环枚举，
`layers.test.js` 两条断言（`sccs` / `cycles` 必须为空）。

闸门装好第一次跑就抓到 `35 ↔ 31 ↔ 17` 三节点环，当场修掉。

## 二、`00-core.js` 667 行 → 6 个文件

58 个顶层声明、被 18 个文件依赖，里面塞了 7 类东西。按**组间引用**（不是行数）拆开，
加载顺序 = 拓扑序，组间 6 条边、0 对双向：

| 文件 | 行 | 职责 |
|---|---|---|
| `00-core.js` | 115 | `state`/`stateW` + UI 原语（`$`/`escapeHtml`/`toast`/`setOverlay`/`closeDrawer`） |
| `01-settings.js` | 49 | `settings` + `saveSettings` |
| `02-channels.js` | 206 | 清单解析、频道分类、`normName`、时间格式化 |
| `03-bridge.js` | 102 | 原生桥、外部播放器、平台检测 |
| `04-playurl.js` | 90 | 台标、默认线路、播放地址解析 |
| `06-sources.js` | 162 | 源加载与跨源聚合 |

拆分前后声明集合严格相等（58 = 58，无丢失/重复/多余）。底层 8 个文件对外**零依赖**，
这条现在是断言，不是口头约定。

## 三、`20-pwa-boot.js` 490 行 → 5 个文件

扇出最高的文件（17 个依赖），装着移动壳、密码门、启动编排、自更新、设置界面五件事：

`14-shell-mobile.js`(78) / `16-auth.js`(57) / `17-settings-ui.js`(212) /
`18-app-update.js`(67) / `20-pwa-boot.js`(91)，数字前缀即加载顺序。

两处关键搬迁：

- `showAuthGate` 改成 `showAuthGate(onPass)`：原先它内部直接调 `initApp()`，
  而 `initApp` 又要问 `authPassed()`，启动编排与密码门互咬。
- `openSourcePanel` 归位到设置界面（17）而不是源面板（35）——它做的是
  「打开设置面板 + 滚到源区块」。第一版放进 35 就造出了那个三节点环。

## 四、加载期副作用收进 `bindAll()`

`50-bindings.js` 原有 28 个顶层执行块（18 个 `addEventListener`、DOM 写入、`window.__kaitaiKey`），
与函数声明交错排列。**加载期副作用比声明依赖更硬**：声明可以晚到，执行不能。
现在该文件只声明，全部绑定收进末尾 `bindAll()`，由 `99-boot.js` 在 `boot()` 前调用一次。

边界：`cmds.on` 不进 `bindAll`——它是「声明本模块支持哪些命令」，注册瞬间不求值、
不碰 DOM，加载时登记才是对的；混进去会让菜单接线测试（运行期口径）误判。

## 五、私有状态与死代码

- `state.hls` / `state.timer` / `state.failedUrls` / `state.epgFail` 只有单个文件读写，
  归位成模块局部变量（`playerHls` / `playerTimer` / `playerFailedUrls` / `epgLoadFailed`）。
- 删掉两个从没人订阅的事件常量 `playbackStarted` / `playbackStopped`。
- `62-book` 的 UI 回流环改 emit `book:changed`，函数级白名单 4 → 3。

## 验证

单测 43/43；**31 文件 / 169 边 / 0 对双向 / 0 个强连通分量 / 0 个简单环**；
函数级环 3 个（全在白名单）；菜单接线 34↔34；
真浏览器 `health` `buttons` `layer-probe` `drawer-probe` 全绿，pageerror 0。
