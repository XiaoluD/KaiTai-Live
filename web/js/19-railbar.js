'use strict';
/* ---------- 影院模式的 64px 图标轨（data-layout=cinema） ----------
 *
 * 为什么要有这个文件：`.rail` 是 Vue 渲染的一整个「图标头 + 分类 + 搜索 + 列表 +
 * 底栏」的纵向流，CSS 拆不出独立的一列 —— 想只靠样式做出图标轨，只能把列表挤成
 * 一条缝。所以图标轨必须是**新增的 DOM**。
 *
 * 三条硬约束，决定它长现在这样：
 *
 * 1) 挂在 `.layout` 下、`.rail` **旁边**，不挂在 `.rail` 里。
 *    `.rail` 是 Vue 的挂载点（#rail），往里塞节点会被下一次 patch 抹掉；
 *    兄弟节点 Vue 不认识，一次建好就再没人碰它。
 *
 * 2) 按钮**全部转发**给现有元素，不复制任何逻辑。
 *    图标节点是克隆现有 `<svg>` 来的，不是抄一遍 path —— 以后换图标只改一处。
 *    点击走 `el.click()`：绑定在真实按钮上的监听、aria、禁用态全都跟着走。
 *    代价是被转发的那颗按钮必须存在；查不到就静默跳过（railbar 上少一颗，不报错）。
 *
 * 3) 只在 ≥961px 且 data-layout=cinema 时显示（见 patch-layouts.css）。
 *    手机/平板不建这条轨：那两档的骨架是纵排，64px 图标轨无处安放。
 */

/* 图标源：全部是**现有节点**的选择器（取它里面的 <svg>）。
   顺序照原型 .skin-cinema .railbar：列表/节目单/收藏/最近/搜索 →
   分隔 → 提醒/一起看/设置。
   2026-12-15 改：用户「影院模式下，把设置图标提到一起看的下面，大小也做个匹配」——
   设置原先被弹性空隙顶到列底（和播放键同中线），现在紧跟在一起看下面、不再单独贴底；
   弹性空隙（rb-sp）一起去掉，列里已没有需要贴底的东西。 */
const RB_ITEMS = [
  {
    key: 'list', title: '频道列表', label: '频道列表',
    icon: '#railToggle',
    act: function () { clickEl('#railToggle'); }
  },
  {
    key: 'epg', title: '节目单', label: '节目单',
    icon: '#groups .qbtn[data-guide]',
    act: function () { clickEl('#groups .qbtn[data-guide]'); }
  },
  {
    key: 'fav', title: '收藏', label: '收藏',
    icon: '#groups .qbtn[title="收藏"]',
    act: function () { ensurePanel(); clickEl('#groups .qbtn[title="收藏"]'); }
  },
  {
    key: 'recent', title: '最近观看', label: '最近观看',
    icon: '#groups .qbtn[title="最近观看"]',
    act: function () { ensurePanel(); clickEl('#groups .qbtn[title="最近观看"]'); }
  },
  {
    key: 'search', title: '搜索（/）', label: '搜索',
    icon: '.rail-search .rs-ico',
    act: function () {
      ensurePanel();
      requestAnimationFrame(function () {
        const q = document.getElementById('q');
        if (q) { try { q.focus(); q.select(); } catch (e) {} }
      });
    }
  },
  { div: true },
  {
    key: 'notify', title: '提醒：预约与录制任务', label: '提醒',
    icon: '#notifyBtn',
    act: function () { clickEl('#notifyBtn'); }
  },
  {
    key: 'watch', title: '一起看：语音房间，房主切台全员跟随', label: '一起看',
    icon: '#watchBtn',
    act: function () { clickEl('#watchBtn'); }
  },
  {
    key: 'settings', title: '设置', label: '设置',
    icon: '#settingsBtn',
    act: function () { clickEl('#settingsBtn'); }
  }
];

function clickEl(sel) {
  const el = document.querySelector(sel);
  if (el && typeof el.click === 'function') el.click();
  return !!el;
}

/* 列表相关的动作要求面板是展开的：面板收起时 .rail 是 visibility:hidden，
   按钮照旧能点（程序化点击不看可见性），但用户看不到结果 —— 那比点了没反应更糟。
   所以先展开再动作，一次点击到位。 */
function ensurePanel() {
  if (document.body.classList.contains('rail-collapsed')) clickEl('#railToggle');
}

