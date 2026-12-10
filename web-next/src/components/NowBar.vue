<script setup>
/* 播放信息条（B 版迁移 P3，2026-12-09）：.nowbar 的三块——当前台名 / 源切换 / 右侧控件。
 *
 * 与 Screen.vue 同一套约束：**全静态**，不引 ref，挂载一次后永不 patch。理由是这里被命令式
 * 写得更狠：
 *   - #now       26 处 textContent 直写（40-playback 起播、50-bindings 状态回写、80-watch）
 *   - #srcSwitch 由 renderSrcSwitch() 用 innerHTML='' 重造，按钮还是 createElement 出来的
 *   - 6 个控件里有 4 个的 hidden 由旧代码翻转（aiBtn 由 70-epg-ai、openVlc/openInfuse 由
 *     IS_IOS 分支、player 由 bridge 探测决定）
 * 只要模板里出现响应式数据，一次 re-render 就会把这些「旧代码写的」状态抹回初始值。
 *
 * 结构上刻意保留原样：不再加 wrapper、不动 class 名——.nowbar 是 .stage 的 flex 子项，
 * CSS（含 body.fs-mode / 窄屏媒体查询）全靠这些 class 命中，改结构等于顺手改布局。
 */
</script>

<template>
  <div class="now-main">
    <div class="now" id="now">未播放</div>
  </div>

  <div class="src-switch" id="srcSwitch"></div>

  <div class="controls">
    <button id="aiBtn" class="ctl" hidden title="AI 节目管家（对话推荐 + 一键录）">
      <span class="ctl-ico ai"><svg class="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5c.7 3.9 2.6 5.8 6.5 6.5-3.9.7-5.8 2.6-6.5 6.5-.7-3.9-2.6-5.8-6.5-6.5 3.9-.7 5.8-2.6 6.5-6.5z"/><path d="M17.5 16.5c.3 1.7 1.1 2.5 2.75 2.75-1.65.35-2.45 1.15-2.75 2.75-.3-1.6-1.1-2.4-2.75-2.75 1.65-.25 2.45-1.05 2.75-2.75z"/></svg></span><span class="ctl-label">AI 管家</span>
    </button>
    <button id="watchBtn" class="ctl" title="一起看：语音房间，房主切台全员跟随">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
      <span class="ctl-label">一起看</span>
    </button>
    <button id="epgBtn" class="ctl" title="节目单 / 回看（E）">
      <span class="ctl-ico"><svg class="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7h17M3.5 12h17M3.5 17h17"/></svg></span><span class="ctl-label">节目单</span>
    </button>
    <!-- iOS 外部播放器：VLC/Infuse 内核全格式强容错，网页点频道一键跳转（App Store 免签） -->
    <button id="openVlc" class="ctl" hidden title="用 VLC 播放">
      <span class="ctl-ico"><svg class="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 5.8v12.4L19 12z"/></svg></span><span class="ctl-label">VLC</span>
    </button>
    <button id="openInfuse" class="ctl" hidden title="用 Infuse 播放">
      <span class="ctl-ico"><svg class="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 5.8v12.4L19 12z"/></svg></span><span class="ctl-label">Infuse</span>
    </button>
    <button id="player" class="ctl primary" hidden>用 IINA 打开</button>
  </div>
</template>
