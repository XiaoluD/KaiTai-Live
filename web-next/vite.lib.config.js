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
 * 用法：cd web-next && npm run build:lib        （每个面各编一次）
 *       npx vite build --config vite.lib.config.js --mode sidebar   （只编一面）
 * 产物（提交进仓库，和 livekit-client.umd.js 同样待遇）：
 *   web/vendor/b-topbar.js    ~3KB
 *   web/vendor/b-sidebar.js   ~6KB
 *   web/vendor/b-stage.js     ~3KB（画面 + 信息条，纯静态骨架）
 *   web/vendor/b-drawers.js  ~29KB / gzip 6.9KB（六个抽屉，纯静态骨架——
 *                            体积几乎全是标记本身，stringifyStatic 把它整块内联成一个字符串）
 */

const HERE = import.meta.dirname

/* 一面一条配置。加新面只在这里加一行，构建脚本不用动。
   IIFE 格式只支持单入口，所以一个面 = 一次构建（--mode 选面）。 */
const FACES = {
  topbar: {
    entry: 'src/entries/topbar.js',
    out: 'b-topbar.js',
    source: 'web-next/src/components/TopBar.vue',
  },
  sidebar: {
    entry: 'src/entries/sidebar.js',
    out: 'b-sidebar.js',
    source: 'web-next/src/components/Sidebar.vue',
  },
  stage: {
    entry: 'src/entries/stage.js',
    out: 'b-stage.js',
    source: 'web-next/src/components/Screen.vue + NowBar.vue',
  },
  drawers: {
    entry: 'src/entries/drawers.js',
    out: 'b-drawers.js',
    source: 'web-next/src/components/drawers/*.vue（六个抽屉）',
  },
}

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

export default defineConfig(({ mode }) => {
  const face = FACES[mode] || FACES.topbar
  return {
    plugins: [
      vue(),
      stampBanner('自动生成，别手改。源文件 ' + face.source + '，改完跑 cd web-next && npm run build:lib'),
    ],
    resolve: {
      alias: { '@': path.resolve(HERE, './src') },
    },
    build: {
      outDir: path.resolve(HERE, '../web/vendor'),
      // web/vendor 里还有 livekit，绝不能清空
      emptyOutDir: false,
      // 只跑脚本逻辑，不碰 CSS（这些面用的是 web/styles.css 现成词汇）
      cssCodeSplit: false,
      target: 'es2020',
      lib: {
        entry: path.resolve(HERE, face.entry),
        // IIFE 的全局名：本产物只自执行、不导出，名字只是给 rollup 交差
        name: 'KaiTai' + mode.charAt(0).toUpperCase() + mode.slice(1),
        formats: ['iife'],
        fileName: () => face.out,
      },
      rollupOptions: {
        external: ['vue'],
        output: { globals: { vue: 'Vue' } },
      },
    },
  }
})
