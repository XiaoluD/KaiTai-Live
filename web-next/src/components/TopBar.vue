<script setup>
/* 顶栏外壳（B 版迁移 P1，2026-12-09）。
 *
 * 三个刻意的选择：
 * 1. **不用 Tailwind / shadcn**：这一面沿用 theme.css 里已有的 .topbar 词汇，
 *    产物只有 Vue 运行时 + 一个组件，不把 Tailwind 预检带进线上页面（会和现有
 *    reset 打架，CSS 也会从 70KB 涨到几百 KB）。组件库留给后面新建的面。
 * 2. **留着的 id 一个不改**：railExpand。
 *    50-bindings 的 bindAll() 与各模块都是按 id 取节点的，改 id 等于让功能静默失效。
 *    （q / aiBtn / bookBtn / recBtn / recBadge 已于 2026-12-12 十改搬去侧栏；
 *      watchBtn 十三改搬去侧栏页脚，gridBtn 十三改删除 —— 节目指南还有侧栏入口、
 *      ⇧⌘G 与菜单项三个入口，顶栏那颗是重复的。）
 * 3. **多根节点**：模板现在只有 brand 一个兄弟（十三改前是 brand / top-tools / stage-top
 *    三个），挂到 header.topbar 里正好还原 flex 布局；包一层 div 会把 .topbar 的
 *    flex 子项变成一个（现在只剩一个子项，包不包都一样 —— 但保持「模板直接产子节点」
 *    这个形状，加回工具组时不用再想一遍）。
 *
 * 挂载时机：产物是 classic IIFE，在 index.html 里排在 99-boot.js **之前**——
 * Vue 先渲染，bindAll() 后绑定，绑到的就是最终节点。
 *
 * **index.html 里不留同一份静态标记**：留了就是两套 DOM（旧标记被 mount 清掉，
 * 白占一份维护成本，还会诱导人去改错的那份）。b-topbar.js 缺了就当场空白，
 * 由冒烟 + "vendor 引用必须在磁盘上存在"这条单测兜住，而不是靠一份影子标记降级。
 *
 * 2026-12-12 顶栏重排（用户要求）：
 *   · AI 管家 / 一起看 从播放信息条右侧挪到**搜索胶囊左边**，去掉文字标签；
 *   · 预约 / 录制 / 节目指南 去掉文字标签，只留图标。
 *   五个按钮统一成 32×32 的图标按钮（.iconbtn / .screen-btn），可访问名全靠
 *   title + aria-label —— 文字没了，这两样就是唯一的名字，不能省。
 */
// 2026-12-12 三改后这里**不再需要台标路径**：左上角的 img 与「小丑鱼」都删了。
// （当初写运行期字符串而不是静态 src 的原因仍成立——静态 src 会被 plugin-vue 当模块解析，
//  lib 构建报 Module not found。以后要往顶栏加图，照这个写法来，别写 src="./…"。）
</script>

<template>
  <div class="brand">
    <!-- 2026-12-12 三改：左上角的**台标与「小丑鱼」四个字一起删掉**（用户原话
         「上边栏左上角，小丑鱼图标和『小丑鱼』四个字，全部删掉」）。
         父容器仍叫 .brand 没改名：50-bindings 不按类名取节点，改名只会让
         face-style 基线和这里的注释对不上。同理 App 图标还在 Dock 与关于面板里，
         删的只是**窗口内**的重复标识。 -->
    <!-- 2026-12-12 五改：抽屉开关搬进侧栏（用户要求「边栏管理快捷图标放到边栏左侧」），
         这里留的是它的**回程键**。
         为什么必须留一个：侧栏收起时 .rail 整块 display:none，里面那颗「收起」键
         跟着消失 —— 没有回程键的话，收起一次就再也展不开（静默死键）。
         所以两个 id、两个节点、同一件事：railToggle 在侧栏里（收起），
         railExpand 在这里（展开，只在 body.rail-collapsed 时显示）。
         ⚠️ 别为了"省一个节点"把它们合成一个 —— 一个节点不能同时待在两处。 -->
    <!-- 2026-12-17 晚：用户「上边栏，这个边栏按钮，直接删掉」—— 回程键 #railExpand 已删除。
         顶栏左上的 .brand 保留成空容器：topbar.js 断言顶栏只有一个子节点 .brand，
         且 body.mac 的 18px 左内衬（让开红绿灯）还挂在 .topbar 上，容器没了会被判成
         「顶栏剩空壳」的假红。收起频道库后的展开入口仍有三条（图标轨「频道库」键 /
         收藏·最近二次点击的展开逻辑 / 快捷键），不依赖这颗键。 -->
    <!-- 2026-12-17 晚 选型 A01「在播面包屑」：空顶栏改成在播信息行。
         左端：品牌渐变圆徽 + 台名 › 节目名 + 已播 % 胶囊。
         （2026-12-17 13:10 用户「右上角时间星期日期拿掉」→ 已删，顶栏不再有时钟/日期。）
         · 全部只读、**不放按钮** —— 不占原生拖动条（顶部 52px）的命中区，无需上报；
         · 本组件仍是「全静态、挂载一次不 patch」：值由 web/js/31-sources-ui.js 的
           renderTopNow() 命令式写入（与 #now / #nowProgA 同一套路，
           不引 ref —— 一次 re-render 会把命令式写的状态抹回初值）；
         · 随色：圆徽吃 --color-brand-from/to + brand 26% 光环，其余全是既有令牌 →
           五套皮肤 × 浅深自动跟，样式见 theme.css 末尾「A01 在播面包屑」一节。 -->
    <span class="tb-now">
      <span class="tb-logo" aria-hidden="true">
        <svg viewBox="0 0 32 24" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" fill="currentColor" d="M2 12C5 5.5 11 3.5 16 3.5c5.5 0 9.5 3 11.5 8.5-2 5.5-6 8.5-11.5 8.5C11 20.5 5 18.5 2 12Zm7.4-8.2h2.6v15.6H9.4V3.8Zm6.6-.3h2.6v16.2h-2.6V3.5ZM27 12l4.6-5.4v10.8L27 12Z"/></svg>
      </span>
      <span class="tb-chan" id="tbChan">未播放</span>
      <span class="tb-sep" id="tbSep" aria-hidden="true" hidden>›</span>
      <span class="tb-prog" id="tbProg"></span>
      <span class="tb-pct" id="tbPct" hidden></span>
    </span>
  </div>

  <!-- 2026-12-12 十三改：右端**清空了**。
       · 一起看搬进侧栏页脚（AI 管家右边，见 Sidebar.vue 的 .foot-btns）；
       · 节目指南那颗键删掉 —— 侧栏分类区本来就有 .qbtn[data-guide] 这个入口，
         加上 ⇧⌘G 与菜单项，顶栏那颗是第三个重复入口。
       于是顶栏只剩左边「品牌 + 回程键」，中间到右边整片空。
       ⚠️ 两条连带改动，别只删标记：
         ① 85-epggrid 的 setupEpgGrid() 原本第一行就 $('gridBtn').addEventListener ——
            节点没了会抛错并被它自己的 try/catch 吞掉，**后面一整个 try 块的绑定全不执行**
            （EG 抽屉的关闭键、翻日键、行渲染全部静默失效）。已改成先取再判空。
         ② 60-rec 的 setupRecording() 原本靠 $('stageTop').hidden = false 露出「画面上方工具条」，
            那个容器里只有节目指南一颗键，容器一起删了，那行也删掉。
       留着的 id 仍只有 #railExpand（回程键）。 -->
</template>
