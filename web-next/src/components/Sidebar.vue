<script setup>
/* 侧边栏（B 版迁移 P2，2026-12-09）：分类区 + 频道卡片 + 底部计数。
 *
 * 分工与顶栏一致：**算归旧模块，画归这里**。
 *   railParts() / railModel() / listModel()（web/js/31-sources-ui.js）认识 state / EPG / 收藏；
 *   本组件只负责把它们摊成 DOM。旧代码里几十处 renderGroups()/renderList() 调用点
 *   一行没改——那两个函数现在只 bump 版本号，订阅在这里。
 *
 * 三个刻意的选择：
 * 1. **不引 style.css**：沿用 theme.css 的 .chan/.qbtn 词汇。
 * 2. **不深度响应式**：state 是旧模块持有的裸对象，reactive() 观察不到旧代码对原对象的写入。
 *    这里用 onSideRender 订阅版本号，任何旧代码触发的重画都会走到。
 * 3. **id 全保留**（groups / list / count / updStatus / updSourcesBtn / settingsBtn）：
 *    旧代码按 id 取节点，#count 与 #updStatus 的写法差别见下面各自的注释。
 *
 * 2026-12-11 分类区重设计（用户要求）：7 行竖列表 → 2 个快捷图标 + 下拉 + 2 个视图按钮。
 * 理由见 railParts() 上方注释。图标一律走 00-core.js 的 icon()（唯一的图标表），
 * 不在这里抄第二份 path —— 抄了就会「改一处、另一处不变」。
 */
import { computed, onMounted, onUnmounted, onUpdated, ref } from 'vue'
import ChanLogo from './ChanLogo.vue'

// 页脚台标走运行期字符串：静态 src="./icons/…" 会被 Vite 当模块解析，lib 构建直接失败
const brandIcon = './icons/icon-192.png'

/* 初值是空壳：本 bundle 排在所有 js/ 之前，mount 那一刻 railParts/listModel 还不存在。
 * 但 DOM 必须先出来 —— 17-settings-ui 顶层要 $('settingsBtn')、20-pwa-boot 要 $('catTitle')，
 * 节点缺席就是静默死键。所以先渲染空壳（count 显示"加载中…"，与原静态标记一致），
 * 等依赖真正就绪（见下面 ready()）再订阅重算并填第一批数据。
 * 这中间如果漏掉了一次 bump 也没关系：init() 自己会 refresh 一次。 */
const parts = ref({ quick: [], cats: [] })
const list = ref({ rows: [], countText: '加载中…' })
let off = null

/* icon() 是 00-core.js 的图标函数（function 声明 → window 上的属性，全局可见）。
 * ⚠️ 模板里的标识符会被编译器判成「不在 setup 里 → _ctx.xxx」，直接写 icon(…) 会得到
 * 「_ctx.icon is not a function」（2026-12-11 实测整个侧栏 mount 失败）。所以在这里接一层。
 * 另外本 bundle 排在所有 js/ 之前，首次渲染时 icon 还不存在 —— 返回空串，等 init() 成功后
 * refresh() 改 parts 触发的那次重绘再补上图标。 */
const ico = (name, size) => (typeof icon === 'function' ? icon(name, size) : '')

/* 频道区形态：'list' 一列大卡 / 'grid' 两列小卡。
 * 存 settings.chanView（localStorage），不存内存 —— 刷新就跳回列表等于按钮没生效。 */
const view = ref('list')
/* 快捷图标再点一次时回到哪一类。空串 = 全部频道（与 state.activeCat 的口径一致）。 */
let lastReal = ''

/* 下拉的选项序列 = 各真实分类 + 全部频道，**不含收藏 / 最近观看**（那两个只走图标）。
 * 唯一的例外见 selVal 下面：正在看收藏时，下拉里临时多出一项「收藏」，否则下拉会显示
 * 一个与列表内容不符的分类 —— 那是谎报，比多一项更糟。 */
