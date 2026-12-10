<script setup>
/* AI 节目管家抽屉（B 版迁移 P4，2026-12-09）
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
 * 挂载方式：index.html 保留 <div class="settings-scrim" id="aiScrim" hidden></div> 作为
 * 挂载点，本组件只渲染它的**子节点**。外壳节点连同 id/class/hidden 完全由 HTML 持有，
 * 因此 openDrawer 那句 el.hidden = false 作用的对象与迁移前是同一个。
 */
</script>

<template>
  <div class="settings" role="dialog" aria-label="AI 节目管家">
    <div class="settings-head">
      <span class="settings-title">AI 节目管家</span>
      <div class="ai-model-row">
        <select id="aiModelSel" class="src-input" title="选择模型（从接口获取）">
          <option value="">模型：未配置</option>
        </select>
        <button class="iconbtn" id="aiModelRefresh" title="从接口获取模型列表" aria-label="刷新模型列表">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
        </button>
        <button class="iconbtn" id="aiClear" title="清空会话记录" aria-label="清空会话记录">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V6"/></svg>
        </button>
      </div>
      <button class="iconbtn" id="aiClose" aria-label="关闭">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="settings-body ai-body">
      <div class="ai-msgs" id="aiMsgs"></div>
      <div class="ai-quick" id="aiQuick">
        <button data-q="今晚有什么值得看的节目？推荐几个">今晚看点</button>
        <button data-q="现在各台都在播什么？">正在播</button>
        <button data-q="明天有什么体育比赛？帮我记一下">明天体育</button>
      </div>
      <div class="ai-input-row">
        <textarea id="aiInput" class="src-input" rows="3" autocomplete="off"
               placeholder="比如「今晚有什么好看的纪录片？帮我录上」或「帮我把 XX 台的 XX 预约一下」"></textarea>
        <button class="btn ok" id="aiSend">发送</button>
      </div>
      <div class="ai-hint" id="aiHint"></div>
    </div>
  </div>
</template>

<!-- 外壳不在本模板里：id="aiScrim" 那个 div.settings-scrim 由 index.html 持有（见头注释）。 -->
