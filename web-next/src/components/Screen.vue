<script setup>
/* 播放画面区（B 版迁移 P3，2026-12-09）：#screen 的全部子节点。
 *
 * ⚠️ 这个组件**刻意做成全静态**：不引 ref、不绑任何响应式数据，Vue 挂载一次后永不 patch。
 * 原因不是偷懒，是这一片被旧代码命令式写得很深：
 *   - #now          26 处（40-playback / 50-bindings / 80-watch）
 *   - #video        27 处（播放/暂停/源切换/画中画）
 *   - #pause        17 处（键位、移动端、播放状态回写）
 *   - setOverlay()  自己 innerHTML='' 重造 #overlay 内部（00-core.js）
 *   - renderSrcSwitch() 自己 innerHTML='' 重造 #srcSwitch（40-playback.js）
 *   - 50-bindings 还往 #screen 里 appendChild 一个 OSD
 * 一旦模板里出现响应式数据，任何一次 re-render 都会把旧代码写的内容抹掉/de-dup，
 * 表现是「文案闪回初始值」「OSD 消失」「播放按钮状态错乱」这类很难查的回归。
 *
 * ★ 最要命的一条：#screen 这个 div **不能被重建**。mpv 层的位置由它决定：
 *   10-mpv-pip.js 的 startMpvRectWatch() 把 ResizeObserver 绑在 #screen 上，
 *   节点被替换 = observer 盯着一个已脱离文档的旧节点，画面不再跟窗口（半截/错位）。
 *   静态组件天然满足「挂载一次、节点不变」，这也是不引入 ref 的硬理由之一。
 *
 * 事件绑定仍然归 Vue（@click 等），因为挂载时节点已存在、绑定一次即长期有效；
 * 具体行为还是调旧函数，P3 只搬结构，不搬逻辑。
 */
</script>

<template>
  <video id="video" playsinline></video>
  <!-- 视频通话 PiP 小窗：开摄像头的人浮在节目画面上（原型第 3 屏），可拖拽 -->
  <div id="watchFloat" hidden></div>
  <!-- 一起看·共享画面：成员端在此渲染房主的播放器画面（解耦路线，保留兼容） -->
  <video id="watchShareVideo" playsinline hidden></video>
  <div class="watch-share-tag" id="watchShareTag" hidden>一起看 · 房主画面</div>
  <div class="play-state" id="playState"><div class="badge" id="playStateBadge"></div></div>
  <!-- 浮层：首屏空状态就是这三块，和 A 版静态标记一致。
       注意 setOverlay()（00-core.js）会用 innerHTML='' 重造内部，之后就只剩 title+sub——
       那是既有行为，P3 不改它；这里的初始内容只负责第一帧。 -->
  <div class="overlay" id="overlay">
    <div class="ov-ico">
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4.5" width="20" height="15" rx="3"/><path d="M10 9.6v4.8l4.4-2.4z" fill="currentColor" stroke="none"/></svg>
    </div>
    <div class="ov-title">选一个频道开始</div>
    <div class="ov-sub">左侧挑选频道 · 视频流由本机直连源站</div>
  </div>
  <!-- 频道名角标：全屏时 nowbar 隐藏，频道名改显示在画面右上角（与 #now 同源，见 40-playback） -->
  <div class="screen-chip" id="screenChip" hidden></div>
  <!-- 画面内控制条（通用播放器做法）：暂停/音量/重试/画质/画中画/全屏集成到画面底部。
       按钮 id 与原先完全一致，50-bindings 的绑定不用改；自动隐藏逻辑见 pbWake。 -->
  <div class="playbar" id="playbar">
    <button id="pause" class="ctl" disabled>
      <span class="ctl-ico"><svg class="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M9.5 5.5v13M14.5 5.5v13"/></svg></span><span class="ctl-label">暂停</span>
    </button>
    <div class="volwrap" id="volwrap">
      <span id="volico" role="button" tabindex="0" title="静音（M）" aria-label="静音"></span>
      <input id="vol" type="range" min="0" max="100" value="100" aria-label="音量">
    </div>
    <span class="pb-flex"></span>
    <button id="retry" class="ctl" title="重试当前频道">
      <span class="ctl-ico"><svg class="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19.75 12a7.75 7.75 0 1 1-2.55-5.75"/><path d="M19.75 4.5v5.25H14.5"/></svg></span><span class="ctl-label">重试</span>
    </button>
    <button id="hqBtn" class="ctl" title="画质增强：关 → 标准 → 锐化（点击切换）">
      <span class="ctl-ico"><svg class="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5c.7 3.9 2.6 5.8 6.5 6.5-3.9.7-5.8 2.6-6.5 6.5-.7-3.9-2.6-5.8-6.5-6.5 3.9-.7 5.8-2.6 6.5-6.5z"/><path d="M17.5 16.5c.3 1.7 1.1 2.5 2.75 2.75-1.65.35-2.45 1.15-2.75 2.75-.3-1.6-1.1-2.4-2.75-2.75 1.65-.25 2.45-1.05 2.75-2.75z"/></svg></span><span class="ctl-label" id="hqLabel">画质</span>
    </button>
    <button id="pipBtn" class="ctl" title="画中画：悬浮小窗边看边干活（⇧⌘P）">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="12" width="7" height="5" rx="1" fill="currentColor" stroke="none"/></svg>
    </button>
    <button id="fullscreen" class="ctl" title="全屏 / 退出全屏（F）">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/></svg>
    </button>
  </div>
</template>
