/* P2 产物入口：把 Sidebar 挂进线上页面的 aside#rail。
 *
 * 与顶栏同一个套路：IIFE、external vue、排在所有 js/ 之前。
 * 顺序理由更硬：17-settings-ui 在文件顶层给 #settingsBtn 挂 click 监听，
 * 35-source-panel-ui 顶层读 #updStatus —— 节点不存在就静默死掉。
 */
import { createApp } from 'vue'
import Sidebar from '../components/Sidebar.vue'

const el = document.getElementById('rail')
if (el) {
  try {
    createApp(Sidebar).mount(el)
  } catch (e) {
    // 挂载失败 → #groups/#list/#count 全空，bindAll 里 $('q') 之外没有硬依赖，
    // 页面还能播（列表没了）。当场报错比留半张脸好查。
    console.error('[sidebar] 挂载失败', e)
  }
}
