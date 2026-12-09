---
area: internal
type: refactor
since: v1.9.3
---

无用户可见变化（顶栏长相、位置、尺寸、交互全部一致）。B 版迁移第一步：顶栏的 DOM 改由
Vue 渲染，标记源在 `web-next/src/components/TopBar.vue`，构建产物 `web/vendor/b-topbar.js`（2.95KB / gzip 1.26KB）。

为什么先拿顶栏开刀：它是一个完整的「面」——品牌 + 居中搜索 + 工具，既够小（能一晚做完并验透），
又正好压着三条最脆的线：`sendHeaderControls` 上报矩形给原生做点击穿透、`bindAll()` 按 id 绑监听、
搜索胶囊的绝对居中。这三条在 A/B 之间只要有一条走样，就是「按钮点不动 / 搜索不灵 / 顶栏偏移」这类难查的回归。

做法与守门：

- id 一个不改（`railToggle`/`q`/`stageTop`/`bookBtn`/`recBtn`/`recBadge`/`gridBtn`），旧代码零改动。
- 产物必须排在**所有 `js/` 之前**。第一版只抢在 `99-boot.js` 前，结果 `85-epggrid.js` 在文件顶层
  就 `$('gridBtn').addEventListener`，那一刻节点还不存在，抛错被它自己的 try/catch 吞了，节目指南按钮
  安静变死键。已写成单测（`b-topbar.js` 必须早于全部 `js/`）。
- `index.html` 的 `header.topbar` 留空，只当挂载点；另有一条单测禁止那 7 个 id 再出现在 html 里，
  防止有人把静态标记贴回去变成两套 DOM。
- 新增 `tools/smoke/topbar.js`（12 条断言，已挂进 `run-all.sh`）：5 个控件、id 唯一、居中偏差 0px、
  搜索 30→22→30、节目指南/预约能打开、无 pageerror。

Vue 运行时单独一份 `web/vendor/vue.runtime.global.prod.js`（115KB / gzip 43KB，runtime-only，
SFC 模板构建期已编译），后续每个面只多几 KB。
