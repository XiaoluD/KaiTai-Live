# B 版迁移计划（Vite + Vue 3 + Tailwind v4 + shadcn-vue）

状态：**已收口**（2026-12-09 起步 → 2026-12-10 随 **v1.9.3** 发布）。

P1–P7 全部完成：六个面（顶栏 / 侧栏 / 画面+控制条+信息条 / 六个抽屉）归 Vue，外观搬进主题层
（`web-next/src/theme/theme.css` → `web/vendor/b-theme.css`），A 版词汇表退场，换皮按对比度
重算色板，最后把 `web/styles.css` 整份并进主题层——**全站只剩一份手写 CSS**。

线上仍是「零构建 `web/`」那一份产物（B 版只提供构建后的 `b-*.js` 与 `b-theme.css`），
`web-next/` 不参与运行时。想复现某一步的证据：每个阶段的验收数字都在下面的记录里，
判据全部是「计算样式逐元素快照」或「可复算的对比度比值」，不靠截图肉眼看。

剩下的**已知未做**（都不影响 v1.9.3）：`App.vue` 那套 demo 视觉没有回写线上（它不进产物，
是「目标形态」的参照物）；Windows 端只验证过构建，滚动条规则在非 overlay 平台的实际观感未复核。

## 为什么这么切

旧前端 32 个全局脚本、逻辑与 DOM 强耦合（`$('id')` 到处是，绑定发生在 boot 时）。
一次性重写 = 拿播放/录制/一起看/EPG 全部功能冒险。所以按**面**切：每个面
（顶栏 / 侧栏 / 画面 / 控制条 / 信息条 / 抽屉）单独迁，迁完一个面上线一个面。

## 数据与逻辑怎么接（关键约束）

- **视图归 Vue**，旧模块继续算数：Vue 组件直接读全局 `state`，写走 `stateW.*`，
  跨层通知走 `bus.emit`（05-bus.js）。全局 `const` 在模块作用域里能按裸标识符读到，
  不需要 `window.state`。
- **DOM 归 Vue 以后，旧绑定会失效**：旧代码在 boot 时 `$('#q').addEventListener(...)`。
  所以每个面迁移时必须把该面的监听抽成具名函数（如 `onSearchInput()`），
  旧代码只调它、Vue 也调它——**监听只有一份，两个使用者**。
- **不许两套 DOM 同时在跑**：迁移一个面就在 `web/index.html` 删掉该面的旧标记，
  避免「Vue 渲染一份 + 旧代码再渲染一份」的双写地狱。

## 阶段与闸门

| 阶段 | 内容 | 完成闸门 |
|---|---|---|
| P0 ✅ | Vite 工程接通真数据：`/legacy/*` 只读中间件 + M3U 解析 + 分类计数 | 63 台/央视频 30/卫视 33，台标 59/63 加载，无 pageerror |
| P1 ✅ | 顶栏（品牌 + 居中搜索 + 工具） | `onSearchInput()` 抽出；`sendHeaderControls` 仍能收集到 5 个控件；App 内点击/输入可用 |
| P2 ✅ | 侧栏分类 + 频道卡片 | 卡片数/分类计数/收藏/键盘导航（↑↓ Enter）对齐 A 版 |
| P3 ✅ | 画面 + 控制条 + 信息条 | mpv 层级（`html.native`）不破；PiP 返回半截的回归用例（`IPTV_PIP_AT`）仍通过 |
| P4 ✅ | 抽屉（设置/录制/预约/EPG/AI/一起看） | 六个抽屉结构逐节点与改造前基线一致（372 个元素）；`DRAWER_IDS` 仍由 00-core 单点维护 |
| P5a ✅ | 主题层落地：`web-next/src/theme/theme.css` → `web/vendor/b-theme.css`（token + 顶栏）；`styles.css` 交还顶栏外观 | 顶栏 58 个元素位形（浅色+深色）计算样式与 `af73bb9` **0 处差异**；`theme-wiring.test.js` 6 例绿 |
| P5b ✅ | 侧栏 / 信息条 / 抽屉同一套做法搬进主题层 | 三面 2323 个元素位形（浅色+深色）与 `3aabd7a` **0 处差异**；`topbar-style.js` 通用化成 `face-style.js`；`theme-wiring.test.js` 8 例绿 |
| P5c ✅ | 删 `styles.css` 对应规则、A 版词汇表退场、修 `--danger` 自引用 | `styles.css` 1954 → **263 行**（只剩 reset/布局/响应式）；A 版旧名（`--bg`/`--accent`/`--fs-*`/`--r-*`/`--tx2`…）**全站零引用**；五面快照（含新增的 stage/chrome）0 处差异 |
| P6 ✅ | 换皮：按对比度审计重算浅色/深色色板，细滚动条 | 新建 `contrast.js`；浅色 13~30 处不达标 → **2062 个节点位形 0 处**；顺手修 A 版 `ec-btn.book` 深色 1.24:1（不可见） |
| P7 ✅ | 壳层归位：`styles.css` 整份并入主题层，全站只剩一份 CSS | 六面快照 **0 处差异**（并文件本该等价）；新建 `responsive.js`，五档宽度 × 13 锚点与 `e16e434` **0 处差异** |

## 工程约定

- 只有 `web-next` 有构建链；`web/` 保持零构建可直接双击打开（PWA/静态部署依赖这点）。
- 组件库只用 shadcn-vue 的**无样式基元**（Button/Input/Badge/Slider/Dialog…），
  视觉一律走 Tailwind 主题 token（`--color-brand*` / `--color-ink*` / `--color-line`），
  禁止在组件里写裸色值——tokens ratchet 扩到 `web-next/src` 后再卡。
- 关键词撞名：shadcn 的 `accent` 与主站强调色冲突，主站统一叫 `brand`（已在 P0 处理）。

### 一个面怎么落进 web/（P1 起）

```bash
cd web-next && npm run build:lib
#   web/vendor/b-topbar.js   2.95KB / gzip 1.26KB  顶栏
#   web/vendor/b-sidebar.js  5.93KB / gzip 2.46KB  侧栏：分类 + 卡片 + 页脚计数
#   web/vendor/b-stage.js    5.05KB / gzip 1.93KB  画面 + 信息条（纯静态骨架）
#   web/vendor/b-drawers.js 29.22KB / gzip 6.87KB  六个抽屉（纯静态骨架）
```

一个 mode 一个面（`--mode topbar` / `--mode sidebar` / `--mode stage` / `--mode drawers`），
`vite.lib.config.js` 里 `FACES` 表登记入口 + 产物名 + 源文件，新增一面只加一行。

- **产物提交进仓库**，和 `vendor/livekit-client.umd.js` 同样待遇。`web/` 零构建是硬约束，
  不能要求部署机跑 npm；产物第一行有 banner 写明源文件与重建命令。
- **Vue 运行时只此一份**：`web/vendor/vue.runtime.global.prod.js`（115KB / gzip 43KB，
  runtime-only，不含模板编译器——SFC 模板构建期就编译完了）。产物 `external: ['vue']`，
  每加一个面只多几 KB，不复制运行时。
- **这一面不引 `style.css`**：顶栏沿用 `web/styles.css` 现成的 `.topbar` 词汇，
  Tailwind 预检搬进线上页面会和旧 reset 打架——P5 定案：**永远不引 preflight**，
  只引 `tailwindcss/utilities.css` + `@theme` token（`styles.css` 的 `* { margin:0; padding:0 }`
  继续当唯一 reset）。`theme-wiring.test.js` 里有断言守着这条。
- **产物必须排在所有 `js/` 之前**（见下方 P1 记录里那条踩坑）。
- **`web-next/src/App.vue` 里那版顶栏不是迁移对象**：它带 Tailwind/shadcn 视觉，是 P5 的**目标形态**，
  和已上线的 `TopBar.vue`（沿用 A 版 CSS 词汇）并存。改顶栏结构改 `components/TopBar.vue`，
  只在 demo 里试视觉才动 `App.vue`——别把 demo 当线上。

## P1 记录（顶栏，2026-12-09）

做了什么：`<header class="topbar">` 的三个子块（品牌 / 居中搜索 / 工具）搬进
`web-next/src/components/TopBar.vue`，`web/index.html` 里只留 `<header class="topbar" id="topbar"></header>`
当挂载点。id 一个没改（`railToggle` / `q` / `stageTop` / `bookBtn` / `recBtn` / `recBadge` / `gridBtn`），
因为 `bindAll()` 是按 id 取节点的。

