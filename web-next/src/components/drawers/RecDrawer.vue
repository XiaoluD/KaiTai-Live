<script setup>
/* 录制任务抽屉（B 版迁移 P4，2026-12-09）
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
 * 挂载方式：index.html 保留 <div class="settings-scrim" id="recScrim" hidden></div> 作为
 * 挂载点，本组件只渲染它的**子节点**。外壳节点连同 id/class/hidden 完全由 HTML 持有，
 * 因此 openDrawer 那句 el.hidden = false 作用的对象与迁移前是同一个。
 */
</script>

<template>
  <div class="settings" role="dialog" aria-label="录制任务">
    <div class="settings-head">
      <span class="settings-title">录制任务</span>
      <button class="iconbtn" id="recClose" aria-label="关闭">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="settings-body">
      <div class="settings-section">
        <div class="section-label">任务列表</div>
        <div class="rec-empty" id="notifBanner" hidden style="text-align:left;line-height:1.7"></div>
        <input id="recSearch" aria-label="搜索录制任务" class="src-input" type="text" autocomplete="off"
               placeholder="搜索历史录制（节目标题 / 频道名）">
        <div class="rec-list" id="recList" style="margin-top:8px"></div>
        <!-- 空态（2026-12-11）：原来是一句话 + <br> 硬换行，容器一窄"标题"就折成两行、
             说明只剩半句。改成 图标 / 标题 / 说明 三层固定结构，换行由 max-width 决定。 -->
        <div class="rec-empty empty-block" id="recEmpty">
          <svg class="empty-ico" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none"/></svg>
          <div class="empty-title">还没有录制任务</div>
          <div class="empty-desc">在节目单里点「录」即可创建，<br>或点下方立即录制。</div>
        </div>
      </div>
      <div class="settings-section">
        <div class="section-label">立即录制</div>
        <div class="rec-quick">
          <input type="range" id="recDurRange" aria-label="录制时长档位" min="0" max="11" step="1" value="0">
          <div class="rec-dur-row">
            <span class="rec-dur-label" id="recDurLabel">当前台 · 不限时长（点「停止」结束）</span>
            <button class="btn ok" id="recDurGo">开始录制</button>
          </div>
          <div class="rec-dur-scale"><span>不限</span><span>30分</span><span>1时</span><span>2时</span><span>4时</span><span>8时</span><span>12时</span></div>
        </div>
      </div>
      <div class="settings-section">
        <div class="section-label">定时录制（按节目单）</div>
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
          <button class="btn" id="ruleAddBtn">添加</button>
        </div>
        <div class="rule-epg" id="ruleEpg" hidden></div>
        <div class="ai-test-status">点节目行自动填开播时间；每天到点对齐节目单（±2 分钟掐头去尾）。需 App 开播前处于运行状态。</div>
      </div>
      <div class="settings-section">
        <div class="section-label">录制设置</div>
        <div class="row">
          <div class="row-label">保存格式<em>mp4 无损转封装；ts 原样流拷贝，零 CPU</em></div>
          <div class="seg" id="recFormat">
            <button data-v="mp4">mp4</button>
            <button data-v="ts">ts</button>
          </div>
        </div>
        <div class="row">
          <div class="row-label">保存位置<em id="recDirLabel">~/Downloads/Movies/开台录制/按频道分目录</em></div>
          <div class="ai-test-row">
            <button class="btn" id="recPickDirBtn">更改…</button>
            <button class="btn" id="recDirResetBtn" hidden>恢复默认</button>
          </div>
        </div>
        <div class="row">
          <div class="row-label">录制后压缩<em>HEVC 1080p 硬件转码，体积约减半；需等转码完成，画质略有折损</em></div>
          <button class="switch" id="recCompress" role="switch" aria-checked="false"><span></span></button>
        </div>
      </div>
    </div>
  </div>
</template>

<!-- 外壳不在本模板里：id="recScrim" 那个 div.settings-scrim 由 index.html 持有（见头注释）。 -->
