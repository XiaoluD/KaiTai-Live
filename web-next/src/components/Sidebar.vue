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
  /* 侧栏宽度只**读**一次：真正的落地是 14-shell-mobile.js 的 applyRailState()
     （它已经写了内联变量），这里同步 ref 只是让 title 文案与「双击复位」的基准对得上。
     刻意不在这里写变量 —— 两处都写就会在启动时多一次无谓的重排。 */
  railW.value = clampW(settings.railWidth)
  /* 设置面板里也能改密度（它自己那组 seg('setDensity')）。订阅一下，否则面板切完
     侧栏那两个按钮还亮着旧的 —— 同一个设置项两个入口，状态必须同源。 */
  if (typeof bus === 'object' && bus && typeof EV === 'object' && EV.settingsChanged) {
    offSettings = bus.on(EV.settingsChanged, () => {
      railW.value = clampW(settings.railWidth)     // 宽度同理（设置面板也能改它）
      readTheme()                                 // 外观点了「跟随系统」也要跟上
    })
  }
  readTheme()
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

/* 列表密度（2026-12-12 二改）。和 setView 同构：本地 ref 负责「哪个按钮亮」，
   真正的状态由 saveSettings → settingsChanged → 17-settings-ui 的 applySettings() 落。
   ⚠️ 这里**不碰 document.body.classList**：applySettings 已经在做，
   两处都写迟早会出现「按钮亮着但行高没变」。 */
const density = ref('normal')
function setDensity(v) {
  if (density.value === v) return;
  density.value = v;
  if (typeof saveSettings === 'function') saveSettings({ density: v });
}
let offSettings = null

/* ── 侧栏头顶那排：抽屉开关 + 外观切换（2026-12-12 五改）───────────────────
 * 用户原话：「把边栏管理快捷图标，放到边栏左侧，并在旁边加上一个浅色/深色的调节图标」。
 * 抽屉键从顶栏左上角搬进来，位置从「顶栏 18px 处」变成「侧栏 76px 处」
 * （让开 macOS 红绿灯；网页端没有红绿灯，回到 12px，见 theme.css 的 .rail-head）。
 *
 * ⚠️ 收起后本组件整块 display:none，这颗键也就跟着没了 —— 所以顶栏里留了
 * **回程键 #railExpand**（TopBar.vue），两个节点绑同一个动作。
 *
 * 外观键的真相只有一处：`document.documentElement.dataset.theme`
 * （17-settings-ui 的 applySettings() 写它，`system` 在那里已经解析成 light / dark）。
 * 所以这里**不读** settings.theme —— 存 'system' 时它不是外观，读了图标会显示反的。
 *
 * 订阅用 MutationObserver 而不是 settingsChanged：改外观有四个入口
 * （这颗键、设置面板的 seg('setTheme')、原生菜单快捷键、系统外观变化时 applySettings
 * 自己重跑），只有前三个会发 settingsChanged。盯住那个属性，四种路径一起覆盖，
 * 也不会出现「两处各记一份状态」这种迟早不一致的写法。 */
const themeNow = ref('light')
function readTheme() {
  const t = document.documentElement.dataset.theme
  themeNow.value = t === 'dark' ? 'dark' : 'light'
}
/* 图标画的是**点下去会变成什么**（浅色时显示月亮 = 去深色），title 同步说明。 */
const themeTip = computed(() => (themeNow.value === 'dark' ? '切换到浅色外观' : '切换到深色外观'))
function toggleTheme() {
  if (typeof saveSettings !== 'function') return
  saveSettings({ theme: themeNow.value === 'dark' ? 'light' : 'dark' })
}
let themeMo = null

function onSel(e) {
  pickCat(e.target.value);
}

function star(row) {
  toggleFav(row.cat, row.name);
}

