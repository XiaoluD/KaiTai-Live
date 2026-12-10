<script setup>
/* 预约节目抽屉（B 版迁移 P4，2026-12-09）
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
 * 挂载方式：index.html 保留 <div class="settings-scrim" id="bookScrim" hidden></div> 作为
 * 挂载点，本组件只渲染它的**子节点**。外壳节点连同 id/class/hidden 完全由 HTML 持有，
 * 因此 openDrawer 那句 el.hidden = false 作用的对象与迁移前是同一个。
 */
</script>

<template>
  <div class="settings" role="dialog" aria-label="预约节目">
    <div class="settings-head">
      <span class="settings-title">预约节目</span>
      <button class="iconbtn" id="bookClose" aria-label="关闭">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="settings-body">
      <div class="settings-section">
        <div class="section-label">预约列表（按时间线，到点自动切台）</div>
        <div class="book-gantt" id="bookGantt" hidden></div>
        <div class="rec-list" id="bookList" hidden></div>
        <!-- 空态（2026-12-11）：与录制任务抽屉同一套三层结构（图标 / 标题 / 说明）。 -->
        <div class="rec-empty empty-block" id="bookEmpty">
          <svg class="empty-ico" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.25"/><path d="M12 7.5V12l3.25 2"/></svg>
          <div class="empty-title">还没有预约</div>
          <div class="empty-desc">下面选频道 → 点节目行 → 添加，<br>到点自动切台播放。</div>
        </div>
      </div>
      <div class="settings-section">
        <div class="section-label">添加预约</div>
        <div class="rec-rule-add">
          <select id="bookChannel" class="src-input" title="选频道"></select>
          <select id="bookDays" class="src-input" title="重复方式">
            <option value="once" selected>仅一次</option>
            <option value="all">每天</option>
            <option value="weekday">仅工作日</option>
            <option value="weekend">仅周末</option>
          </select>
          <input id="bookTime" aria-label="预约播放时间" type="time" class="src-input" value="20:00">
          <button class="btn" id="bookAddBtn">添加</button>
        </div>
        <div class="rule-epg" id="bookEpg" hidden></div>
        <div class="ai-test-status">点节目行自动填开播时间（含节目名与时长）。同时段可并存多条预约，到点播「最新添加」的那条，其余标记已跳过，可一键切过去。已播放/已跳过/已错过的预约 4 小时后自动清理。</div>
      </div>
    </div>
  </div>
</template>

<!-- 外壳不在本模板里：id="bookScrim" 那个 div.settings-scrim 由 index.html 持有（见头注释）。 -->
