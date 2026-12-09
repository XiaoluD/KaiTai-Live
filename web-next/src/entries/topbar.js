/* P1 产物入口：把 TopBar 挂进线上页面的 header#topbar。
 *
 * 产物是 IIFE（classic script），在 web/index.html 里排在 99-boot.js 之前，顺序不能反：
 *   1) 本文件同步渲染完顶栏
 *   2) 99-boot.js 才调 bindAll()，$('q') 取到的就是 Vue 渲染出来的节点
 * 反过来写（先 bindAll 再 mount）＝监听绑在旧节点上，Vue 一挂载换成新节点，输入框直接哑掉。
 *
 * Vue 用 vendor/vue.runtime.global.prod.js（runtime-only，115KB / gzip 43KB）：
 * SFC 模板在构建期已编译成 render 函数，不需要运行时编译器。
 * 换成带编译器的 vue.global.prod.js 只多 60KB，换不来任何东西。
 *
 * 这一面**不引 style.css**：顶栏沿用 web/styles.css 里现成的 .topbar 词汇，
 * 把 Tailwind 预检搬进线上页面会和旧 reset 打架（P5 换视觉时才一起上）。
 */
import { createApp } from 'vue'
import TopBar from '../components/TopBar.vue'

const el = document.getElementById('topbar')
if (el) {
  try {
    createApp(TopBar).mount(el)
  } catch (e) {
    // 渲染失败只该丢顶栏，不该拖垮整页。但注意：header 会保持空，
    // bindAll() 里 $('q') 为 null 会在第一行抛错、boot() 不执行 → 页面空白。
    // 这是刻意的：宁可当场空白（冒烟立刻抓到），也不要"顶栏没了但看起来还正常"。
    console.error('[topbar] 挂载失败', e)
  }
}