验收（1280/1440 真机尺寸，Chrome headless）：

| 项 | 结果 |
|---|---|
| 搜索胶囊居中偏差 | **0px**（宽 440，left 720 / translateX -220 @1440） |
| 品牌区左内边距 | 84px（macOS 红绿灯避让，与 A 版一致） |
| 顶栏可点击控件（`sendHeaderControls` 那套选择器） | **5 个**（railToggle / q / bookBtn / recBtn / gridBtn） |
| 控件 id 重复数 | 0（7 个 id 各 1 个节点） |
| 搜索过滤 | 央视频 30 → 输入 CCTV → 22 → 清空 → 30，`onSearchInput` 120ms 节流生效 |
| gridBtn → 节目指南 / bookBtn → 预约 | 都正常打开（证明监听绑在 Vue 渲染的节点上） |
| pageerror | 0 |

### 踩坑：排在 99-boot 之前还不够

第一版把产物放在 `85-epggrid.js` 之后、`99-boot.js` 之前，结果 `gridBtn` 点了没反应——
`85-epggrid.js` 是在**文件顶层**执行 `$('gridBtn').addEventListener`（不是 `bindAll` 里），
那一刻顶栏还没渲染，`$('gridBtn')` 为 null，抛错被它自己的 `try/catch` 吞掉，按钮安静变死键。
→ 产物必须排在**所有 `js/` 之前**。已在 `layers.test.js` 写成断言（`atBar < firstJs`），
外加一条「`header#topbar` 必须是空的、index.html 里不许再出现那 7 个 id」防双 DOM 回潮。

另一个坑：`<img src="./icons/icon-192.png">` 会被 `@vitejs/plugin-vue` 的 transformAssetUrls
当模块解析，lib 构建直接 `Module not found`。改成 `:src="brandIcon"` 绑运行期字符串。

## P2 记录（侧栏，2026-12-09）

做了什么：`<aside class="rail">` 里的三块（分类行 `#groups`、频道列表 `#list`、页脚 `#count` 等）
搬进 `web-next/src/components/Sidebar.vue`，`web/index.html` 只留 `<aside class="rail" id="rail"></aside>`。
这是全站交互最密的一块，所以**算/画彻底分开**：

| 层 | 位置 | 职责 |
|---|---|---|
| 算 | `web/js/31-sources-ui.js` 的 `railModel()` / `listModel()` | 纯数据：认识 `state`/EPG/收藏，**不碰 DOM**；顺带写 `state.activeCat` 兜底、写 `state.visibleRows`（与 DOM 同序，键盘切台/数字台号依赖） |
| 画 | `Sidebar.vue` | 只负责把模型摊成 DOM |
| 通知 | `bumpSideRender()` / `onSideRender()` | `renderGroups()` / `renderList()` 保留原名但只 bump 版本号——旧代码几十处调用点一行没改 |

**为什么不把 `state` 包成 `reactive()`**：`state` 是旧模块持有的裸对象，包成 Proxy 也观察不到
旧代码对**原引用**的写入。所以走「版本号 + 订阅」，40 多个模块零改动。

### P2b：分类区重设计（2026-12-11）

7 行竖列表（收藏 / 最近观看 / 央视频 / 卫视 / 地方台 / 港澳台 / 全部频道，每行 34px）
实测 **178px**，侧栏总宽只有 264px —— 分类一个人吃掉一屏的三分之一，频道区只剩三四张卡。
改成三段后 `#groups` 高 **74px**，省下的 104px 全给频道列表（`responsive.js` 实测
`.chans.y` 313 → 209、`.chans.h` 532 → 636）：

| 段 | 元素 | 说明 |
|---|---|---|
| ① 快捷图标 | `.quick-row > .qbtn` ×2 | 收藏 / 最近观看，只有图标 + 计数，可访问名走 `aria-label`、状态走 `aria-pressed` |
| ② 分类下拉 | `#catSel` | 原生 `<select>`；`appearance:none` + 自绘 caret，`color-scheme` 跟随主题（否则深色下弹出白菜单） |
| ③ 视图切换 | `#catView > .vbtn` ×2 | 频道区「列表 / 网格」，落 `settings.chanView`（localStorage） |

模型仍只有一个来源：`railParts()` 出 `{ quick, cats }`，`railModel()` 拼回原来的扁平数组
（收藏 + 最近观看 + 分类… + 全部频道）。**下拉只列真实分类**；收藏 / 最近观看正在生效时，
下拉里临时补一项 `option[data-quick]` 显示当前值 —— 否则下拉会显示一个与列表内容不符的
分类，那是谎报。

两个踩过的坑：
- **`curCat` 不能写成 `computed`**。`state` 是裸对象，没有响应式依赖，computed 读一次就永久
  缓存：切到卫视后下拉被强行改回央视频、点收藏图标下拉不动。改成普通函数，由依赖 `parts`
  的 `allOpts` / `selVal` 负责失效。
- **`grid-template-columns: auto-fill minmax(96px,1fr)` 在 224px 侧栏只出 1 列**：
  可用 199px，`2*96+8 = 200` 差 1px。下限降到 92 才稳（`2*92+8 = 192`）。

网格形态里「直播」胶囊与节目行都放不下（96px 卡片减掉内边距只剩 80px，两字胶囊 36px），
正在播改由卡片左上角一枚 6px 品牌色圆点表示；节目信息那一行换成频道所属分类。

验收（`tools/smoke/sidebar.js`，23 条，全绿）：

| 项 | 结果 |
|---|---|
| 分类区文字/计数 | 快捷图标与下拉选项各自与 `railModel()` 逐项一致（2026-12-11 改，见下节） |
| 卡片数 / 顺序 | 与 `listModel()` 一致（30 张），且与 `state.visibleRows` 同序同量 |
| 选中态 | 快捷图标 + 下拉选项合计恰好 1 个选中；点卡片起播后恰好 1 个 `.chan.on` |
| 搜索 | 30 → 输入 `CCTV` → 22 → 清空 → 30；无命中给空态文案 |
| 收藏 | 快捷图标上的计数 0 → 1；取消回 0（`layer-probe.js` 也盯这条链路） |
| 键盘 | `↓` 换到下一台，`.on` 跟着走 |
| 密度 | compact 48 → 40 → 48（行高由 CSS 变量驱动，Vue 只管 class） |
| 进度条 | 28 行有 `pct`，取值 0–100 |
| 首屏 | `firstChanRenderMs` 138ms（P1 基线 120ms，+15%，阈值 +20%） |
| pageerror | 0 |

### 踩坑一：`#count` 直写会被下一次 patch 覆盖

`06-sources.js` / `20-pwa-boot.js` 里有 3 处 `$('count').textContent = '聚合所有源…'`（聚合中 /
未解锁 / 失败）。`#count` 归 Vue 后这些直写会在下一次 patch 被抹掉；而让 domain 层去调 UI 层函数
又会造出 `06-sources → 31-sources-ui` 的文件级环（单测 `coupling.js` 会红）。
→ 新增事实事件 `EV.uiCount`（`ui:count`），下层 `bus.emit`，`31-sources-ui.js` 记成
`__countNote` 交给模型；`renderChannelList()` 用最终计数取代它。**分层契约仍然成立**：
下层只广播事实，怎么显示归 UI 层决定。

### 踩坑二：不要靠时间猜脚本顺序（真 bug，会偶发）

第一版初始化写的是 `if (typeof railModel === 'function') init(); else setTimeout(init, 0);`。
本地文件毫秒级加载时看不出问题，跑全量冒烟（7 个 Chrome 连发、静态服务器排队）就偶发：
`ReferenceError: categoryOrder is not defined`，侧栏永久停在「加载中…」，三套冒烟一起红、单跑又绿。

原因有两层：

1. **`setTimeout(0)` 不保证「所有 `js/` 都执行完」**。阻塞脚本**等网络**的那一小段空档里主线程是
   空闲的，已到期的定时器照跑 —— 于是 `init` 可能抢在 `31-sources-ui.js` 与 `32-prefs-domain.js`
   之间执行。
