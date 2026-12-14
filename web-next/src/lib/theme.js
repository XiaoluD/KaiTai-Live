/* 明暗主题的响应式镜像（2026-12-14 夜）。
 *
 * 为什么用 MutationObserver 而不是让 17-settings-ui 主动通知：
 * 那个文件是**普通脚本**，本 bundle 是 lib 构建产物，两者的加载顺序没有保证
 * （Sidebar 的注释里已经记过一类事故：bundle 排在 js/00-core.js 之前，
 * 首帧拿不到全局函数）。反过来让 lib 去依赖某个全局函数，等于把「谁能先加载」
 * 变成隐式契约 —— 换个顺序就静默失效。
 *
 * 观察 `documentElement[data-theme]` 是唯一不依赖加载顺序的接法：
 * 谁写的、什么时候写的都不重要，值一变这里就跟上。
 * data-theme 是明暗的**唯一落点**（17-settings-ui 的 applySettings），
 * 影院布局强制暗色也写在同一个属性上，所以这里读到的就是界面真实值。
 */
import { ref } from 'vue'

function read() {
  return document.documentElement.dataset.theme === 'dark'
}

export const isDark = ref(read())

let bound = false
export function bindThemeMirror() {
  if (bound) return
  bound = true
  new MutationObserver(() => {
    const v = read()
    if (v !== isDark.value) isDark.value = v
  }).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  })
}

// 模块加载即绑定：调用方不需要记得调
bindThemeMirror()
