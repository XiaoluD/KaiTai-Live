// 六个抽屉（B 版迁移 P4）：settingsScrim / recScrim / bookScrim / aiScrim /
// epgGridScrim / watchScrim 各挂一个全静态组件。
//
// 一个产物挂六个面，理由同 stage.js：它们都是纯静态骨架，拆成六个 artifact
// 只是多五次 HTTP 请求，换不来任何隔离（而且六个文件一起改、一起发）。
//
// ⚠️ 本文件必须排在**所有 js/ 之前**（同 b-topbar / b-sidebar / b-stage）。
// 抽屉里 115 个 id 全被旧代码在文件顶层按 id 取节点（17-settings-ui 绑 settingsClose、
// 60-rec 绑 recScrim 的遮罩点击、85-epggrid 顶层 addEventListener …），
// 晚一步就是「面板能开但某项点了没反应」——那种被自己 try/catch 吞掉的死键。
//
// 挂载点是 index.html 里保留的空壳 <div class="settings-scrim" id="X" hidden>：
// 外壳节点与 id/class/hidden 由 HTML 持有，组件只填它的子节点。所以
// openDrawer('X') 里那句 el.hidden = false 作用的对象，与迁移前是同一个节点。
import { createApp } from 'vue'
import SettingsDrawer from '../components/drawers/SettingsDrawer.vue'
import RecDrawer from '../components/drawers/RecDrawer.vue'
import BookDrawer from '../components/drawers/BookDrawer.vue'
import AiDrawer from '../components/drawers/AiDrawer.vue'
import EpgGridDrawer from '../components/drawers/EpgGridDrawer.vue'
import WatchDrawer from '../components/drawers/WatchDrawer.vue'

const MOUNTS = [
  ['settingsScrim', SettingsDrawer, '设置面板'],
  ['recScrim', RecDrawer, '录制任务'],
  ['bookScrim', BookDrawer, '预约节目'],
  ['aiScrim', AiDrawer, 'AI 节目管家'],
  ['epgGridScrim', EpgGridDrawer, '节目指南'],
  ['watchScrim', WatchDrawer, '一起看'],
]

for (const [id, comp, label] of MOUNTS) {
  const el = document.getElementById(id)
  if (!el) { console.error('[drawers] 缺挂载点 #' + id + '（' + label + '），index.html 被改坏了'); continue }
  try {
    createApp(comp).mount(el)
  } catch (e) {
    console.error('[drawers] ' + label + '挂载失败', e)
  }
}
