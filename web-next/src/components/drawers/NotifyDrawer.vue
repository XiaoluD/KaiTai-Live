<script setup>
/* 提醒浮层 = 预约清单 + 录制清单（2026-12-13 十五改）
 *
 * 用户：「提醒那里太复杂了，其实只需要点击图标后，挨着图标打开一个右侧弹出框。
 * 长宽恒定，适当长一点。在这里列出预约和录制清单就好。」
 *
 * 于是这一版做的是**减法**，三层都缩了：
 *   1. 外壳：从 860 宽的居中抽屉 → 贴着侧栏铃铛右侧的浮层（400×600 恒定，见 theme.css
 *      的 `#notifyScrim .settings-notify`）。定位由 00-core.js 的 placeNotifyPopup() 算，
 *      因为铃铛的 x 取决于可拖宽的 --rail-w、y 取决于侧栏头顶那一行的实际排版。
 *   2. 结构：顶部分段（预约/录制）撤了，两段直接上下摞着 —— 一屏就能扫完「今天要播什么、
 *      正在录什么」，不用先点一下才知道另一段有几条。
 *   3. 内容：只剩两个清单。三段表单（添加预约 / 立即录制 / 定时录制）与两段长说明
 *      **搬进设置面板**（预约页 / 录制页）—— 表单是「配置」，清单是「状态」，
 *      两者混在一个弹出框里正是用户说的「太复杂」。
 *
 * ⚠️ 搬的是位置，不是 id：#bookChannel / #bookDays / #bookTime / #bookAddBtn / #bookEpg /
 * #ruleChannel / #ruleDays / #ruleTime / #ruleDur / #ruleAddBtn / #ruleEpg /
 * #recDurRange / #recDurGo / #recDurLabel / #bookGantt **一个都没改名**，
 * 62-book.js 与 60-rec.js 照旧按 id 取值绑定（改名就是静默死键：被各自的 try/catch 吞掉，
 * 控制台干净）。本模板里留下的是清单三件套 + 录制搜索框。
 *
 * 为什么 #bookGantt 留在设置页而不在这里：那条时间线按 12 小时轴画块、块最小 56–144px，
 * 400px 宽会挤成一层叠一层。清单（#bookList）才是窄宽度下的正确形态。
 *
 * 与其它抽屉一样：全静态、不引 ref。列表内容由 60-rec.js / 62-book.js 的 render 函数
 * innerHTML 重造，控件状态由旧代码逐个改写 —— 模板上一旦挂响应式数据，一次 re-render
 * 就会把这些命令式写入抹回初始值。
 *
 * 挂载方式：index.html 保留 <div class="settings-scrim" id="notifyScrim" hidden></div>，
 * 本组件只渲染它的子节点；外壳节点连同 id/class/hidden 由 HTML 持有。
 */
</script>

<template>
  <div class="settings settings-notify" role="dialog" aria-label="提醒">
    <div class="settings-head">
      <span class="settings-title">提醒</span>
      <button class="iconbtn" id="notifyClose" aria-label="关闭">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>

    <div class="settings-body">
      <!-- data-nsec：setNotifyPane() 靠它把对应那一段滚进视野（菜单点「录制」时
           直接落在录制清单上），不再是「切分段」——两段同时在，没有可切的。 -->
      <div class="settings-section" data-nsec="book">
        <div class="section-label">预约<span class="ntab-n" data-ncnt="book" hidden></span></div>
        <div class="rec-list" id="bookList" hidden></div>
        <div class="rec-empty empty-block" id="bookEmpty">
          <svg class="empty-ico" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.25"/><path d="M12 7.5V12l3.25 2"/></svg>
          <div class="empty-title">还没有预约</div>
          <div class="empty-desc">在设置 → 预约里添加，<br>或在节目单里点节目行预约。</div>
        </div>
      </div>

      <div class="settings-section" data-nsec="rec">
        <div class="section-label">录制<span class="ntab-n" data-ncnt="rec" hidden></span></div>
        <!-- 通知权限横幅（60-rec.js 的 refreshNotifBanner 写它）：录完没提醒是系统侧静默，
             必须在这儿露出来，否则用户只会觉得「录完是哑的」。 -->
        <div class="rec-empty" id="notifBanner" hidden style="text-align:left;line-height:1.7"></div>
        <input id="recSearch" aria-label="搜索录制任务" class="src-input" type="text" autocomplete="off"
               placeholder="搜索历史录制（节目标题 / 频道名）">
        <div class="rec-list" id="recList" style="margin-top:8px"></div>
        <div class="rec-empty empty-block" id="recEmpty">
          <svg class="empty-ico" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none"/></svg>
          <div class="empty-title">还没有录制任务</div>
          <div class="empty-desc">在设置 → 录制里立即录制，<br>或在节目单里点「录」。</div>
        </div>
      </div>
    </div>
  </div>
</template>

<!-- 外壳不在本模板里：id="notifyScrim" 那个 div.settings-scrim 由 index.html 持有（见头注释）。 -->
