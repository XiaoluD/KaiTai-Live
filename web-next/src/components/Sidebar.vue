<script setup>
/* 侧边栏（B 版迁移 P2，2026-12-09）：分类行 + 频道卡片 + 底部计数。
 *
 * 分工与顶栏一致：**算归旧模块，画归这里**。
 *   railModel() / listModel()（web/js/31-sources-ui.js）认识 state / EPG / 收藏；
 *   本组件只负责把它们摊成 DOM。旧代码里几十处 renderGroups()/renderList() 调用点
 *   一行没改——那两个函数现在只 bump 版本号，订阅在这里。
 *
 * 三个刻意的选择：
 * 1. **不引 style.css**：沿用 web/styles.css 的 .chan/.gitem 词汇，外观与 A 版一模一样。
 *    换 Tailwind 视觉留到视觉收口那一步（见 docs/B-MIGRATION.md）。
 * 2. **不深度响应式**：state 是旧模块持有的裸对象，reactive() 观察不到旧代码对原对象的写入。
 *    这里用 onSideRender 订阅版本号，任何旧代码触发的重画都会走到。
 * 3. **id 全保留**（groups / list / count / updStatus / updSourcesBtn / settingsBtn）：
 *    旧代码按 id 取节点，#count 与 #updStatus 的写法差别见下面各自的注释。
 */
import { onMounted, onUnmounted, onUpdated, ref } from 'vue'
import ChanLogo from './ChanLogo.vue'

// 页脚台标走运行期字符串：静态 src="./icons/…" 会被 Vite 当模块解析，lib 构建直接失败
const brandIcon = './icons/icon-192.png'

/* 初值是空壳：本 bundle 排在所有 js/ 之前，mount 那一刻 railModel/listModel 还不存在。
 * 但 DOM 必须先出来 —— 17-settings-ui 顶层要 $('settingsBtn')、20-pwa-boot 要 $('catTitle')，
 * 节点缺席就是静默死键。所以先渲染空壳（count 显示"加载中…"，与原静态标记一致），
 * 等依赖真正就绪（见下面 ready()）再订阅重算并填第一批数据。
 * 这中间如果漏掉了一次 bump 也没关系：init() 自己会 refresh 一次。 */
const rail = ref([])
const list = ref({ rows: [], countText: '加载中…' })
let off = null

function refresh() {
  if (typeof railModel !== 'function' || typeof listModel !== 'function') return;
  rail.value = railModel();
  const q = document.getElementById('q');
  list.value = listModel(q ? q.value : '');
}

/* 就绪判定：本 bundle 排在所有 js/ 之前，mount 那一刻这些符号都还不存在。
 *
 * ⚠️ 光判 railModel 不够 —— 它只是**函数本身**到位了，它依赖的数据推导函数还在下一个文件：
 *   railModel()（31-sources-ui.js）→ categoryOrder() / historyRows()（32-prefs-domain.js）
 * 2026-12-09 实测翻车：`setTimeout(init, 0)` 不保证「所有 js/ 已执行完」。阻塞脚本等网络
 * 的那一小段空档里主线程是空闲的，已到期的定时器就会跑 —— 于是 init 抢在 32 之前执行，
 * railModel() 里 categoryOrder 未定义 → pageerror，且 init 没有幂等闸，侧栏永久停在
 * 「加载中…」（表现为 topbar/sidebar/layer-probe 三套冒烟一起红，但单跑又绿）。
 * 结论：**不能靠时间猜脚本顺序**。改成 ① 先试一次 ② 不行就等 window load（所有经典脚本
 * 都执行完才触发，确定性）③ 外加 16ms 轮询兜底（load 因故不触发也不至于卡死）。 */
const ready = () => typeof railModel === 'function' && typeof listModel === 'function'
  && typeof onSideRender === 'function' && typeof categoryOrder === 'function'

let inited = false
let tries = 0

function init() {
  if (inited) return
  if (!ready()) {
    if (tries++ < 400) setTimeout(init, 16)
    else console.error('[sidebar] 依赖迟迟未就绪（railModel/categoryOrder 缺席），侧栏停在空壳')
    return
  }
  inited = true
  off = onSideRender(() => refresh())
  refresh()
  if (typeof startProgTicker === 'function') startProgTicker()   // 30s 一轮刷新「正在播」
}