2. **光判 `railModel` 不够**：它只说明函数本身到位了，它依赖的 `categoryOrder()` / `historyRows()`
   还在**下一个文件** `32-prefs-domain.js`。

→ 改成「就绪判定 + 确定性信号 + 兜底」：`ready()` 把 `railModel` / `listModel` / `onSideRender` /
`categoryOrder` 四个一起查；首次没就绪就等 `window load`（所有经典脚本执行完才触发），
外加 16ms 轮询兜底 + `inited` 幂等闸。

回归断言 `tools/smoke/sidebar-race.js`：给 `31` / `32` 各加 300ms 网络延迟，把那个空档从毫秒级
放大到百毫秒级 —— **旧写法在这个条件下必挂（实测 0 行 / 停在「加载中…」），新写法必过**。
已并入 `run-all.sh`。

## P3 记录（画面 + 控制条 + 信息条，2026-12-09）

做了什么：`#screen` 的 8 个子节点（video / watchFloat / watchShareVideo / watchShareTag /
playState / overlay / screenChip / playbar）搬进 `Screen.vue`，`.nowbar` 的三段（当前台名 /
源切换 / 右侧 6 个控件）搬进 `NowBar.vue`，一个产物 `b-stage.js` 同时挂两个点。

**这一版组件刻意做成「全静态」**：不引 ref、不绑响应式数据，Vue 挂载一次后永不 patch。
不是省事，而是这片被旧代码命令式写得太深：`#now` 26 处、`#video` 27 处、`#pause` 17 处，
`setOverlay()` 和 `renderSrcSwitch()` 还会 `innerHTML=''` 重造内部，`50-bindings.js` 甚至往
`#screen` 里 `appendChild` 一个 OSD。模板里一旦出现响应式数据，任何一次 re-render 都会把这些
写入抹掉，症状是「文案闪回初始值 / OSD 消失 / 按钮状态错乱」——最难查的一类回归。

★ **最要命的一条：`#screen` 不能被重建**。mpv 层的位置由它决定——`10-mpv-pip.js` 的
`startMpvRectWatch()` 把 `ResizeObserver` 绑在 `#screen` 上，节点一换，观察器就盯着一个已脱离
文档的旧对象，画面从此不跟窗口（现网表现就是半截 / 错位）。静态组件天然满足「挂载一次、节点不变」。

验收（`tools/smoke/stage.js`，24 条，全绿）：

| 项 | 结果 |
|---|---|
| 画面区 8 个子节点 | 顺序与 A 版一致（video → … → playbar） |
| `#screen` 节点身份 | 启动前后**同一节点**（mpv 观察器绑定的就是它） |
| 首屏浮层 | ico / title / sub 三块齐全（空状态不再依赖静态标记） |
| 控制条 | 8 个 id 各 1；`#pause` 初始 disabled；`#vol` 0–100；`#hqLabel` 由旧代码接管 |
| 信息条 | 6 个控件各 1；`aiBtn`/`openVlc`/`openInfuse`/`player` 初始 hidden |
| 事件穿透 | 点全屏 → `body.fs-mode`；音量滑条可交互；`setPauseUI(true/false)` 双向可写 |
| 旧代码写入不被抹 | `#now` / `#srcSwitch` 内部 / `#volico` 图标写完后，跑一遍全部重算入口仍存活 |
| pageerror | 0 |

真机（App 9.9.9，`diff -r web` 与包内资源一致）：

| 项 | 结果 |
|---|---|
| 起播后画面在动 | 画面区变化占比 **0.79**（上下半 0.76 / 0.82，说明 mpv 层完整覆盖 `#screen`） |
| 未起播基线 | 0.0000（同一区域、同一指标） |
| mpv 没溢出 | 顶栏条带 / 侧栏条带 / 信息条条带变化均为 **0.0000** |
| PiP 进/出（`IPTV_PIP_AT=8`） | 进画中画时主窗 **0.0000**（画面已搬走）；返回后 **0.81**，上下半 0.83 / 0.80 —— **不半截** |
| 返回后 mpv 落点（原生日志） | `[rect] view.frame=(264,59) 1446x900 host=1710x1012` —— 正好是 `#screen` 的几何位置，rect 上报链路无偏移 |
| 返回后界面 | 侧栏 / 信息条 / 控件文字齐全，无错误浮层 |
| 旧模块写 Vue 节点 | 自检 `recBound=true aiBound=true stageHidden=false aiBtnHidden=false`：`60-rec` / `70-epg-ai` 能正常操作 Vue 渲染的 `#stageTop` 与 `#aiBtn` |

### 踩坑：两个指标都会骗人

1. **「非黑像素占比」区分不出在播没播**：App 的空状态浮层本身就是浅色，没起播也是 0.99+。
   真正能分辨的是**画面在动**——间隔 1.2s 两张截图做差分。PiP 半截的指纹也很明确：只有一半在变。
   工具见 `tools/smoke/measure_screen.py`（`ratio` / `diff --rows 2`）。
2. **首屏耗时的 120ms 基线是单次采样**，不是分布。P3 第一次量到 151ms 像是劣化 26%，
   把 P2 的 `web/` 用 `git worktree` 单独拉出来跑 5 次，实测 140/122/128/131/134（中位 131），
   P3 是 129/145/136/121/141（中位 136）——真实差异 **+3.8%**，在噪声内。
   以后这类闸门统一按「同机 median-of-5 对比」，不要拿一次的数当基线。

## P4 记录（六个抽屉，2026-12-09）

做了什么：`web/index.html` 里 440 行抽屉标记（六个 `div.settings-scrim`，含 115 个内部 id）
搬进 `web-next/src/components/drawers/*.vue` 六个组件，一个产物 `b-drawers.js` 挂六个点。

**外壳刻意留给 HTML**：`index.html` 保留
`<div class="settings-scrim" id="settingsScrim" hidden></div>`，组件只渲染它的**子节点**。
理由是外壳上的 `hidden` 就是开关状态本身——`closeDrawer(id)` 干的事就是 `el.hidden = true`，
`openDrawer` 那头散在各模块（`setSettingsOpen` / `openRecDrawer` / `openBookDrawer` /
`openAiDrawer` / `openEpgGrid` / `openWatchDrawer`）。外壳节点连同 id/class/hidden 都由 HTML 持有，
`hidden` 翻转作用的对象与迁移前是**同一个节点**，连 `drawerClosed` 事件的粒度都不用变。

模板是**脚本从 index.html 原样抽出来的**（不是手抄）。439 行手抄必错一个 id 或一个 class，
而这类错误的表现是「面板能开但某项设置点了没反应」——冒烟里最难发现的一类。

验收：

| 项 | 结果 |
|---|---|
| 结构逐节点对比（基线 `tools/test/fixtures/drawers.json`） | **372 个元素全等，0 处差异**（tag / id / class / hidden 初值 / 直接文本） |
| 抽屉内 id | 115 个，无重复 |
| 几何逐元素对比（P3 版 worktree vs P4 同机） | **2010 个元素位形 0 处差异**（rect ≤1px 容差；字号/前景/背景/display/position 逐字相等） |
| 打开函数 | 六个各用自己的入口，`before.hidden === true` → 打开 → `closeDrawer` 关闭，全绿 |
| `DRAWER_IDS` | 仍是那六个，仍只在 `00-core.js` 单点维护 |
| 内容真渲染 | 打开后旧代码填上了：`#srcList` 1 项 / `#ruleChannel` 63 项 / `#bookChannel` 63 项 / `#aiQuick` 3 项 / `#egScroll` 1 项 / `#watchLobby` 8 项 |
| 旧代码写 Vue 节点 | 点 `#setTheme` 的「深色」→ `.on` 从浅色挪到深色，`settings.theme === 'dark'` |
| Escape / 点遮罩 | Esc 关最上层；点设置遮罩空白处关闭（历史 bug 回归） |
| pageerror | 0 |
| 单测 | **69/69**（新增「抽屉只有一处标记源」，从组件源码反向扫 id，不硬编码那 115 个） |
| 首屏（同机 median-of-6 交错采样） | P3 232ms vs P4 241ms，**+3.7%**，与 P2→P3 的 +3.8% 同量级 |
| 体积账 | `index.html` 33027 → 8414 字节（−74.5%，gzip 9721 → 3450）；新增 `b-drawers.js` gzip 6771 → **总量净增约 500 字节 / 5%** |
| App 重建 | `APP_VERSION=9.9.9 ./mac-app/build.sh`，`diff -r web` 与包内资源一致，版本 9.9.9 |