/* ⚠️ 这是普通函数，**不是 computed**：state 是旧模块持有的裸对象，`state.activeCat` 没有
 * 任何响应式依赖 —— 写成 computed 的话它读一次就永久缓存，首次算出「央视频」后再也不变
 * （2026-12-11 实测：切到卫视后下拉被强行改回央视频、点收藏图标下拉不动）。
 * 失效由外层 allOpts/selVal 负责：它们依赖 parts，而每次重算都会换一个新对象。 */
const curCat = () => (typeof state === 'object' && state ? state.activeCat : '')
const allOpts = computed(() => {
  const q = parts.value.quick.find((o) => o.val === curCat())
  return q ? [q].concat(parts.value.cats) : parts.value.cats
})

/* 下拉当前值：临时项与真实分类都算（都在 allOpts 里），其余情况退回全部频道 */
const selVal = computed(() => {
  const cur = curCat()
  return allOpts.value.some((o) => o.val === cur) ? cur : ''
})

function refresh() {
  if (typeof railParts !== 'function' || typeof listModel !== 'function') return;
  const p = railParts();          // 先算分类（它会兜底改写 activeCat）…
  parts.value = p;
  /* lastReal 由模型回填而不是只在 pickCat 里记：首屏的 activeCat 是启动流程定的、
     分类整类消失时是 railParts 兜底改的、设置面板也能改它 —— 只在点击入口记，
     会漏掉这三种情况（实测：首屏点快捷图标再点回来，落到了「全部频道」而不是原分类）。 */
  if (p.cats.some((o) => o.val === state.activeCat)) lastReal = state.activeCat;
  const q = document.getElementById('q');
  list.value = listModel(q ? q.value : '');   // …再算列表，否则列表按旧分类算
}

/* 就绪判定：本 bundle 排在所有 js/ 之前，mount 那一刻这些符号都还不存在。
 *
 * ⚠️ 光判 railModel 不够 —— 它只是**函数本身**到位了，它依赖的数据推导函数还在下一个文件：
 *   railParts()（31-sources-ui.js）→ categoryOrder() / historyRows()（32-prefs-domain.js）
 * 2026-12-09 实测翻车：`setTimeout(init, 0)` 不保证「所有 js/ 已执行完」。阻塞脚本等网络
 * 的那一小段空档里主线程是空闲的，已到期的定时器就会跑 —— 于是 init 抢在 32 之前执行，
 * railModel() 里 categoryOrder 未定义 → pageerror，且 init 没有幂等闸，侧栏永久停在
 * 「加载中…」（表现为 topbar/sidebar/layer-probe 三套冒烟一起红，但单跑又绿）。
 * 结论：**不能靠时间猜脚本顺序**。改成 ① 先试一次 ② 不行就等 window load（所有经典脚本
 * 都执行完才触发，确定性）③ 外加 16ms 轮询兜底（load 因故不触发也不至于卡死）。 */
const ready = () => typeof railParts === 'function' && typeof listModel === 'function'
  && typeof onSideRender === 'function' && typeof categoryOrder === 'function'

let inited = false
let tries = 0

function init() {
  if (inited) return
  if (!ready()) {
    if (tries++ < 400) setTimeout(init, 16)
    else console.error('[sidebar] 依赖迟迟未就绪（railParts/categoryOrder 缺席），侧栏停在空壳')
    return
  }
  inited = true
  view.value = settings.chanView === 'grid' ? 'grid' : 'list'
  off = onSideRender(() => refresh())
  refresh()
  if (typeof startProgTicker === 'function') startProgTicker()   // 30s 一轮刷新「正在播」
}

/* 分类切换的唯一入口（下拉的 change 与两个快捷图标都走这里）。
 * lastReal 不在这里记 —— 它由 refresh() 从模型回填，见那里注释。 */
