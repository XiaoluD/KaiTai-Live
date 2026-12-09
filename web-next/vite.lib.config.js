import path from 'node:path'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

/* 迁移期的「面」构建：把一个组件编成 classic IIFE，直接放进 web/vendor/ 给零构建页面用。
 *
 * 为什么不把整个 web-next 打进去：web/ 必须保持零构建可双击打开（PWA / 静态部署依赖这点），
 * 所以只产出「一个面一个文件」，web/index.html 逐个 <script> 引，谁挂了只影响那一面。
 *
 * vue 走 external → 运行期读全局 Vue（web/vendor/vue.runtime.global.prod.js）。
 * 这样每加一个面只多几 KB，不用把 115KB 运行时复制一遍。
 *
 * 用法：cd web-next && npm run build:lib
 * 产物（提交进仓库，和 livekit-client.umd.js 同样待遇）：
 *   web/vendor/b-topbar.js   ~2.8KB / gzip 1.2KB
 */

// 产物第一行写清来路：这个文件是生成物，改它等于白改。
// （output.banner 在 iife + minify 下会被吞掉，所以用 generateBundle 直接拼）
function stampBanner(text) {
  return {
    name: 'kaitai-stamp-banner',
    generateBundle(_opts, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === 'chunk') chunk.code = '/* ' + text + ' */\n' + chunk.code
      }
    },
  }
}

export default defineConfig({
  plugins: [
    vue(),
    stampBanner('自动生成，别手改。源文件 web-next/src/components/TopBar.vue，改完跑 cd web-next && npm run build:lib'),
  ],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, './src') },
  },
  build: {
    outDir: path.resolve(import.meta.dirname, '../web/vendor'),
    // web/vendor 里还有 livekit，绝不能清空
    emptyOutDir: false,
    // 只跑脚本逻辑，不碰 CSS（这一面用的是 web/styles.css 现成词汇）
    cssCodeSplit: false,
    target: 'es2020',
    lib: {
      entry: path.resolve(import.meta.dirname, 'src/entries/topbar.js'),
      name: 'KaiTaiTopbar',
      formats: ['iife'],
      fileName: () => 'b-topbar.js',
    },
    rollupOptions: {
      external: ['vue'],
      output: { globals: { vue: 'Vue' } },
    },
  },
})