真机（App 9.9.9，六抽屉逐个真点）：

| 抽屉 | 打开 | 关闭 | 备注 |
|---|---|---|---|
| 设置 | ⌘, ✅ | 点遮罩空白处 ✅ | **Esc 关不掉（见下方「既有问题」）** |
| 录制任务 | ⇧⌘T ✅ | Esc ✅ | 内容「立即录制」开了就在、关了就没 |
| 预约节目 | ⇧⌘B ✅ | Esc ✅ | 同上（「添加预约」） |
| 节目指南 | ⇧⌘G ✅ | Esc ✅ | 同上（「缩放」） |
| AI 节目管家 | 点控制条 ✅ | Esc ✅ | 标题 + 引导语 + 三个快捷问句全部渲染出来 |
| 一起看 | ⛔ 按设计拒绝 | — | 本机未配 watchApi，`openWatchDrawer` toast「未配置「一起看服务地址」—请到 设置>服务端点 填写」；浏览器内注入端点后已验证可开 |

### 踩坑：三个假红，一个真发现

1. **`openDrawer` 根本不存在**。我按记忆写了 `openDrawer(id)`，冒烟直接 `ReferenceError`。
   `00-core.js` 只有 `closeDrawer` 是通用的（配 `DRAWER_IDS` / `anyDrawerOpen` / `closeTopDrawer` /
   `hideAllDrawers`），打开一律各模块自己来。**测试走真实入口才有意义**——绕过它直接翻 `hidden`
   就等于没验「旧模块能不能操作 Vue 渲染的抽屉」。
2. **`setSettingsOpen()` 不传参会静默不动**：它有幂等闸 `if (sc.hidden === !open) return`，
   `open` 是 `undefined` 时 `!open === true`，恰好等于「已关」状态 → 直接 return。
   看着就是「点了没反应」。
3. **拿标题当 OCR 判据会被 tooltip 骗**：鼠标悬停在顶栏按钮上，WKWebView 会弹原生 tooltip，
   OCR 把人话文字也读进去 → 「Esc 之后标题还在」全是假红。换成**抽屉内容独有文字**
   （频道列表密度 / 立即录制 / 添加预约 / 缩放 / 今晚看点）后，rec/book/epggrid/ai 四条立刻转绿。
4. **`closeTopDrawer()` 一次只关一个**（`DRAWER_IDS` 里第一个开着的）。测试脚本上一轮留下的
   未关抽屉会让下一轮的 Esc 去关「别人」，症状是「这轮怎么关不掉」。测试开头必须连按 Esc 清场。
5. **几何对比要放 1px 容差**：节目指南的时间轴按「现在」滚动，跨两次测量 x 差 1px，
   2010 个元素里能刷出上千条 DIFF。位置给 ≤1px 容差、样式字段逐字相等，才是对的判据。

### 既有问题（不是 P4 引入，但该知道）

- **设置面板在 App 里 Esc 关不掉**：`⌘,` 打开后按 Esc 无效，点遮罩可以。同一份代码在浏览器里
  Esc 正常。把 P3 的旧包从废纸篓拉回来同条件复测，表现**完全一致** —— 是 WKWebView 壳层的既有差异，
  与本次迁移无关。要修的话单独开一条。
- **⇧⌘A / ⇧⌘W 到不了 App**：`main.swift` 的 `cmdShortcut` 表里这两条映射到 `ai` / `watch`，
  但真机按下去日志里连 `快捷键拦截: ai` 都没有（T / B / G 都有）。CGEvent 与人工按键是两条路，
  这里先记为疑点，建议单独排查（可能是系统级或第三方工具的快捷键冲突）。

## P5a 记录（主题层 + 顶栏，2026-12-10）

先说清 P5 到底要做什么。按原计划它是「失眠收口」：删死代码、产物进 `web/`、下线 A。
动手前先盘了一遍数据，**结论是「删死代码几乎没东西可删」**：

- `web/js` 293 个顶层函数，零引用的只有 1 个（`80-watch.js` 的 `watchStartShare`）
- `styles.css` 273 个 class 里 118 个「孤儿」基本都是 JS 字符串生成的（`src-item` / `rec-item` /
  `eg-block` 在 `35-source-panel-ui.js` / `60-rec.js` / `85-epggrid.js` 的 innerHTML 里），属假阳性

所以 P5 的真身是**视觉接管**：把 A 版的「手写 CSS 词汇」换成 B 版的「token 词汇」，
一面一面来。P5a 是顶栏。

### 为什么是 token 化 + 等价搬迁，不是直接换 Tailwind 类

对纯静态组件改 markup，我看不见的回归会很多（一个 class 少写、一个 flex 顺序变了）。
而「先证明零变化、再换皮」有硬证据：每个元素的计算样式逐字相等。
顺序也重要——**等价搬迁和换皮不能在同一步做**，否则差异分不清是搬错了还是设计改了。

### 关键决定

| 决定 | 理由 |
|---|---|
| 主题是**一份 CSS 产物**（`web/vendor/b-theme.css`），不是 runtime 注入 | `web/` 必须零构建可双击打开，主题只能是「构建期定稿、运行期只读」 |
| 不引 Tailwind preflight，只要 `utilities` + `@theme` | `styles.css` 已有自家 reset，两份 reset 互覆盖的症状是「某个面突然塌了」 |
| 产物名钉死 `b-theme.css`（`assetFileNames`） | 默认带内容 hash，`index.html` 的 `<link>` 就得跟着改 |
| `b-theme.css` 排在 `styles.css` **之前** | 两者都是无层样式，后者覆盖前者；窄屏那条 `.top-search-wrap` 媒体查询还在 `styles.css` 里 |
| 顶栏只搬**外观**，`.topbar` / `.brand` / `.stage-top` 留在 `styles.css` | 那几条是布局 + 窗口拖拽（`-webkit-app-region`）/ 52px 高 / 84px 红绿灯避让，和主题无关 |

### 验收

```
$ node tools/smoke/topbar-style.js
OK   light：29 个元素 → 0 处差异
OK   dark：29 个元素 → 0 处差异
```

基线是用 `af73bb9`（改造前）跑的 worktree 采的，所以这句话的含义是「P5a 前后零变化」。

| 项 | 结果 |
|---|---|
| 顶栏元素位形（浅色 + 深色） | 29 × 2 = 58，差异 **0 处** |
| 主题 token 与 A 版逐值相同 | 浅色 25 条 / 深色 14 条，全等 |
| `theme-wiring.test.js` | 6 例全绿（顺序 / 浅色 / 深色 / 退场 / 产物新鲜 / 无 preflight） |
| 真机 WKWebView 复核（`topbar-style-app.js`） | 样式表顺序 `b-theme.css,styles.css`；token 解析 `#fff/#1d1d1f` 与 `#171b22/#e9ecf0`；与 Chrome 基线同值 **452 项，差异 0** |
| `b-theme.css` 体积 | 17.09KB / gzip 3.65KB（含 Tailwind utilities，后续面加类不再另起文件） |

### 踩坑

1. **Vite 8 不许 CSS-only 入口配 `build.cssCodeSplit: false`**：报 `When "build.cssCodeSplit: false"
   is set, "rolldownOptions.input" should not include CSS files`。改成 `true` 即可（入口本身就是一个 css，
   不存在拆分问题）。
2. **品牌名被 token 名字坑了**：A 版 `.brand-name` 是字面 `font-size: 14px`，我按名字近义选了
   `--text-brand`（17px）。比对立刻报 18 处差异（`brand` 宽 86.56 → 98.69）。
   `--fs-brand` 是**设置面板标题**用的 17px，不是品牌名的。改回 `--text-body` 后归零。
   → **token 名字像不等于语义相同**，这类错误只有逐元素比对能抓。
3. **Tailwind v4 会摇掉没人引用的 `@theme` token**：`--text-now` / `--text-brand` / `--color-brand-from`
   在产物里根本不存在（当前没有规则用它们）。这是对的，不是构建失败——但「产物新鲜」那条断言
   因此只能验「被 `var()` 引用过的 token 必须一致」，不能验「所有 token 都在」。
