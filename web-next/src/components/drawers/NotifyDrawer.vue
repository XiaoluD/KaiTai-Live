<script setup>
/* 我的任务浮层 = 预约清单 + 录制清单 + 新建入口（2026-12-13 十五改；2026-12-16 SET-VIEW 再改）
 *
 * 2026-12-16 SET-VIEW（原型 ④「预约 / 录制归位」）：
 *   - 面板标题「提醒」→「我的任务」（原型文案）；
 *   - 设置里的「预约」整页删除、录制页只留默认配置 → 「新建预约」「立即录制 / 定时录制」
 *     三张表单搬进本面板，用原生 <details> 折叠（#bookNewBox / #recNewBox）：
 *       零 JS、键盘可达、不占默认视野；展开后由既有 .set-form / .rec-rule-add 词汇排版。
 *   - ⚠️ 搬的仍是位置不是 id：#bookChannel / #bookDays / #bookTime / #bookAddBtn / #bookEpg /
 *     #ruleChannel / #ruleDays / #ruleTime / #ruleDur / #ruleAddBtn / #ruleEpg /
 *     #recDurRange / #recDurGo / #recDurLabel **一个都没改名**，62-book.js 与 60-rec.js
 *     照旧按 id 取值绑定（改名 = 被各自的 try/catch 吞掉的静默死键）。
 *   - 空态文案同步：不再指向已删除的「设置 → 预约 / 录制」。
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
  <div class="settings settings-notify" role="dialog" aria-label="我的任务">
    <div class="settings-head">
      <!-- TASK-VIEW（2026-12-17）：任务面板与设置 / 指南同构，是主界面里的停靠视图；
           左上角「返回播放」胶囊（同 #settingsClose / #gBack），关闭路径仍是 closeDrawer。 -->
      <button type="button" class="btn settings-back" id="notifyBack" aria-label="返回播放">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>
        返回播放
      </button>
      <span class="settings-title">我的任务</span>
      <button class="iconbtn" id="notifyClose" aria-label="关闭">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>

    <div class="settings-body">
      <!-- data-nsec：setNotifyPane() 靠它把对应那一段滚进视野（菜单点「录制」时
           直接落在录制清单上），不再是「切分段」——两段同时在，没有可切的。 -->
      <div class="settings-section" data-nsec="book">
        <div class="section-label">预约<span class="ntab-n" data-ncnt="book" hidden></span></div>
        <details class="nt-new" id="bookNewBox">
          <summary>＋ 新建预约</summary>
          <div class="set-form">
            <div class="rec-rule-add">
              <select id="bookChannel" class="src-input" title="选频道"></select>
              <select id="bookDays" class="src-input" title="重复方式">
                <option value="once" selected>仅一次</option>
                <option value="all">每天</option>
                <option value="weekday">仅工作日</option>
                <option value="weekend">仅周末</option>
              </select>
              <input id="bookTime" aria-label="预约播放时间" type="time" class="src-input" value="20:00">
              <button type="button" class="btn" id="bookAddBtn">添加</button>
            </div>
            <div class="rule-epg" id="bookEpg" hidden></div>
            <div class="nt-tip">点节目行自动填开播时间（含节目名与时长）。同时段可并存多条预约，到点播「最新添加」的那条。</div>
          </div>
        </details>
        <div class="rec-list" id="bookList" hidden></div>
        <div class="rec-empty empty-block" id="bookEmpty">
          <svg class="empty-ico" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.25"/><path d="M12 7.5V12l3.25 2"/></svg>
          <div class="empty-title">还没有预约</div>
          <div class="empty-desc">点上方「＋ 新建预约」添加，<br>或在节目指南里点节目行「预约」。</div>
        </div>
      </div>

      <div class="settings-section" data-nsec="rec">
        <div class="section-label">录制<span class="ntab-n" data-ncnt="rec" hidden></span></div>
        <!-- 通知权限横幅（60-rec.js 的 refreshNotifBanner 写它）：录完没提醒是系统侧静默，
             必须在这儿露出来，否则用户只会觉得「录完是哑的」。 -->
        <div class="rec-empty" id="notifBanner" hidden style="text-align:left;line-height:1.7"></div>
        <details class="nt-new" id="recNewBox">
          <summary>＋ 新建录制</summary>
          <div class="set-form">
            <div class="nt-new-sub">立即录制当前台</div>
            <div class="rec-quick">
              <input type="range" id="recDurRange" aria-label="录制时长档位" min="0" max="11" step="1" value="0">
              <div class="rec-dur-row">
                <span class="rec-dur-label" id="recDurLabel">当前台 · 不限时长（点「停止」结束）</span>
                <button type="button" class="btn ok" id="recDurGo">开始录制</button>
              </div>
              <div class="rec-dur-scale"><span>不限</span><span>30分</span><span>1时</span><span>2时</span><span>4时</span><span>8时</span><span>12时</span></div>
            </div>
            <div class="nt-new-sub">定时录制（按节目单）</div>
            <div class="rec-rule-add">
              <select id="ruleChannel" class="src-input" title="选频道"></select>
              <select id="ruleDays" class="src-input" title="重复方式">
                <option value="once" selected>仅一次</option>
                <option value="all">每天</option>
                <option value="weekday">仅工作日</option>
                <option value="weekend">仅周末</option>
              </select>
              <input id="ruleTime" aria-label="定时录制开始时间" type="time" class="src-input" value="20:00">
              <input id="ruleDur" aria-label="录制时长（分钟）" type="number" class="src-input" min="5" max="600" value="30" title="录制时长（分钟）">
              <span class="rec-rule-unit">分钟</span>
              <button type="button" class="btn" id="ruleAddBtn">添加</button>
            </div>
            <div class="rule-epg" id="ruleEpg" hidden></div>
            <div class="nt-tip">点节目行自动填开播时间；每天到点对齐节目单（±2 分钟掐头去尾）。</div>
          </div>
        </details>
        <input id="recSearch" aria-label="搜索录制任务" class="src-input" type="text" autocomplete="off"
               placeholder="搜索历史录制（节目标题 / 频道名）">
        <div class="rec-list" id="recList" style="margin-top:8px"></div>
        <div class="rec-empty empty-block" id="recEmpty">
          <svg class="empty-ico" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none"/></svg>
          <div class="empty-title">还没有录制任务</div>
          <div class="empty-desc">点上方「＋ 新建录制」立即录，<br>或在节目指南里点「录」。</div>
        </div>
      </div>
    </div>
  </div>
</template>

<!-- 外壳不在本模板里：id="notifyScrim" 那个 div.settings-scrim 由 index.html 持有（见头注释）。 -->