function pickCat(val) {
  stateW.activeCat(val == null ? '' : val);
  renderList();          // 旧入口：内部 bump，分类与列表一起重算（.on 由模型给出）
}

function toggleQuick(q) {
  pickCat(q.on ? lastReal : q.val);
}

function setView(v) {
  if (view.value === v) return;
  view.value = v;
  if (typeof saveSettings === 'function') saveSettings({ chanView: v });
}

function onSel(e) {
  pickCat(e.target.value);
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
    <!-- ① 两个快捷图标（收藏 / 最近观看）：不带文字标签，只留图标 + 条数。
         可访问名走 aria-label，`:aria-pressed` 让读屏知道当前在不在这一档。 -->
    <div class="quick-row">
      <button
        v-for="q in parts.quick"
        :key="q.val"
        class="qbtn"
        :class="{ on: q.on }"
        :title="q.label"
        :aria-label="q.label"
        :aria-pressed="q.on ? 'true' : 'false'"
        @click="toggleQuick(q)"
      ><span class="qi" v-html="ico(q.ico, 17)"></span><span class="qn">{{ q.n }}</span></button>
    </div>

    <!-- ② 分类下拉 + ③ 视图切换。
         下拉里 7 个分类（含 收藏 / 最近观看 / 全部频道）挤在 34px 高的一行里，
         侧栏最窄 224px 也放得下三个字的标签；快捷图标点下去，这里的选中项跟着走。 -->
    <div class="cat-row">
      <div class="sel-wrap">
        <select
          id="catSel"
          class="cat-sel"
          :value="selVal"
          aria-label="选择分类"
          @change="onSel"
        ><option
          v-for="o in allOpts"
          :key="o.val || '__all'"
          :value="o.val"
          :data-quick="o.ico ? '1' : null"
        >{{ o.label }} · {{ o.n }}</option></select>
        <span class="sel-caret" v-html="ico('chevD', 15)"></span>
      </div>
      <div class="view-row" id="catView" role="group" aria-label="频道显示方式">
        <button
          class="vbtn"
          :class="{ on: view === 'list' }"
          title="列表显示"
          aria-label="列表显示"
          :aria-pressed="view === 'list' ? 'true' : 'false'"
          @click="setView('list')"
        ><span v-html="ico('list', 16)"></span></button>
        <button
          class="vbtn"
          :class="{ on: view === 'grid' }"
          title="网格显示"
          aria-label="网格显示"
          :aria-pressed="view === 'grid' ? 'true' : 'false'"
          @click="setView('grid')"
        ><span v-html="ico('grid', 16)"></span></button>
      </div>
    </div>
  </nav>

  <div class="rail-title rail-title-sub">频道</div>

  <div class="chans" id="list" :class="{ 'grid-mode': view === 'grid' }">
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
        <!-- 「直播」胶囊（2026-12-11）：原来是 .chan.on::after，绝对定位挂在卡片上边框外侧
             （top:-8px），于是第一张卡的胶囊挤进了上方「频道」标题的底部，还盖住自己那条
             1px 上边框。挪进卡片内以后有两个候选位：名字行右侧 / 分组行右侧。
             选后者是因为侧栏最窄只有 224px（卡片 199px），名字行放下胶囊后 "CCTV1综合"
             会被截成 "CCTV1…" —— 一列里只有正在播的那张卡名字变短，看着像数据出错。
             分组行（如「央视频」）本来就短，胶囊放这儿不动名字，读起来也顺：央视频 · 直播。
             网格形态放不下胶囊（96px 宽的卡片减掉内边距只剩 80px，两字胶囊 36px，
             名字就没地方了），那里改由卡片左上角一枚 6px 圆点表示在播，见 theme.css。 -->
        <div class="meta-row">
          <div class="meta">{{ view === 'grid' ? r.cat : r.meta }}</div>
          <span v-if="r.playing && view !== 'grid'" class="live-chip">直播</span>
        </div>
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