4. **压缩器把颜色写法定型成别的样子**：`#ffffff` → `#fff`、`rgba(255,255,255,0.09)` → `#ffffff17`。
   比对前必须归一成 `#rrggbb(aa)`，否则会把压缩器的自由当成回归。
5. **`decls()` 解析压缩产物要补一个分号**：CSS 压缩后最后一条声明没有 `;`，正则 `[^;]+;` 会把它整条丢掉
   （`--shadow-card` 就因此假红过一次）。
6. **`html[data-theme='dark']` 被压成 `[data-theme=dark]`**：特异性从 0,1,1 降到 0,1,0。
   现在没影响（`b-theme.css` 在前，A 版那份特异性更高、同值时谁赢都一样），
   但 **P5c 删掉 A 版那份时**要记得这里是 0,1,0——只作用于 `<html>` 上的 `data-theme` 仍然是对的。
7. **切完主题立刻读计算样式，读到的是过渡起点**：`.screen-btn` 有 `transition: all 120ms`，
   在同一个 tick 里 `dataset.theme = 'dark'` 再 `getComputedStyle`，三个按钮报的还是白色背景，
   差点被当成「深色主题下按钮没换色」。真机工具里等了 320ms 才读数。
8. **`getComputedStyle` 返回的是活对象**：先把 `--color-surface` 的字符串取出来再改回主题，
   否则读到的是改回之后的值（第一次真机脚本就这么错的，深色报成 `#fff`）。

### 新增闸门

| 文件 | 作用 | 接入 |
|---|---|---|
| `tools/test/theme-wiring.test.js` | 两套词汇表逐值相同 + 引用顺序 + 产物新鲜 + 无 preflight | `tools/test/run.sh` 的 `*.test.js` 通配，自动纳入 |
| `tools/smoke/topbar-style.js` | 顶栏计算样式快照（`--write` 采基线 / `--against` 跨版本比） | `tools/smoke/run-all.sh` |
| `tools/smoke/topbar-style-app.js` | 真机 WKWebView 复核：借 `IPTV_BRIDGE_TEST`+`IPTV_EVAL` 在 App 内取同批计算样式 | 手工跑（要已构建的 App，且会占用一次 App 启动） |
| `tools/smoke/topbar-props.js` | 比对口径单点维护（`STRICT` 25 条严格 / `LOOSE` 5 条 ±1px） | 上面两个工具 require |

`mac-app/build.sh` 另加了 vendor 清单比对：`<link href="./vendor/b-theme.css">` 404 **不报错**，
页面只是少了 token 与顶栏外观——顶栏还在（布局在 `styles.css`），颜色字号退回默认，
看起来像「主题设置没生效」。这类漏打包只能靠清单比出来。

## P5b 记录（侧栏 + 控制条/信息条 + 六个抽屉，2026-12-10）

P5a 把「顶栏」这一面试通了，P5b 是把同一套做法铺到剩下三面，一次性搬完：
**侧栏 57 条 + 控制条/信息条 43 条 + 六个抽屉 242 条 + 增量补漏 18 条 = 360 条规则**，
`web/styles.css` 从 1954 行瘦到 793 行，留下的只有布局（`.topbar`/`.stage`）、reset、
画面契约（`.screen`/`.overlay`）、壳层（`.scrim`/`.toast`/`#authGate`/`#chanOsd`）、
画面下方那块 `#epg` 面板（`.epg-tl`/`.tl-*`）和一起看浮层（`#watchBar`/`#watchFloat`/`#watchFilm`）。

### 判据：计算样式逐元素快照，不是结构快照

`drawers-shape.js` 比的是结构（节点 / id / class / 文本）。搬样式时标记一个不动，
结构快照**看不见任何风险**——风险全在「值搬错了」「某条规则被别的规则盖住了」，
只有逐元素比 `getComputedStyle` 能兜住。所以把 `topbar-style.js` 通用化成
`tools/smoke/face-style.js`，一面一 fixture、一面多步骤（六个抽屉要一个个打开）。

| 面 | 元素数（每主题） | 步骤 |
|---|---|---|
| `rail` | 274 | 侧栏一次采完（分类行 / 频道卡片 / 页脚计数） |
| `now` | 25 + 27 | `#nowbar` 与 `.playbar` 分开采（两者共用 `.ctl`/`.volwrap` 一族） |
| `drawers` | 182 / 127 / 91 / 28 / 1514 / 55 | settings / rec / book / ai / epggrid / watch |

### 必须冻结墙上时间

节目指南的时间轴按「现在」排布，正在播的进度条按当前时刻算宽度。两次测量只要隔几分钟，
位置就差几像素——第一版没冻时钟，2010 个元素刷出上千条假红。

```js
await page.clock.setFixedTime(new Date('2026-12-10T01:30:00+08:00'));
```

**不能用 `page.clock.install()`**：那会把 `setTimeout` 一起冻住，App 的渲染轮询不跑，闸门直接空转。

### 验收

```
$ node tools/smoke/face-style.js --face rail      → 274 × 2 元素，0 处差异
$ node tools/smoke/face-style.js --face now       → (25 + 27) × 2，0 处差异
$ node tools/smoke/face-style.js --face drawers   → 1997 × 2，0 处差异
```

fixture 全部由 `git worktree add /tmp/kt-p5b 3aabd7a` 跑 `--write` 采（真正改造前的代码），
所以「0 处差异」的含义是 **P5b 前后零变化**，不是「自己和自己比」。

另做了一次 **P5c 预演**：临时把 A 版 `styles.css` 里的 `--surface-2` / `--accent-weak` / `--warn`
三行注释掉（模拟 P5c 删旧 token），三面重跑仍 **0 处差异**——证明这几面已经完全不靠 A 版兜底。

| 项 | 结果 |
|---|---|
| 三面元素位形（浅色 + 深色） | 2323 × 2 = 4646，差异 **0 处** |
| `b-theme.css` 体积 | 17.09KB → **51.65KB / gzip 9.83KB**（utilities 还是那一份，增量全在搬迁的规则上） |
| `styles.css` | 1954 → **793 行**（-59%） |
| `theme-wiring.test.js` | **8 例**全绿（新增「不借旧名」；退场断言从顶栏扩到三面根类） |
| `b-visual.lint.js` | 裸 hex **0**（之前 7） |

### 踩坑

1. **搬完没重建产物 → 2998 处差异**。`web/vendor/b-theme.css` 还是旧的，症状是
   `catTitle.height 34.5 → 21`、分类行位置全乱。改完 `theme.css` **必须** `npm run build:theme`。
   这也说明「产物新鲜」那条断言为什么必须存在——它是唯一能拦住「改了源码忘了构建」的东西。
2. **`--danger: var(--danger)` 是 A 版的自引用 bug**（CSS 变量环 → 无效值）。直接给 B 版浅色
   补一个真值会改变浅色下的实心红（`.src-del.armed` / `.eg-ic[data-act=rec]`）。
   → B 版浅色**也不定义** `--color-danger`，只在深色给值，并加断言钉住这个语义；修真值留给 P5c。
3. **`b-visual.lint.js` 报 7 处裸 hex，抓到一类真隐患**（见下条）。
4. **`var(--accent, #4084ff)` 这种「旧名 + 写死 fallback」是最阴的一类**：B 版页面同时加载
   `styles.css` 和 `b-theme.css`，A 版的 `:root` 还在，`--accent` 有值 → fallback 不生效 →
   **视觉完全正确、计算样式闸门也是绿的**。等 P5c 删掉 A 版 `:root`，同一行会静悄悄回落到
   那个写死的蓝 `#4084ff`，症状是「一起看抽屉建房后，邀请码从橙变蓝」，而且只有点进那个
   路由才看得见。P5b 搬抽屉时正是这么留了 14 处（`--surface-2` ×6 / `--accent-weak` ×4 /
   `--accent` ×4 / `--warn` ×1）。→ 全部换成 `--color-*` 新名，**并把「theme.css 不许引用
   A 版 token 名」写成断言**：这条靠人记不住，靠计算样式也抓不到。
