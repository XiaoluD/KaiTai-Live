import path from 'node:path'
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'

/* 主题层构建：把 src/theme/theme.css 编成**一个** CSS 文件 web/vendor/b-theme.css。
 *
 * 和 vite.lib.config.js 是一对：那边一面一个 JS 产物，这边只有一份 CSS 产物。
 * 分开成两个配置的原因是 Vite 的 lib 模式不支持「CSS-only 入口」——
 * lib.entry 必须是 JS，cssCodeSplit 会跟着 JS 产物走。这里走普通 build，
 * 用 rollupOptions.input 直接吃 CSS，再把 assetFileNames 钉成固定名字
 * （默认会带内容 hash，index.html 里的 <link> 就得跟着改，不划算）。
 *
 * 用法：cd web-next && npm run build:theme
 */
const HERE = import.meta.dirname

export default defineConfig({
  plugins: [tailwindcss()],
  build: {
    outDir: path.resolve(HERE, '../web/vendor'),
    // web/vendor 里还有 livekit 与 b-*.js，绝不能清空
    emptyOutDir: false,
    // 入口就是一个 .css；Vite 8 在 input 含 CSS 时不允许关掉 cssCodeSplit
    cssCodeSplit: true,
    cssMinify: true,
    target: 'es2020',
    rollupOptions: {
      input: path.resolve(HERE, './src/theme/theme.css'),
      output: {
        // 产物名固定：index.html 直接写 ./vendor/b-theme.css
        assetFileNames: 'b-theme.css',
      },
    },
  },
})
