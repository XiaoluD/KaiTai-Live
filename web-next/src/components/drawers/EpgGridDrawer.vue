<script setup>
/* 节目指南（多频道时间轴）抽屉（B 版迁移 P4，2026-12-09）
 *
 * 本组件的模板是**从 web/index.html 原样抽出来的**，一个字符都没改：
 * class / id / hidden 初值 / 行内 style 全是旧代码按 id 取值在用的契约
 * （工具/单测：tools/smoke/drawers-shape.js 与基线 tools/test/fixtures/drawers.json
 *   逐节点比对，372 个元素全等才算过）。
 *
 * 为什么全静态、不引 ref：
 *   - scrim 的 hidden 由 00-core.js 的 openDrawer/closeDrawer 翻转，不是数据驱动；
 *   - 抽屉内十余个容器（#srcList / #recList / #ruleChannel / #egGrid / #watchMembers /
 *     #aiMsgs / #aiPresets …）由旧代码 innerHTML='' 重造；
 *   - 控件状态（.seg 的 .on、.switch 的 aria-checked、滑杆文案）由旧代码逐个改写。
 * 只要模板里出现响应式数据，一次 re-render 就会把这些命令式写入抹回初始值。
 *
 * 挂载方式：index.html 保留 <div class="settings-scrim" id="epgGridScrim" hidden></div> 作为
 * 挂载点，本组件只渲染它的**子节点**。外壳节点连同 id/class/hidden 完全由 HTML 持有，
 * 因此 openDrawer 那句 el.hidden = false 作用的对象与迁移前是同一个。
 */
</script>

<template>
  <div class="settings epg-grid-panel" role="dialog" aria-label="节目指南">
    <div class="settings-head">
      <span class="settings-title">节目指南 · <span id="egCatName" class="eg-cat-name"></span></span>
      <div class="eg-tools">
        <button class="ec-btn day-nav" id="egDayPrev" title="前一天">‹</button>
        <span class="epg-day-label" id="egDayLabel">今天</span>
        <button class="ec-btn day-nav" id="egDayNext" title="后一天">›</button>
        <button class="ec-btn" id="egZoom" title="缩放：切粗/细时间粒度">缩放</button>
        <button class="ec-btn" id="egNowBtn" title="跳到现在时刻">现在</button>
      </div>
      <button class="iconbtn" id="egClose" aria-label="关闭">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="eg-scroll" id="egScroll">
      <div class="eg-grid" id="egGrid"></div>
    </div>
    <div class="eg-detail" id="egDetail" hidden></div>
  </div>
</template>

<!-- 外壳不在本模板里：id="epgGridScrim" 那个 div.settings-scrim 由 index.html 持有（见头注释）。 -->