5. **跨面共用的词汇会被分类脚本整块跳过**：`.epg-day-label` 长在画面下方那块 `#epg` 面板里
   （不属三面），但 EPG 网格抽屉的 `#egDayLabel` 复用了同一个 class。按「面成员表」分类时它
   整个被归为 skip，抽屉的日期胶囊就一直靠 A 版供样式。**P5c 预演时才暴露**（深色下背景从
   `rgba(255,122,84,.15)` 掉成 `rgba(64,132,255,.08)`）。→ 单条迁进主题层，A 版留注释说明去向。
   判据：**一个 class 只要有一个使用者属于已接管的面，它就必须归主题层**。
6. **通用件判定过宽会漏搬**：第一版 `GLOBAL.has(cls)` 用「任一 class 命中」，导致
   `.rec-quick .btn` 这类被本面根类圈住的规则被当成通用件跳过（漏了 17 条）。改成只看**首个** class。
7. **`box-sizing` preflight 断言误报**：`.rec-rule-add > *` 是 A 版本来就在的组件规则，不是
   preflight。判据改成「selector 全是通配符/伪元素」才算 reset。
8. **`norm()` 把 `0.10` 与 `0.1` 判成不同值**（`--player-shadow` 假红）→ 用 `Number()` 归一每个小数。

### 搬迁脚本（不入库）

分类与搬迁是两个一次性的 `/tmp` 脚本，套路记下来给 P5c 复用：

1. `classify.js`：读 `styles.css` 的顶层规则，按「面成员 class/id 表 + `GLOBAL` 通用件 + `ALLOW_CTX`」
   分到 `rail`/`now`/`drawers`/`skip`/`unknown`，输出行号区间到 `plan.json`。
2. `migrate.js`：按区间整段搬（保序、保缩进），顺手把 `var(--old)` 换成 `var(--color-*)`，
   遇到没登记的 token 直接抛错——**宁可中断，不许猜**。

★ 每次搬之前**重跑 `classify.js`**：`plan.json` 里的行号一旦过期，`migrate.js` 会拿错段落
（报「行号对不上」就是它在自保）。

### 新增闸门

| 文件 | 作用 | 接入 |
|---|---|---|
| `tools/smoke/face-style.js` | 通用逐面计算样式快照（`--face rail\|now\|drawers`，`--write` 采基线 / `--against` 跨版本比） | `tools/smoke/run-all.sh` |
| `tools/test/fixtures/face-style-{rail,now,drawers}.json` | 三面基线（180KB / 274 元素等） | 上面那个工具读 |

`topbar-props.js` 现在是**四份快照共用**的比对口径（`STRICT` 25 条严格 + `LOOSE` 5 条 ±1px），
加属性只改这一处。

## P5c 记录（A 版退场，2026-12-10）

P5a/P5b 把「外观」搬进主题层、把「色板」留在 A 版 `:root` 当兜底。P5c 干两件事：
**把剩下的外观全搬走**，然后**把兜底拆了**——A 版 `:root` 那 95 行 token 定义整段删除，
`web/styles.css` 从 793 行降到 **263 行**。

### 搬什么、留什么

147 条顶层规则里 **104 条搬走 / 42 条留下 / 2 条删除**（token 两段）。判定标准只有一条：
**这条规则管的是「长什么样」，还是「在哪、多大、什么时候显示」**。

| 留下（A 版） | 为什么 |
|---|---|
| `*` / `html,body` / `body` | reset，`styles.css` 是唯一 reset 来源（主题层不引 preflight） |
| `.topbar` / `.brand` / `.layout` / `.stage` / `.screen` | 窗口拖拽区、52px 高、红绿灯避让、**mpv 观察器的绑定点** |
| `html.native` 三条 | 原生壳的层级翻转与 `100vmax` 铺底 |
| 全部 `@media` + `body.touch` + safe-area + `body.fs-mode` | 响应式与「什么情况下显示」 |
| `[hidden] { display:none !important }` | 兜底，author 的 `display:grid` 会压过 UA 样式 |
| `.stage-top` | 顶栏工具区布局 + `-webkit-app-region: no-drag` |

其余 13 节（按钮 / 画面浮层 / 访问门 / toast / 节目单面板 / 一起看浮层 / 数字键 OSD）
连注释一起整块搬进 `theme.css`，**保序**——`.epg-tl .eg-block` 这类覆盖规则必须排在
`.eg-block` 基础规则之后。

### 38 个 token 全局改名，未登记就报错

`var(--bg)` → `var(--color-bg)`、`var(--tx2)` → `var(--color-ink-3)`、`var(--fs-brand)` →
`var(--text-brand)`…… 一共 38 个。改名脚本按**名字长度降序**替换（否则 `--line` 会吃掉
`--line-strong`），并且**遇到未登记的 `var(--x)` 直接退出**——宁可中断，不许猜。
这次跑出来「未登记：无」，说明 A 版词汇表已经被摸全了。

### 修 `--danger` 自引用（P5 唯一一处有意改视觉）

A 版 `:root` 里写着 `--danger: var(--danger)`——CSS 变量环，等于**无效值**。
后果不是报错，而是浅色下所有 `var(--danger)` **静默失效**：

| 位置 | 之前（浅色） | 现在 |
|---|---|---|
| 控制条顶缘的直播红线 | 不显示（`border-top: 2px solid` 无效） | 红色 2px，条高 76 → 78 |
| 节目单「正在播」格子文字 | 继承正文黑 | `#d93025` |
| 进度条 / 录制角标 / 删除确认 | 透明或继承 | `#d93025` |
| 访问门报错文字、通话条「离开」 | 灰/黑 | `#d93025` |

选 `#d93025`：白底上作文字 4.83:1、作底配白字 4.83:1，都过 AA；深色沿用原来的 `#ff5c5c`。
深色侧本来就是对的（那里有真值），所以深色面 **0 处差异**，只有浅色面报变化——
这也顺便验证了「差异确实只来自 danger 这一个变量」。

### 补两个面：stage + chrome

P5b 的四个面（rail / now / drawers / 顶栏）覆盖不到 P5c 搬的东西，所以新增：

| 面 | 元素数 | 覆盖 |
|---|---|---|
| `stage` | 42 | `.overlay` / `.ov-*` / `.play-state` / `.screen-chip` / `.watch-share-tag` / `#watchShareVideo` |
| `chrome` | auth 8 / watchbar 12 / **epg 28** / toast 1 | 访问门 / 通话条 / 节目单面板 / toast |

**节目单面板那 28 个元素是注入出来的**：面板内容由 `36-epg-ui.js` 按真实 EPG 数据生成，
冒烟环境没有 EPG → 默认是空壳（只采到 1 个元素，等于 P5c 搬的那 40 条 `.tl-*` 规则
一条都没被验证）。所以 step 里注入一段**同构标记**，两个版本注入同一段 HTML，
比的仍然是「同一批选择器的计算样式」。不这么做就是自欺。

### 验收

```
$ node tools/smoke/face-style.js --face stage  --against http://127.0.0.1:39119   # P5c 前的 worktree
$ node tools/smoke/face-style.js --face chrome --against http://127.0.0.1:39119
```

| 项 | 结果 |
|---|---|
| 搬迁本身的零变化（`--against a80d571`） | 四面（顶栏 / rail / now / stage / chrome）**0 处差异** |
| 修 danger 后的差异分布 | 全部落在 danger 使用点（stage 6 / auth 4 / watchbar 4 / epg 227 / playbar 5 / settings 4），深色面全 0 |
| 五面快照（新基线） | rail 274 / now 25+27 / drawers 1997 / stage 42 / chrome 49，浅色 + 深色共 **4 828 位形，0 处差异** |
| 冒烟全量 | **158 条 OK**（148 → 158，新增两面的 10 条） |
| 单测 | **78 例**（theme-wiring 8 → 9） |
| 真机 WKWebView | 顶栏 452 项 0 差异；**24 个颜色 token 逐值正确**；浅色/深色 danger `#d93025 / #ff5c5c` |
| `b-theme.css` | 51.65KB → **63.9KB / gzip 11.86KB**；`styles.css` 793 → **263 行** |

### 闸门也跟着改了两处

1. **`tokens.lint.js` 从扫一个文件改成扫两个**（`web/styles.css` + `web-next/src/theme/theme.css`）。
   外观搬到新家以后只看 `styles.css`，等于新家没人管：字号六档、圆角三档、动效 180ms
   这些 ratchet 全都会漏。token 定义取两边并集。
