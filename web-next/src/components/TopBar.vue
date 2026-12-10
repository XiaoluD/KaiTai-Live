<script setup>
/* 顶栏外壳（B 版迁移 P1，2026-12-09）。
 *
 * 三个刻意的选择：
 * 1. **不用 Tailwind / shadcn**：这一面沿用 web/styles.css 里已有的 .topbar 词汇，
 *    产物只有 Vue 运行时 + 一个组件，不把 Tailwind 预检带进线上页面（会和现有
 *    reset 打架，CSS 也会从 70KB 涨到几百 KB）。组件库留给后面新建的面。
 * 2. **id 一个不改**：railToggle / q / stageTop / bookBtn / recBtn / recBadge / gridBtn
 *    全保留。50-bindings 的 bindAll() 是按 id 取节点的，改 id 等于让功能静默失效。
 * 3. **多根节点**：模板是三个兄弟（brand / search / stage-top），挂到 header.topbar 里
 *    正好还原原来的 flex 布局；包一层 div 会把 .topbar 的 flex 子项变成一个。
 *
 * 挂载时机：产物是 classic IIFE，在 index.html 里排在 99-boot.js **之前**——
 * Vue 先渲染，bindAll() 后绑定，绑到的就是最终节点。
 *
 * **index.html 里不留同一份静态标记**：留了就是两套 DOM（旧标记被 mount 清掉，
 * 白占一份维护成本，还会诱导人去改错的那份）。b-topbar.js 缺了就当场空白，
 * 由冒烟 + "vendor 引用必须在磁盘上存在"这条单测兜住，而不是靠一份影子标记降级。
 */
// 台标必须是**运行期字符串**（:src 绑定）。写静态 src="./icons/…" 会被 @vitejs/plugin-vue
// 的 transformAssetUrls 当成模块去解析，lib 构建当场报 Module not found；
// 而这一面要的就是 web/ 目录里的真实相对路径（线上页面根目录就是 web/）。
const brandIcon = './icons/icon-192.png'
</script>

<template>
  <div class="brand">
    <button id="railToggle" class="iconbtn rail-toggle" title="频道列表" aria-label="频道列表">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
    </button>
    <img class="brand-mark" :src="brandIcon" alt="">
    <span class="brand-name">开台直播</span>
  </div>

  <div class="top-search-wrap" role="search">
    <svg class="top-search-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></svg>
    <input id="q" aria-label="搜索频道或节目" class="top-search" type="search" placeholder="搜索频道或节目" autocomplete="off">
  </div>

  <div class="stage-top" id="stageTop" hidden>
    <button id="bookBtn" class="screen-btn" title="预约节目，到点自动切台播放" aria-label="预约节目">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/></svg>
      <span class="screen-btn-label">预约</span>
    </button>
    <button id="recBtn" class="screen-btn" title="录制任务（观看与录制互不干扰）" aria-label="录制任务">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none"/></svg>
      <span class="screen-btn-label">录制</span>
      <span class="rec-badge" id="recBadge" hidden></span>
    </button>
    <button id="gridBtn" class="screen-btn" title="节目指南：多频道时间轴，一眼看清接下来演什么（⇧⌘G）" aria-label="节目指南">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16"/></svg>
      <span class="screen-btn-label">节目指南</span>
    </button>
  </div>
</template>