function rbCloneIcon(sel) {
  const host = document.querySelector(sel);
  const svg = host && host.querySelector ? host.querySelector('svg') : null;
  if (!svg) return null;
  const c = svg.cloneNode(true);
  /* 现有图标带 width/height 属性（16~20 不等）。图标轨统一 20，
     属性给 CSS 让位：去掉它，否则窄屏媒体查询里的尺寸也会被压住。 */
  c.removeAttribute('width');
  c.removeAttribute('height');
  c.setAttribute('class', 'rb-ico');
  c.setAttribute('aria-hidden', 'true');
  c.setAttribute('focusable', 'false');
  return c;
}

function buildRailbar() {
  if (document.querySelector('.rb-railbar')) return true;
  const host = document.querySelector('.layout') || document.body;
  const bar = document.createElement('nav');
  bar.className = 'rb-railbar';
  bar.setAttribute('aria-label', '主功能');

  /* 品牌标（30×30 圆角方块 + 「开」字）已于 2026-12-14 晚按用户要求删除：
   *   「影院模式下，去掉顶部开图标。」
   * 它本来只是这条轨的视觉锚点，没有交互、没有状态。删掉之后 RB_ITEMS 直接从
   * 「频道列表」开始 —— 那是第一个**有功能**的图标，也是这条轨真正的起点。
   * ⚠️ 别顺手把 body.mac 那条 `padding-top: 58px` 一起撤了：那 58px 是给
   * 窗口红绿灯（原生 DragStripView 覆盖顶部 52px）让位的，品牌标只是恰好住进去。 */

  let built = 0;
  RB_ITEMS.forEach(function (it) {
    if (it.div) {
      const d = document.createElement('div');
      d.className = 'rb-div';
      d.setAttribute('role', 'separator');
      bar.appendChild(d);
      return;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'rb';
    b.id = 'rb-' + it.key;
    b.title = it.title;
    b.setAttribute('aria-label', it.label);
    const ic = rbCloneIcon(it.icon);
    if (ic) { b.appendChild(ic); built++; }
    else b.textContent = it.label.slice(0, 1);   // 源图标没渲染出来时的降级
    b.addEventListener('click', function () { try { it.act(); } catch (e) { console.error('[railbar]', it.key, e); } });
    bar.appendChild(b);
  });

  host.insertBefore(bar, host.firstChild);
  return built > 0;
}

/* 右侧的「频道列表」高亮跟着面板开合，「节目单」高亮跟着节目指南浮层 ——
   和原型 `railList.on` / `railFav.on` 的行为对齐。用 MutationObserver 而不是在
   每处调用点埋钩子：面板开合有三条路径（railToggle / railExpand / 快捷键），
   节目指南也有两条，埋钩子必然漏一条。
   注意「节目单」到的不是 #epg（那是单频道的节目条，在舞台上），
   而是 #epgGridScrim —— 侧栏那颗节目指南键真正打开的是全频道节目指南浮层。 */
let rbObserver = null;
function syncRailbar() {
  const collapsed = document.body.classList.contains('rail-collapsed');
  const list = document.getElementById('rb-list');
  if (list) list.classList.toggle('on', !collapsed);
  const grid = document.getElementById('epgGridScrim');
  const epgBtn = document.getElementById('rb-epg');
  if (epgBtn) epgBtn.classList.toggle('on', !!(grid && !grid.hidden));
  /* SET-VIEW（2026-12-16）：设置打开时（body.settings-view）高亮图标轨上的设置键；
     与侧栏齿轮的激活态、#settingsBtn[aria-pressed] 同一事实的三个投影。 */
  const setBtn = document.getElementById('rb-settings');
  if (setBtn) setBtn.classList.toggle('on', document.body.classList.contains('settings-view'));
}

function setupRailbar() {
  try {
    if (!buildRailbar()) {
      /* 侧栏是 Vue 异步挂载的，第一次跑大概率还没渲染出 .quick-row。
         指数退避重试，最多约 2.4s —— 再晚就不该等了，宁可少两颗图标。 */
      let tries = 0;
      const tick = function () {
        if (buildRailbar() || ++tries > 8) { syncRailbar(); startRbObserver(); return; }
        setTimeout(tick, 80 * tries);
      };
      setTimeout(tick, 60);
      return;
    }
    syncRailbar();
    startRbObserver();
  } catch (e) {
    console.error('[railbar] 初始化失败', e);
  }
}

function startRbObserver() {
  if (rbObserver) return;
  rbObserver = new MutationObserver(syncRailbar);
  rbObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  ['epgGridScrim', 'epg'].forEach(function (id) {
    const el = document.getElementById(id);
    if (el) rbObserver.observe(el, { attributes: true, attributeFilter: ['hidden'] });
  });
  syncRailbar();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', function () { setTimeout(setupRailbar, 0); });
} else {
  setTimeout(setupRailbar, 0);
}