function pickCat(val) {
  stateW.activeCat(val);
  renderList();          // 旧入口：内部 bump，分类与列表一起重算（.on 由模型给出）
}

function star(row) {
  toggleFav(row.cat, row.name);
}

function play(row) {
  playChannel(row.ch, row.src);
}

onMounted(() => {
  init();   // 顺序变了（bundle 挪到 31 之后）就地初始化；没就绪则由 init 自己排重试
  // load 是确定性信号：所有经典脚本都执行完了。只挂一次，且已就绪时不必挂
  if (!inited && document.readyState !== 'complete') {
    window.addEventListener('load', init, { once: true });
  }
})

onUnmounted(() => { if (off) off(); })

/* 切台后把当前卡片滚进视野。A 版是每次重画都 scrollIntoView，
   这里加一道「url 变了才滚」的闸，避免搜索/收藏触发重算时列表自己跳。 */
let lastUrl = null
onUpdated(() => {
  const cur = state.current;
  if (!cur || cur.url === lastUrl) return;
  lastUrl = cur.url;
  const el = document.querySelector('#list .chan.on');
  if (el) el.scrollIntoView({ block: 'nearest' });
})
</script>

<template>
  <div class="rail-title rail-title-sub" id="catTitle">分类</div>

  <nav class="groups" id="groups">
    <button
      v-for="it in rail"
      :key="it.val || '__all'"
      class="gitem"
      :class="{ on: it.on }"
      @click="pickCat(it.val)"
    >
      <span class="gname">{{ it.label }}</span><span class="gn">{{ it.n }}</span>
    </button>
  </nav>

  <div class="rail-title rail-title-sub">频道</div>

  <div class="chans" id="list">
    <button
      v-for="r in list.rows"
      :key="r.key"
      class="chan"
      :class="{ on: r.playing }"
      @click="play(r)"
    >
      <ChanLogo :logo="r.logo" :fallback="r.fallback" />
      <div class="col">
        <div class="nm">{{ r.name }}</div>
        <div class="meta">{{ r.meta }}</div>
        <div v-show="r.pct !== null" class="prog">
          <div class="prog-fill" :style="{ width: (r.pct || 0) + '%' }"></div>
        </div>
      </div>
      <!-- 收藏星（2026-12-11）：原来是字符 ★/☆。两者在不同平台字重不同，
           实心/空心切换时还会横向跳 1px（★ 与 ☆ 字形宽度不等）；改成同一路径
           只切 fill，尺寸固定 14px。 -->
      <span
        class="fav"
        :class="{ on: r.fav }"
        :title="r.fav ? '取消收藏' : '收藏'"
        :aria-label="r.fav ? '取消收藏' : '收藏'"
        role="button"
        @click.stop="star(r)"
      ><svg class="ico" width="14" height="14" viewBox="0 0 24 24" :fill="r.fav ? 'currentColor' : 'none'"
             stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"
      ><path d="M12 3.9l2.55 5.3 5.7.8-4.15 4.05 1 5.65L12 16.9l-5.1 2.8 1-5.65L3.75 10l5.7-.8z"/></svg></span>
    </button>
  </div>

  <!-- 页脚：v-once 的三块由旧代码直写（35-source-panel-ui 写 #updStatus、
       17-settings-ui 给两个按钮挂监听），Vue 只管 #count 这一处文案。 -->
  <div class="rail-foot">
    <div class="upd-status" id="updStatus" v-once></div>
    <div class="foot-row">
      <img v-once class="brand-logo" :src="brandIcon" alt="开台直播" title="开台直播 · 网络电视">
      <div class="count" id="count">{{ list.countText }}</div>
      <div class="foot-btns" v-once>
        <button id="updSourcesBtn" class="iconbtn" title="更新源（实测筛选后保存）" aria-label="更新源">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
        </button>
        <button id="settingsBtn" class="iconbtn" title="设置" aria-label="设置">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        </button>
      </div>
    </div>
  </div>
</template>