/* 节目指南（2026-12-16 GUIDE-AI）：优先走 88-guide-shell.js 的 toggleGuide()（切换：
   未开→工作区；已开→收起回主界面；guideAI 关闭时打开旧单抽屉）。88 未加载（老产物/
   脚本异常）时回落 openGuide({}) 或 85 的 openEpgGrid()。
   ⚠️ 本地函数名不能叫 openGuide / toggleGuide —— 会遮住同名全局函数变成自递归。 */
function openGuidePanel() {
  if (typeof toggleGuide === 'function') { toggleGuide(); return; }
  if (typeof openGuide === 'function') { openGuide({}); return; }
  if (typeof openEpgGrid === 'function') openEpgGrid();
}

function play(row) {
  playChannel(row.ch, row.src);
}

onMounted(() => {
  init();   // 顺序变了（bundle 挪到 31 之后）就地初始化；没就绪则由 init 自己排重试
  /* 外观键的图标跟着 data-theme 走（四个入口都改这一个属性，见上面那段注释）。
     init() 里已经读过一次；这里挂观察者补「读完之后又被改」的那些路径。 */
  if (typeof MutationObserver === 'function') {
    themeMo = new MutationObserver(readTheme);
    themeMo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }
  // load 是确定性信号：所有经典脚本都执行完了。只挂一次，且已就绪时不必挂
  if (!inited && document.readyState !== 'complete') {
    window.addEventListener('load', init, { once: true });
  }
})

onUnmounted(() => {
  if (off) off();
  if (offSettings) offSettings();
  if (themeMo) { themeMo.disconnect(); themeMo = null; }
})

/* ── 侧栏宽度拖拽（2026-12-12 四改）────────────────────────────────────────
 * 拖的是 CSS 变量 `--rail-w` —— theme.css 里**唯一的宽度源**：侧栏自己、.topbar 的
 * margin-left、.layout 的 margin-left 全读它。所以一次写变量，画面 / 顶栏 / 内容区
 * 三处同时跟手，不需要在 JS 里改任何布局属性（改了就是第二个宽度真相）。
 *
 * 落盘分两段：拖动中只写内联变量（每帧一次，不动 localStorage —— 一次拖动几十帧，
 * 每帧 saveSettings 会把 localStorage 写爆）；松手才落盘一次。
 *
 * ⚠️ 上下限与 14-shell-mobile.js 的 railClamp **必须一致**。分工是：那边在**读**取时
 * 兜底（手改 localStorage 也拖不出 0 宽），这里在**写**入时收边。两处数值不同 =
 * 拖到 210 松手、下次启动被弹回 220，看起来像「宽度没记住」。 */
const RAIL_MIN = 220
const RAIL_MAX = 460
const RAIL_DEFAULT = 300
const railW = ref(RAIL_DEFAULT)
let drag = null

const clampW = (w) => Math.min(RAIL_MAX, Math.max(RAIL_MIN, Math.round(Number(w) || RAIL_DEFAULT)))

function setRailW(w, persist) {
  railW.value = clampW(w)
  document.documentElement.style.setProperty('--rail-w', railW.value + 'px')
  if (persist && typeof saveSettings === 'function') saveSettings({ railWidth: railW.value })
}

function onResizeStart(e) {
  if (e.button != null && e.button !== 0) return      // 只认左键（右键拖不调宽）
  drag = { x: e.clientX, w: railW.value }
  document.body.classList.add('rail-resizing')        // 拖拽中：全局 col-resize + 禁选中
  const el = e.currentTarget
  /* setPointerCapture 是这套手势稳的关键：不捕获的话，指针滑出这 9px 热区（几乎必然，
     它只有 9px 宽）就收不到 move，侧栏会「拖一下停一下」。捕获之后指针跑到窗口外
     也仍然归这个元素，直到 pointerup。 */
  if (el && el.setPointerCapture) el.setPointerCapture(e.pointerId)
  e.preventDefault()
}

function onResizeMove(e) {
  if (!drag) return
  setRailW(drag.w + (e.clientX - drag.x), false)
}