2. **`theme-wiring.test.js` 重写**：A 版 `:root` 没了，「逐值对照」失去对照物，
   于是把 `PAIRS` 从「对照表」改成**黑名单**（theme.css 里出现旧名就红），
   并新增三条：浅色词表齐全、深色块只许换颜色、`styles.css` 不许再定义 token + 行数上限 300。

### `App.vue` 这条待办的处置

阶段表原写「`App.vue` 的目标视觉逐面接真实状态」。核对后**不做，留给 P6**，理由：

- `App.vue` 只在 `npm run dev` 里跑（`src/main.js` → 根 `index.html`），
  `npm run build:lib` 只打包 `entries/` 下四个面，**它不进 `web/` 产物**；
- 它接的已经是真实数据（`loadChannels()` 走 `/legacy/*` 中间件 + M3U 解析），
  缺的不是「真实状态」而是「把 demo 的 Tailwind 类写回线上组件」——那是换皮，属 P6；
- 现在这一版正好是 P6 的**参照物**：同一批数据下「目标形态长什么样」的活样本。
  改它就等于把参照物拆了。

### 踩坑

1. **`playbar` 的高度会跟着 `border-top` 变**：直播红线从「不显示」变成 2px 后，
   `box-sizing: border-box` 让高度 76 → 78、y 765 → 763。这是**合理连带**，不是错位——
   但第一次看到「位置/尺寸」也报差异时容易误判成布局塌了。
2. **`@keyframes` 要跟着动画使用者一起搬**：`authShake` / `recPulse` 搬晚了，
   `.shake .auth-card` 会引用一个不存在的动画（表现是「不抖」，不报错）。
3. **`.overlay` 同时是「画面契约」的一部分**：`.screen video, .screen .overlay { inset: 0 }`
   留在 A 版（它是布局），但 `.overlay` 本体搬走了。退场断言因此要能识别
   「`body.touch` / `body.fs-mode` / `.screen` 前缀下的例外」，逐条写理由，不许空放。

## 视觉判定（P0.5，2026-12-09 第一轮）

不靠"我觉得好看"，能算的都算了一遍，结论如下：

| 问题 | 原来 | 现在 | 依据 |
|---|---|---|---|
| 字号档位 | 混用 10px | 只用 11/12/13/14/15/17 | DESIGN.md 六档，`b-visual.lint.js` 硬卡 |
| 圆角档位 | 随手 6px/12px | 只用 10/14/16 + full | 同上 |
| 层级色 | ink-3 `#737378` 与 ink-2 `#6e6e73` 几乎同色 | ink-2 `#52525a`、ink-3 `#6e6e73` | 对比度 6.3:1 / 4.7:1，肉眼可分层 |
| 强调色 | `#c94a08` 在 brand-soft 底上 4.2:1 | `#b8400a` → 5.0:1 | 13px 正文要过 AA 4.5:1 |
| 无台标回落块 | 品牌渐变（最亮处 2.6:1，白字读不清） | solid brand（5.56:1） | 同上 |
| 小字对比度审计 | — | 违规 0 条 | 遍历 DOM 算每个文本节点的实际底色 |
| 字体栈 | shadcn 默认 `Geist Variable`（没加载，落到 generic） | 产品栈 PingFang SC / SF Pro | 中文渲染不该交给 fallback |
| 滚动条 | 系统粗滚动条把卡片墙挤出一道槽 | 细滚动条、hover 显形 | 侧栏是高频滚动区 |
| 选中态 | 只有底色变化 | 底色 + 左侧 3px accent 条（与 A 版同语言） | 一眼看出当前分类 |
| 卡片 | 台标槽 32px、名字 13px 挤在 120px 里 | 台标槽 34px、名字 13/17 行高、分组 11px、LIVE 角标 | 卡片 120×92，两列不挤 |

新增闸门：`tools/test/b-visual.lint.js`（扫 `web-next/src` 的 `text-[Npx]` / `rounded-[Npx]` / 裸 hex），
已挂进 `tools/test/run.sh` 第 6 段，单测入口一次跑完 A 版与 B 版两套词汇表。

## 验证方式

```bash
# A 版（线上产物）：单测 + 冒烟 + 词汇表闸门
bash tools/test/run.sh && bash tools/smoke/run-all.sh      # 需 39107 静态服务

# B 版（迁移中）：开发服务器 + 截图断言
cd web-next && npm run dev                                  # 127.0.0.1:5199
node /tmp/shot-b.js                                         # 截图 + DOM 断言

# 主题层（P5 起）：改 web-next/src/theme/theme.css 之后**必须**重建产物（产物入库）
cd web-next && npm run build:theme                          # → web/vendor/b-theme.css
cd web-next && npm run build:all                            # b-*.js + b-theme.css 一次跑完
```

## P6 记录（换皮：按对比度重算色板，2026-12-10）

P5 的三步是「等价搬迁」，纪律是**任何视觉差异都是 bug**。P6 反过来：这里**故意改视觉**，
所以判据从「0 处差异」换成「**能算出为什么改**」——每一条改动都得有一个实测数字撑着。

### 先造闸门，再改颜色

换皮最怕的是「更好看」等于「更看不清」。所以 P6 的第一件事不是改 token，是新建
`tools/smoke/contrast.js`：遍历 DOM 里每个可见文本节点，向上找第一个不透明底色，
按 WCAG 相对亮度公式算真实比值（正文 4.5、大字 3.0）。

口径上有三处刻意保守：

- **遇到 `background-image` 一律跳过并计数**（渐变 scrim / 台标图）。算不出来就说算不出来，
  不许拿父元素的纯色猜一个数——猜到的是假绿。
- **`opacity` 链 < 1 的全部跳过**（星标 0.4 那类），因为声明色不等于渲染色。
- **半透明背景色不当作底**（`.tag-g` 的 `rgba(63,185,111,.18)`），继续往上找。
  这条会让结果**偏严**：真实底色比找到的更暗一点，所以按它过线的一定真过线。
  徽章那几个色另外手工合成了一遍（见下表）。

### 基线（改之前，浅色 13~30 处不达标）

```
FAIL light/main    13 个    FAIL light/watch  30 个     ← 其余四档 18~27 个
OK   dark/main      0 个    FAIL dark/*        1~3 个
共审计 2062 个文本节点位形（--deep 含六个抽屉）
```

根因只有 5 个 token，全是浅色侧：

| token | 原值 | 实测 | 落到哪些字上 | 新值 | 改后 |
|---|---|---|---|---|---|
| `--color-ink-2` | `#6e6e73` | 4.41:1 | 所有未选中的分类名（侧栏底 `#eeeff2`） | `#52525a` | 6.73:1 |
| `--color-ink-3` | `#737378` | 4.10:1 | 「分类」/「频道」/「显示 30 / 61 个频道」/ 5 个计数 | `#6b6b70` | 4.61:1 |
| `--color-brand` | `#c94a08` | 4.09:1 | 选中的分类名「央视频」+ 它的计数 | `#b8400a` | 4.84:1 |
| `--color-ok` | `#34a853` | 3.06:1 | `.src-tag.def`「默认线路」 | `#137333` | 5.95:1（白卡） |
| `--color-warn` | `#e8a33d` | **1.98:1** | `.tag-o`「好友没装 App」/ 收藏星标 | `#8a5a00` | 4.83:1（合成底） |

深色侧只有一处：`--color-ink-3` `#7e8798` 在 `--color-surface-2 #1f2530` 上 4.25:1
（`.src-tag`「内置」、空态文案）→ `#868f9f` = 4.72:1。

### 两个「表里没写、但实测更严」的判断

1. **`ink-3` 没照抄 DESIGN.md 的 `#6e6e73`。** 表里那个 4.7:1 是**按白底**算的；
   线上 `ink-3` 的主战场是侧栏底 `#eeeff2`（4.41）和卡片底 `#f0f0f3`（4.46），都不够。
   取 `#6b6b70` 后两处都过（4.61 / 4.66）。差 3 个灰阶，肉眼分不出，但闸门分得出。
2. **`ok` / `warn` 按「合成底」选值，不按白底。** `.tag-g` / `.tag-o` 自带一层 18% 的同色底，
   白底过线不代表徽章上过线：`#147a34` 白底 5.44 但在 tag-g 合成底上只有 4.31 →
   再压一档到 `#137333`（4.72）。`warn` 同理 `#96600a`（4.60）不够 → `#8a5a00`（4.83）。

