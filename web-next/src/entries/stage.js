// 画面区（B 版迁移 P3）：#screen 与 #nowbar 两个挂载点。
//
// 一个产物挂两个面，因为它们同属「播放区」，而且都是纯静态骨架——
// 分成两个 artifact 只会多一次 HTTP 请求，换不来任何隔离。
//
// ⚠️ 本文件必须排在**所有 js/ 之前**（同 b-topbar / b-sidebar）。除了通用的
// 「顶层取节点会拿到 null」之外，画面区还多一条：#screen 是 mpv 层位置的来源，
// 10-mpv-pip.js 的 startMpvRectWatch() 会把 ResizeObserver 绑在它上面。
// 只要 #screen 在那一刻还不存在，观察器就绑不上，画面从此不跟窗口动。
import { createApp } from 'vue'
import Screen from '../components/Screen.vue'
import NowBar from '../components/NowBar.vue'

const screenEl = document.getElementById('screen')
if (screenEl) {
  try { createApp(Screen).mount(screenEl) } catch (e) { console.error('[stage] 画面挂载失败', e) }
}

const nowbarEl = document.getElementById('nowbar')
if (nowbarEl) {
  try { createApp(NowBar).mount(nowbarEl) } catch (e) { console.error('[stage] 信息条挂载失败', e) }
}