function onResizeEnd(e) {
  if (!drag) return
  drag = null
  document.body.classList.remove('rail-resizing')
  const el = e.currentTarget
  if (el && el.releasePointerCapture) {
    try { el.releasePointerCapture(e.pointerId) } catch (_) { /* 已经释放过就算了 */ }
  }
  setRailW(railW.value, true)     // 只有松手才落盘
}

/* 双击复位：拖到 460 之后想回默认宽度，不必精确拖回来 */
function resetRailW() {
  setRailW(RAIL_DEFAULT, true)
}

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
  <!-- 侧栏头顶那排（2026-12-11 七改，八改挪到右侧）：左边「收起侧栏」，右边「浅色 / 深色」。
       高度 52 = 顶栏高度 —— 两者顶在同一水平线上，右侧内容区看起来才是一整块。
       八改：这排改成**靠右对齐**（用户要求「排在边栏顶部右侧」），所以不再需要
       给 macOS 红绿灯让位（它们在左上角），左边留白归零、右边跟侧栏内衬对齐。 -->
  <div class="rail-head">
    <button
      id="railToggle"
      class="iconbtn rail-toggle"
      type="button"
      title="收起频道列表"
      aria-label="收起频道列表"
    ><span class="ri" v-html="ico('panel', 18)"></span></button>
    <button
      id="themeToggle"
      class="iconbtn rail-theme"
      type="button"
      :title="themeTip"
      :aria-label="themeTip"
      @click="toggleTheme"
    ><span class="ri" v-html="ico(themeNow === 'dark' ? 'sun' : 'moon', 18)"></span></button>
    <!-- 提醒（2026-12-12 十改）：预约 + 录制任务从设置面板搬到这儿。
         为什么放在侧栏头顶而不是顶栏：它们是「状态」，需要随时一眼看到有没有事；
         设置是「配置」，进去一次改完就走。两类东西不该住同一处。
         ⚠️ 红点 (#notifyBadge) 的 hidden 由 60-rec.js / 62-book.js 直接翻转 ——
         数据在它们手上（任务列表 + 预约数组），Vue 侧再订阅一遍就是两份真相。
         所以这里**不绑响应式**，只给一个空壳节点。 -->
    <button
      id="notifyBtn"
      class="iconbtn rail-notify"
      type="button"
      title="提醒：预约与录制任务"
      aria-label="提醒"
    ><span class="ri" v-html="ico('bell', 18)"></span><span class="dot-badge" id="notifyBadge" hidden></span></button>
  </div>

  <!-- 「分类」标题已删（2026-12-12 用户要求）：下面这排快捷图标 + 分类下拉本身就是分类区，
       再压一行「分类」等于给已经说清楚的东西加标题，白占 33px。
       **节点保留成空壳**：20-pwa-boot.js 会 $('catTitle') 取它（那一行已同步改成不再写文字），
       删掉节点就是静默死键。 -->
  <div class="cat-title-gone" id="catTitle" aria-hidden="true"></div>

  <nav class="groups" id="groups">
    <!-- ① 快捷图标（收藏 / 最近观看 / 节目指南）：不带文字标签，只留图标 + 条数。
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
      ><span class="qi" v-html="ico(q.ico, 20)"></span><span class="qn">{{ q.n }}</span></button>
      <!-- 节目指南（2026-12-12 用户要求）：放在「最近观看」右边，打开时间轴抽屉。
           **刻意不进 railParts()**：那个数组同时喂给下面 <select> 的选项，混一项非分类进去，
           下拉里就会多出一个「节目指南 · 0」的假分类，点中后列表还不知道该显示什么。 -->
      <button
        class="qbtn"
        type="button"
        data-guide="1"
        title="节目指南"
        aria-label="节目指南"
        @click="openGuidePanel"
      ><span class="qi" v-html="ico('calGrid', 20)"></span></button>
    </div>

    <!-- ② 分类下拉 + ③ 视图切换。
         下拉里 7 个分类（含 收藏 / 最近观看 / 全部频道）挤在 34px 高的一行里，
         侧栏最窄 236px 也放得下三个字的标签；快捷图标点下去，这里的选中项跟着走。
         ③ 的两个按钮 2026-12-12 收成一个「联体」分段控件（同一圈边框、中间一条 1px
         分隔线）：它们互斥，分成两个独立方块会让人以为是两次独立操作。 -->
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
        ><span v-html="ico('list', 17)"></span></button>
        <button
          class="vbtn"
          :class="{ on: view === 'grid' }"
          title="网格显示"
          aria-label="网格显示"
          :aria-pressed="view === 'grid' ? 'true' : 'false'"
          @click="setView('grid')"
        ><span v-html="ico('grid', 17)"></span></button>
      </div>
    </div>
  </nav>

  <!-- 频道区行头（2026-12-12 二改）：左边「频道」两字 11 → 13px，右边是宽松 / 紧凑的
       分段控件。密度不是新概念 —— settings.density 早就存在（设置面板里那组
       seg('setDensity')），17-settings-ui 据此往 body 挂 .compact，只是从来没有
       伸手可达的入口。这里补上，且**只转发状态**：真正的落盘与 body 类在
       applySettings() 里，别在这儿再 toggle 一次（两处都改，迟早不同步）。 -->
  <div class="rail-title rail-title-sub">
    <!-- 左组：标题 + 更新键 + 状态字。三样必须挨在一起（用户要求「更新图标放在『频道』
         两个字后面」），而右侧密度组要贴右缘 —— 于是分成两组、靠 space-between 分掉余量。
         ⚠️ 别改用 `margin-left:auto` 推密度组：那会解析出一段算出来的 px（300 宽时 133px），
         视觉体检 M2「间距只看偶数步长」会把它当作者写的间距。也别给密度组 `flex:1`：
         它自己有 1px 边框，撑开就是一条拉满整行的胶囊（实测 58 → 191px）。 -->
    <span class="rt-lead">
    <span class="rt-txt">频道</span>
    <!-- 更新键（2026-12-12 十改）：从页脚搬到「频道」二字右边。
         ① 它作用的对象就是下面这个列表，放区块标题旁是标准做法；
         ② 24px 而不是 32px —— 与右侧「宽松 / 紧凑」同族（对列表的操作），
            32 是应用级工具键（头顶那排、页脚那排）的尺寸，两级别混。
         ③ #updStatus 跟着搬：原先在页脚，进度文字离按钮十万八千里。
         hidden 由 35-source-panel-ui 的 setupUpdateButton 控制（没有远程源时藏起来）。 -->
    <button
      id="updSourcesBtn"
      class="upd-btn"
      type="button"
      title="更新频道源（实测筛选后保存）"
      aria-label="更新频道源"
    ><span class="ri" v-html="ico('refresh', 15)"></span></button>
    <span class="upd-status" id="updStatus" v-once></span>
    </span>
  </div>

  <!-- 搜索框（2026-12-12 十改：从顶栏搬进侧栏，放在「频道」行头下方）。
       搬家的理由：它过滤的**就是下面这个列表**，放在列表正上方才叫「就地过滤」；
       在顶栏时它离列表隔着一整个画面区，视觉上像全局搜索。
       ⚠️ id #q 必须原样保留 —— 50-bindings.js 的 bindAll() 顶层就 $('q')，
       取不到会在第一行抛错、boot() 整个不执行（页面空白）。
       ⚠️ 自带焦点态（不是品牌焦点环）：focus-ring.js 的 SELF_STYLED 里点了它，
       输入框要显自己的边框高亮，套 2px 品牌环会像个按钮。 -->
  <div class="rail-search-row">
    <div class="rail-search" role="search">
      <span class="rs-ico" v-html="ico('search', 15)"></span>
      <input id="q" aria-label="搜索频道或节目" class="rail-search-input" type="search"
             placeholder="搜索频道或节目" autocomplete="off">
    </div>
    <!-- AI 节目管家（2026-12-12 十四改：从页脚搬到搜索框右侧；2026-12-13 十七改：图标换成星芒）。
         ① 为什么跟着搜索框：它是「找台」的第二种方式 —— 搜是精确匹配，AI 是「说一句要什么」，
            两个入口讲的是同一件事，挨着放比埋在页脚角落好找；
         ② 图标：先是机器人、再是「AI」两个字母、现在是双星（用户从 50 个变体里挑的 07 号）。
            字母可说清语义，但塞进 36px 方键后横向被拉满、笔画粗细不均，与其他描边图标不同族；
            星芒是现在最通行的 AI/生成标记。路径在 00-core 的 ICON_PATHS.ai，注释里有半径上限。
         ③ hidden 初值必须留 —— 70-epg-ai 的 setupAI 在 AI_SUPPORT 为真时摘掉它，
            否则浏览器端会露出一个点不动的死键。 -->
    <button
      id="aiBtn"
      class="iconbtn rs-ai"
      hidden
      title="AI 节目管家：对话推荐 + 一句话建录制"
      aria-label="AI 节目管家"
    ><span class="ri" v-html="ico('ai', 18)"></span></button>
  </div>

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
        <div class="meta-row">
          <div class="meta">{{ view === 'grid' ? r.cat : r.meta }}</div>
        </div>
        <div v-show="r.pct !== null" class="prog">
          <div class="prog-fill" :style="{ width: (r.pct || 0) + '%' }"></div>
        </div>
      </div>
      <!-- 「直播」角标（2026-12-12 二改：贴卡片转角，不再是浮在卡上的胶囊）：
           现在是 .chan 的直接子节点 + 绝对定位，不参与 .col 的排版 —— 所以它压不到台名，
           也不会把分组行挤短。贴转角的做法与「为什么只圆两个角」写在 theme.css 的
           .live-chip 上方。文档顺序留在收藏星**前面**：读屏先读「直播」再读「收藏」，
           与视觉上的上下关系一致（角标贴顶、星贴底）。
           网格形态仍隐藏（96px 宽的格子没地方放），在播状态改由左侧 2px 竖条表示。
           2026-12-13 十五改：文字「直播」→「Live」（用户点名要的）。宽度几乎不变
           （2 个汉字 24px ≈ 4 个拉丁字母 24px，12px 字号下同一量级），所以贴转角的
           几何断言不用改；角标的可读性靠 .live-chip 的 600 字重与品牌底色，不靠字形。 -->
      <span v-if="r.playing && view !== 'grid'" class="live-chip">Live</span>
      <!-- 收藏星（2026-12-11 从字符 ★/☆ 改 SVG；16px → 13px 是用户看完成品要求的「变小一点」）：
           同一路径只切 fill，实心/空心切换不横向跳。它是**状态标记**不是主动作，
           所以图形小于容器，留出的 2.5px 是误触缓冲。 -->
      <span
        class="fav"
        :class="{ on: r.fav }"
        :title="r.fav ? '取消收藏' : '收藏'"
        :aria-label="r.fav ? '取消收藏' : '收藏'"
        role="button"
        @click.stop="star(r)"
      ><svg class="ico" width="13" height="13" viewBox="0 0 24 24" :fill="r.fav ? 'currentColor' : 'none'"
             stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"
      ><path d="M12 3.6 14.17 9.21 20.18 9.54 15.52 13.34 17.06 19.15 12 15.9 6.94 19.15 8.48 13.34 3.82 9.54 9.83 9.21z"/></svg></span>
    </button>
  </div>

  <!-- 页脚：v-once 的三块由旧代码直写（35-source-panel-ui 写 #updStatus、
       17-settings-ui 给两个按钮挂监听），Vue 只管 #count 这一处文案。 -->
  <div class="rail-foot">
    <!-- SET-VIEW（2026-12-16）：设置视图里改了「只看收藏」等影响频道栏的项后，
         页脚回声一句「已生效：频道栏 12 → 3」（17-settings-ui.js 的 markSettingsApplied 写）。
         仅静态 hidden 标记，<script setup> 不碰它 —— 同 #count 一样由旧代码直写。 -->
    <div class="rail-live" id="railLive" hidden></div>
    <div class="foot-row">
      <!-- 2026-12-15 用户：「侧边栏最左端最靠左那个图标删掉吧，文字内容往左移」——
           原来最左是一颗 32px 的品牌小图标（.brand-logo = ./icons/icon-192.png），
           删掉后 #count 读数直接顶到页脚最左（.foot-row 是 flex，无占位元素自然左移）。
           别再补回品牌图标：这一行只放实时读数 + 工具键，品牌名在窗口标题里。 -->
      <div class="count" id="count" :title="list.countText">{{ list.countText }}</div>
      <!-- ⚠️ 这里**不能加 v-once**（2026-12-12 十改）：本 bundle 排在 js/00-core.js
           之前，首帧渲染时全局 icon() 还不存在，ico() 只能返回空串；制服的办法是
           init() 就绪后 refresh() 触发的那次重绘把图标补上。`v-once` 会让这次重绘失效，
           于是 AI 与设置两颗键永远是两个空方块（不报错、hover 有效、点了也有效）。
           加 v-once 的理由本来也不成立：旧代码只给这两颗键**挂监听**，从不往里写内容，
           而 Vue 重绘同一个 vnode 形状时是就地 patch，元素节点与监听都还在。 -->
      <div class="foot-btns">
        <!-- 页脚现在只剩两颗（2026-12-12 十四改：AI 键搬到搜索框右侧）：
             一起看 + 设置。留一行注释是防止后来者以为「页脚少了一颗」是漏写。 -->
        <!-- 一起看（2026-12-12 十三改：从顶栏右端搬到 AI 管家右边）。
             顶栏删掉节目指南那颗键以后，右端只剩它一颗、孤零零贴在窗口边上；
             既然 AI 与设置已经是「全局工具」排，一起看也是同一类东西，并进来更整齐。
             id 不变 —— 80-watch 的 $('watchBtn') 与 watch-pair/audio 冒烟都按这个 id 点。
             ⚠️ 页脚这一排不能加 v-once：bundle 排在所有 js/ 之前，首帧 icon() 还不存在，
             v-once 会把空字符串永久固化 → 按钮变成空方块（不报错，stage.js 才抓得到）。 -->
        <button id="watchBtn" class="iconbtn" title="一起看：语音房间，房主切台全员跟随" aria-label="一起看">
          <span v-html="ico('users', 18)"></span>
        </button>
        <button id="settingsBtn" class="iconbtn" title="设置" aria-label="设置">
          <span v-html="ico('gear', 18)"></span>
        </button>
      </div>
    </div>
  </div>
  <!-- 宽度拖拽条（2026-12-12 四改）：绝对定位贴在侧栏右缘，9px 热区里只画 1px 线，
       平时透明、悬停/拖拽时变品牌色。感受上像「隐形的边」，不像一条滚动条。
       role=separator + aria-orientation 是这类控件的无障碍口径（读屏会报「分隔条」）。
       窄屏（<=640px）由 theme.css 的 .rail-resizer{display:none} 干掉 —— 那一档侧栏
       已经回到普通流、宽度 100%，没有可拖的余地。 -->
  <div
    class="rail-resizer"
    id="railResizer"
    role="separator"
    aria-orientation="vertical"
    aria-label="调整侧栏宽度"
    :title="`拖动调整宽度（双击复位为 ${RAIL_DEFAULT}px）`"
    @pointerdown="onResizeStart"
    @pointermove="onResizeMove"
    @pointerup="onResizeEnd"
    @pointercancel="onResizeEnd"
    @dblclick="resetRailW"
  ></div>
</template>