### 顺手抓到 A 版一个真 bug

`html[data-theme='dark'] .ec-btn { background: var(--color-surface-2) }` 是个**空操作**
（基础规则用的就是这个 token），但它的特异性 0,2,1 **压过了 `.ec-btn.book` 的 0,2,0**——
于是深色下 EPG 网格里「预约」按钮的底被换成深灰，字还是 `--color-on-brand`（`#0e1014`），
实测 **1.24:1**，等于看不见。这条从 `cb51d92`（2026-11 做节目单三件套时）就带着，
一直没人发现，P6 的对比度闸门第一次跑就把它照出来了。删掉那行即可（基础规则自带主题感知）。

### 换皮清单：表里的 10 条，落了 5 条、明确不做 5 条

| 视觉判定表条目 | 处置 | 理由 |
|---|---|---|
| 层级色分层 / 强调色 / 小字对比度 | ✅ 已落 | 见上表，实测驱动 |
| 字体栈 PingFang SC / SF Pro | ✅ 本来就有 | `body` 的 `font` 简写里早就是这个栈，表里指的是 demo 的 Geist 回落 |
| 滚动条细化 | ✅ 已落 | 只给**真的会滚**的 9 个容器上样式，不用 `*`（`.stage`/`.screen` 的宽度牵着 mpv 观察器） |
| 选中态左侧 3px accent 条 | ✅ 本来就有 | `.sources .src.on::before`，A 版同语言 |
| 字号六档 / 圆角三档 | ✅ 闸门在管 | `tokens.lint` + `b-visual.lint` 都是硬卡 0 |
| 无台标回落块改 solid brand | ❌ 不做（不存在） | 线上卡片台标是 `<img>`（`ChanLogo.vue`，失败就保持隐藏、**块留着占位但没有文字**），表里那条说的是 P0.5 demo 的块，线上没有对应物 |
| 卡片台标槽 34px | ❌ 不做 | 线上槽是 48×32（`ChanLogo` 的 img 盒），34px 是 demo 那套 120×92 卡片的尺寸，套过来是缩小 |
| `App.vue` 接目标视觉 | ❌ 不做 | 只在 `npm run dev` 跑，不进 `web/` 产物；它仍是「目标形态」的活参照物 |

### 验收

| 项 | 结果 |
|---|---|
| 对比度审计（浅+深 × 7 面） | **2062 个节点位形，0 处低于标准**（改前 13~30 处/面） |
| 六面快照 | 故意改视觉 → `--write` 重采基线（rail 274 / now 52 / drawers 1997 / stage 42 / chrome 49 / 顶栏 29） |
| 响应式几何（五档宽度） | 与改皮前 `e16e434` **0 处差异**（滚动条在 headless 里是 overlay，不吃布局） |
| 单测 | **78 例**（theme-wiring 9 → 10，新增「文字色在它真实的底上必须过 AA」） |
| 冒烟 | `run-all.sh` 全绿（新增 contrast 一步） |
| `b-theme.css` | 71.05KB / gzip 13.01KB（P7 并入壳层后的体积） |

新单测（纯 node，不用浏览器）和浏览器审计是**两个口径**：前者按 token 组合算，
跑 `run.sh` 就执行，能把「有人手滑把 ink-3 改浅」挡在本地；后者按每个节点的真实底色算。
两者的交集才是可信的。

## P7 记录（壳层归位：一份 CSS，2026-12-10）

### 为什么要并

`b-theme.css` 和 `styles.css` 都是**无层样式**（没有 `@layer`），谁写在后面谁赢。
这条约束只能靠人记：`theme-wiring.test.js` 里专门有一条断言盯着「b-theme.css 必须排在
styles.css 之前」，注释写着理由。P5c 分析 `.epg-day-label` 时就是被它绊了一次
（同一个 class 在画面侧 `#epg` 和 EPG 抽屉里各有一份样式，谁在后面谁说话）。

并成一份之后，「顺序」由文件本身定义，`index.html` 只剩一个 `<link>`，
`web/` 下也不再有第二份手写 CSS。

### 怎么并（关键：位置 = 旧加载顺序）

原 `styles.css` 的 263 行**整份搬到 `theme.css` 末尾**，因为原来的加载顺序就是
「主题层在前、壳层在后」。这一条不能反：`.brand-name` 在 `@media (max-width:1080px)`
里是 `display:none`，而主题层也有一条 `.brand-name`——两者特异性都是 0,1,0，
谁在后面谁赢。搬错位置，1080 以下品牌文案就会重新冒出来。

搬的时候只删了 8 个**已经空掉**的段标题（`/* ---------- 播放信息条 ---------- */` 这类，
规则早在 P5b/P5c 搬走了），规则一字未改。

留下的理由也重新写了一遍：判据不是「像不像外观」，而是**改了它会不会牵动原生侧**。
reset、窗口契约（拖拽区 52px / 红绿灯 84px / safe-area）、三条响应式断点、
`html.native` 的层级翻转、`.screen` 的定位基准（`10-mpv-pip.js` 的 ResizeObserver 绑在它上面）
——这些一动，画面位置或窗口行为就跟着变，换皮不该牵连它们。

### 新增闸门：`tools/smoke/responsive.js`

六面快照全在 1440×900 采，`@media` 里的规则**一条都没进过闸门**。并入时三条断点
换了宿主（还多了一层压缩），"值没改"这话在窄屏上没人验过就等于没说。

- 五档宽度：1440 / 1080（侧栏收窄临界）/ 960 / 700 / 390（iPhone）
- 13 个布局契约锚点：`.topbar` / `.layout` / `.rail` / `.stage` / `.screen` / `.chans` /
  `.brand` / `.brand-name` / `.top-search-wrap` / `.stage-top` / `.rail-toggle` / `.groups` / `aside`
- **只比几何**（rect / display / position / flex / padding / overflow / 字号 / 圆角），
  不比颜色：A/B 两份代码常带配色差异，混着看会把布局差异淹掉

先拿它 A/B 了 `e16e434`（改皮前的 worktree，另起 39119）：**五档 0 处差异**，
再 `--write` 采成基线入库。以后改任何响应式规则，这条会立刻报是哪一档、哪个锚点、哪个属性。

### 验收

| 项 | 结果 |
|---|---|
| 六面快照 | **0 处差异**（并文件本该等价——有差异就说明搬错位置了） |
| 响应式几何 | 五档 × 13 锚点，与 `e16e434` **0 处差异** |
| 对比度审计 | 仍全绿（合并没动任何颜色） |
| 单测 | 78 例；`theme-wiring` 改成「只引一份样式」「styles.css 不许复活」「产物只有一份 reset」三条 |
| `tokens.lint` | 只扫一个文件（`theme.css`），五类 ratchet 仍全 0 |
| 真机 WKWebView | 顶栏 **452 项同值 0 差异**；24 个颜色 token 逐值正确；样式表断言改成 `b-theme.css` 一份 |

### 真机复核顺手修掉了闸门自己的一个缺陷

第一次跑真机是红的：深色下三个 `.screen-btn`、`gridBtn`（连它里面的 `svg/path/circle` 继承色）
一共 35 处报成**浅色值**，看着像「主题没生效」。

查下来不是代码问题，是**取样方式**问题：那一刻 `document.visibilityState === 'hidden'`
（App 刚启动、没抢到前台），而 **WebKit 在不可见的 WebView 里根本不推进 CSS 过渡**——
`.screen-btn` 有 `transition: all .12s`、`.iconbtn` 有 `.15s`，等 320ms（脚本原来的做法）
甚至等 1.2s，`getComputedStyle` 读到的都还是**过渡起点**。改成注入
`*{transition:none!important}` 再读、读完撤掉，立刻全绿——说明代码本来是对的。

教训记在这里：**闸门读的应该是「层叠算出来的终值」，任何带 transition 的属性在
不可见 WebView 里都是不可测的。** 以后再有「真机某个颜色不对、Chrome 对」的现象，
先看 `visibilityState`，别急着怀疑 token。

### 没做的

- **macOS 的滚动条本身是 overlay**：不滚动时宽度为 0，所以「细滚动条」在 headless 和
  真机上都不改变布局（响应式几何 0 处差异就是这个原因）。规则的作用是「滚动时别用 15px 粗条」，
  以及 Windows 端（非 overlay）不会再多挤一道槽。
