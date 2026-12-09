# B 版迁移计划（Vite + Vue 3 + Tailwind v4 + shadcn-vue）

状态：**进行中**（2026-12-09 起步）。A 版（零构建 `web/`）仍是线上唯一产物，B 版在
`web-next/` 里并行推进，逐面接管，任何一步都不允许把 A 版弄坏。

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
| P4 | 抽屉（设置/录制/预约/EPG/AI/一起看） | 每个抽屉一条冒烟断言；`DRAWER_IDS` 仍由 00-core 单点维护 |
| P5 | 收口 | 删除 `web/js/*` 中已无人调用的渲染函数；`web-next` 构建产物进 `web/`，`build.sh` 一并打包；A/B 双跑一周后下线 A |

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
```

一个 mode 一个面（`--mode topbar` / `--mode sidebar`），`vite.lib.config.js` 里 `FACES` 表登记
入口 + 产物名 + 源文件，新增一面只加一行。

- **产物提交进仓库**，和 `vendor/livekit-client.umd.js` 同样待遇。`web/` 零构建是硬约束，
  不能要求部署机跑 npm；产物第一行有 banner 写明源文件与重建命令。
- **Vue 运行时只此一份**：`web/vendor/vue.runtime.global.prod.js`（115KB / gzip 43KB，
  runtime-only，不含模板编译器——SFC 模板构建期就编译完了）。产物 `external: ['vue']`，
  每加一个面只多几 KB，不复制运行时。
- **这一面不引 `style.css`**：顶栏沿用 `web/styles.css` 现成的 `.topbar` 词汇，
  Tailwind 预检搬进线上页面会和旧 reset 打架，留到 P5 换视觉时一起上。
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

验收（`tools/smoke/sidebar.js`，23 条，全绿）：

| 项 | 结果 |
|---|---|
| 分类行文字/计数 | 与 `railModel()` 逐项一致（5 行，含 ★ 收藏 / 最近观看 / 全部频道） |
| 卡片数 / 顺序 | 与 `listModel()` 一致（30 张），且与 `state.visibleRows` 同序同量 |
| 选中态 | 恰好 1 个 `.gitem.on`；点卡片起播后恰好 1 个 `.chan.on` |
| 搜索 | 30 → 输入 `CCTV` → 22 → 清空 → 30；无命中给空态文案 |
| 收藏 | 分类行计数 0 → 1；取消回 0（`layer-probe.js` 也盯这条链路） |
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
```
