// 逐面计算样式快照闸门（B 版 P5 起，P5b 通用化）。
//
// 与 drawers-shape.js 的分工：那个比**结构**（节点/id/class/text），这个比**外观**（计算样式）。
// 搬迁一个面的样式时标记不动，结构快照看不出来；风险全在「值搬错了」「某条规则被覆盖了」，
// 只有逐元素比计算样式能一次兜住。
//
// 用法：
//   node tools/smoke/face-style.js --face rail --write            # 改造前采基线
//   node tools/smoke/face-style.js --face rail                   # 改造后比对
//   node tools/smoke/face-style.js --face rail --against http://127.0.0.1:39118
//                                                               # 直接与另一份代码 A/B 比
//
// 口径（和顶栏那份同一套，属性表在 topbar-props.js 单点维护）：
//   · 元素身份 = id；没 id 的用「序号 + tag + 第一个 class」，DOM 顺序必须一致
//   · 主题类属性严格相等；布局类给 ±1px（字体度量有亚像素差）
//   · 浅色 + 深色各跑一轮
//   · 一个面可以有多个步骤（抽屉要一个个打开），每步记一组
//   · 每步可选 pre（open 之前跑）/ open（调全局函数打开）/ post（open 之后跑）：
//     内容由远端数据生成的容器（#egGrid、#eg 面板）必须靠 pre/post 注入同构标记，
//     否则基线不可复现（详见 EG_GRID_POST 上面那段）。
const fs = require('fs');
const path = require('path');
const { chromium, executablePath } = require('./pw-launch.js');
const { STRICT, LOOSE } = require('./topbar-props.js');

const PROPS = [...STRICT, ...LOOSE];
const argv = process.argv.slice(2);

// 节目单面板的内容由 36-epg-ui.js 按真实 EPG 数据生成，冒烟环境没有 EPG → 默认是空壳。
// 这里注入一段**同构标记**：两个版本注入的是同一段 HTML，所以比出来的仍然是
// 「同一批选择器（.epg-head / .epg-days / .epg-tl / .tl-* / .eg-block）的计算样式」。
// 不这么做的话，P5c 搬走的那 40 条 .tl-* 规则等于一条都没被验证过。
const EPG_STUB = [
  '<div class="epg-head"><span>正在播</span><span class="epg-sub">CCTV-1</span>'
  + '<span class="epg-empty">暂无节目单</span></div>',
  '<div class="epg-days"><span class="epg-day-label">今天</span></div>',
  '<div class="epg-tl"><div class="epg-tl-track"><div class="epg-tl-scale">'
  + '<div class="eg-tick"><span>20:00</span></div><div class="eg-tick"><span>21:00</span></div></div>',
  '<div class="epg-tl-row">'
  + '<div class="eg-block now"><div class="tl-time">20:00</div><div class="tl-title">新闻联播</div>'
  + '<span class="eg-live">LIVE</span><div class="tl-bar"><i></i></div>'
  + '<div class="tl-ops"><button class="tl-ic" data-act="rec"></button>'
  + '<button class="tl-ic" data-act="book"></button></div></div>'
  + '<div class="eg-block"><div class="tl-time">21:00</div><div class="tl-title">焦点访谈</div></div></div>',
  '<div class="tl-nowline"></div></div></div>',
].join('');
const EPG_PRE = "const e = document.getElementById('epg');"
  + ' e.innerHTML = ' + JSON.stringify(EPG_STUB) + '; e.hidden = false;';

// 节目指南**抽屉**（#egGrid）比上面那个面板更麻烦：它的内容由 85-epggrid.js 的
// renderEpgGrid() 按**真实 EPG 数据**生成——有几行取决于远端 XMLTV 覆盖到哪些台，
// 画哪个时间窗取决于「现在」，块有多宽取决于节目时长。冻时钟（FIXED_TIME）只能冻住
// Date.now()，冻不住「有没有节目」。
//
// 2026-12-10 实测：同一份代码连跑两次，egGrid 的高度就在 1161px / 961px 之间跳，
// 一次刷出 1200+ 处假红；`git stash` 回到改动前同样复现，所以不是哪次改动弄坏的，
// 而是这一步的采样天生不可复现（同 validation-map.md §2.6f：拿不可靠的输入当基线，
// 等于给自己发一张「随便改都能红」的告示）。
//
// 修法同 EPG_STUB：注入一段**同构标记**，两个版本注入同一段 HTML，比的仍然是
// 「同一批选择器的计算样式」(.eg-headrow/.eg-chan/.eg-no/.eg-cname/.eg-track/.eg-tick/
// .eg-block 的 past|now|next|has-ops/.eg-bt/.eg-ops/.eg-ic/.eg-live/.eg-nowline/.egd-*)。
//
// 必须挂在 post（open 之后）而不是 pre：openEpgGrid() 里那句 renderEpgGrid() 会把
// #egGrid 的 innerHTML 整个重写，pre 写进去的会被当场冲掉。
const EG_GRID_HTML = [
  '<div class="eg-headrow"><div class="eg-chan eg-chan-head">频道 / 时间</div>',
  '<div class="eg-track" style="width:1400px">',
  '<div class="eg-tick" style="left:0px"><span>01:00</span></div>',
  '<div class="eg-tick" style="left:360px"><span>03:00</span></div>',
  '<div class="eg-tick" style="left:720px"><span>05:00</span></div></div></div>',
  '<div class="eg-row" data-idx="0"><div class="eg-chan"><span class="eg-no">1</span>',
  '<img class="eg-logo" alt=""><span class="eg-cname">CCTV-1 综合</span></div>',
  '<div class="eg-track" style="width:1400px">',
  '<div class="eg-block past" style="left:0px;width:150px"><span class="eg-bt">午夜剧场</span></div>',
  '<div class="eg-block now has-ops" style="left:153px;width:240px">',
  '<span class="eg-live">直播</span>',
  '<span class="eg-ops"><button class="eg-ic" data-act="book"></button>',
  '<button class="eg-ic" data-act="rec"></button></span>',
  '<span class="eg-bt">新闻联播</span></div>',
  '<div class="eg-block next" style="left:396px;width:120px"><span class="eg-bt">焦点访谈</span></div>',
  '</div></div>',
  '<div class="eg-row" data-idx="1"><div class="eg-chan"><span class="eg-no">2</span>',
  '<img class="eg-logo" alt=""><span class="eg-cname">湖南卫视 · 很长的频道名用来试截断</span></div>',
  '<div class="eg-track" style="width:1400px">',
  '<div class="eg-block next has-ops" style="left:0px;width:300px">',
  '<span class="eg-ops"><button class="eg-ic" data-act="book"></button></span>',
  '<span class="eg-bt">综艺大观</span></div></div></div>',
  '<div class="eg-nowline" style="left:260px"></div>',
].join('');
const EG_DETAIL_HTML = '<div class="egd-main"><div class="egd-title">新闻联播'
  + '<span class="egd-sub">CCTV-1 综合 · 01:00–03:00</span></div>'
  + '<div class="egd-ops"><button class="ec-btn book" id="egBook">预约</button>'
  + '<button class="ec-btn" id="egRec">录制</button>'
  + '<button class="ec-btn" id="egWatch">看这个台</button></div></div>';
const EG_GRID_POST = [
  "const g = document.getElementById('egGrid'); if (!g) throw new Error('缺 #egGrid');",
  // renderEpgGrid() 会把宽度写死成 (216+track+20)px，清掉让它回到 CSS 的 min-width:100%
  ' g.style.width = "";',
  ' g.innerHTML = ' + JSON.stringify(EG_GRID_HTML) + ';',
  // 详情条同理：真实渲染只会在「有节目」时填 #egDetail，这里固定成一份可见的
  " const d = document.getElementById('egDetail');",
  ' if (d) { d.innerHTML = ' + JSON.stringify(EG_DETAIL_HTML) + '; d.hidden = false; }',
  " const s = document.getElementById('egScroll'); if (s) s.scrollLeft = 0;",
].join('');

// 面定义：root 是取样根，open 是「先调哪个全局函数把这块打开」
const FACES = {
  rail: {
    desc: '侧栏（分类行 / 频道卡片 / 页脚计数）',
    // 侧栏列表里的台标是 loading="lazy"：视口外（y≈2140）的卡片是否被浏览器提前加载取决于
    // 网络启发式 → 采样时 img 宽 0px 或 67px 两种状态都可能出现（2026-12-16 深色侧 18 处假红）。
    // 采样前统一改成 eager，再配合 grab() 里的 waitImages() 等全部加载完，基线才可复现。
    steps: [{ name: 'rail', root: '#rail', post: "document.querySelectorAll('#rail img').forEach((i) => { i.loading = 'eager'; });" }],
  },
  now: {
    desc: '播放信息条 + 控制条按钮',
    steps: [
      { name: 'nowbar', root: '#nowbar' },
      { name: 'playbar', root: '.playbar' },   // 控制条与信息条共用 .ctl / .volwrap 一族
    ],
  },
  // P5c 起：画面区浮层（空状态 / 暂停徽标 / 频道角标 / 共享画面层）与壳层浮层
  // （访问门 / 通话条 / 节目单面板 / toast）。这些元素在首屏就在 DOM 里，只是 hidden 或被
  // 内容填充前是空壳，所以要先用 step.pre 把它们显示出来 / 渲染出来。
  stage: {
    desc: '画面区浮层（空状态 / 暂停徽标 / 频道角标 / 共享画面层）',
    // 采样前摘掉空闲淡出的 .idle：53-streaminfo 的 SI_IDLE_MS 一次性定时器会让右上角流信息键
    // 在采样前变成 opacity:0，基线是未空闲的 .62 → 偶发 1 处假红（2026-12-16 复现）。
    // 摘掉后 opacity 有过渡（0→.62），必须等 getAnimations 全部跑完再采样，否则读到过渡中间值如 0.0027。
    steps: [{
      name: 'screen', root: '#screen',
      // ⚠️ 摘掉后立刻调 getAnimations() 拿不到刚启动的过渡（transition 要等一次样式重算才创建，
      //    实测会读到过渡起点 0.0027）→ 先按 --dur-base(150ms) 等够，再等剩余动画收尾。
      post: "document.querySelectorAll('#screen .idle').forEach((el) => el.classList.remove('idle'));"
        + ' return new Promise((r) => setTimeout(r, 320)).then(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))));',
    }],
  },
  chrome: {
    desc: '壳层浮层（访问门 / 通话条 / 节目单面板 / toast）',
    steps: [
      { name: 'auth', root: '#authGate', pre: "document.getElementById('authGate').hidden = false;" },
      { name: 'watchbar', root: '#watchBar', pre: "document.getElementById('watchBar').hidden = false;" },
      { name: 'epg', root: '#epg', pre: EPG_PRE },
      // .toast 的可见态靠 .on；只调 toast() 不点 .on 采到的还是隐藏态
      { name: 'toast', root: '.toast', pre: "if (typeof toast === 'function') toast('样式快照'); const t = document.querySelector('.toast'); if (t) t.classList.add('on');" },
    ],
  },
  drawers: {
    desc: '五个抽屉（提醒浮层采一次：两份清单同屏）',
    /* 2026-12-12 十改：recScrim / bookScrim 合并成 notifyScrim。一个壳两段内容，
       两段都要采 —— 而且必须**分两步**：可见的那段与 hidden 的那段几何完全不同。
       2026-12-13 十五改：分段条撤了，两份清单上下摞着同屏可见，`[data-npane]` 一个不剩，
       于是两步合成一步（原 notifyBook / notifyRec 采的是**同一份内容**的两个滚动位置，
       `openNotifyDrawer('rec')` 只会把 body 滚下去一屏 —— 那不是两个面，是同一个面的两种滚动）。 */
    steps: [
      { name: 'settings', root: '#settingsScrim', open: ['setSettingsOpen', [true]] },
      { name: 'notify', root: '#notifyScrim', open: ['openNotifyDrawer', ['book']] },
      { name: 'ai', root: '#aiScrim', open: ['openAiDrawer', []] },
      { name: 'epggrid', root: '#epgGridScrim', open: ['openEpgGrid', []], post: EG_GRID_POST },
      { name: 'watch', root: '#watchScrim', open: ['openWatchDrawer', []] },
    ],
  },
};

const face = (argv[argv.indexOf('--face') + 1] || '').replace(/^-+/, '');
if (!FACES[face]) {
  console.error('用法: node tools/smoke/face-style.js --face <' + Object.keys(FACES).join('|') + '> [--write] [--against <url>]');
  process.exit(2);
}
const DEF = FACES[face];
const WRITE = argv.includes('--write');
const againstIdx = argv.indexOf('--against');
const AGAINST = againstIdx >= 0 ? argv[againstIdx + 1] : null;
const urlArg = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--face' && argv[i - 1] !== '--against');
const BASE = urlArg || 'http://127.0.0.1:39107';
const FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'face-style-' + face + '.json');
const VIEWPORT = { width: 1440, height: 900 };
// 固定一个「现在」：基线采集与比对必须看到同一个时刻（见 grab() 里的说明）
const FIXED_TIME = new Date('2026-12-10T01:30:00+08:00');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (cond, label, extra) => {
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' → ' + extra : ''));
  if (!cond) fail = 1;
};

const norm = (v) => String(v).replace(/\s+/g, ' ').trim()
  .replace(/rgba?\(([^)]+)\)/g, (m, inner) => {
    const p = inner.split(',').map((s) => s.trim());
    return 'rgb(' + p.slice(0, 3).join(',') + (p[3] && p[3] !== '1' ? ',' + p[3] : '') + ')';
  });

/** 数字片段允许 ±1（布局派生值），其余逐字比 */
function looseEqual(a, b) {
  const tok = (s) => String(s).match(/[-\d.]+|[^\d.]+/g) || [];
  const x = tok(a), y = tok(b);
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) {
    const nx = Number(x[i]), ny = Number(y[i]);
    if (!Number.isNaN(nx) && !Number.isNaN(ny) && x[i].trim() !== '' && y[i].trim() !== '') {
      if (Math.abs(nx - ny) > 1) return false;
    } else if (x[i] !== y[i]) return false;
  }
  return true;
}

async function grab(browser, base, theme) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  const page = await ctx.newPage();
  // 冻住墙上时间：节目指南的时间轴按「现在」排布，「正在播」进度条按当前时刻算宽度，
  // 所以两次测量只要隔几分钟，位置就会差几像素（P4 那次是 2010 个元素刷出上千条假红）。
  // 只固定 Date.now()/new Date() 的返回值，不动定时器——用 clock.install() 会连 setTimeout
  // 一起冻住，App 的渲染轮询就不跑了，闸门直接空转。
  await page.clock.setFixedTime(FIXED_TIME);
  await ctx.addInitScript((t) => {
    try {
      document.cookie = 'kaitai-auth-ok=ok; path=/';
      localStorage.setItem('kaitai-theme', t);
    } catch (e) { /* 隐私模式：下面会如实失败 */ }
  }, theme);
  // 一起看的打开函数有前置闸（无 watchApi 直接 toast 返回），注入不可达端点把闸门放过去
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('kaitai-endpoints', JSON.stringify({ watchApi: 'http://127.0.0.1:1/__smoke' }));
    } catch (e) { /* 同上 */ }
  });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await sleep(1900);
  // 等 <img> 全部加载完再采样：侧栏频道卡片的台标图在 onload 前占位宽 0、加载后才有宽
  // （浅色 ./logo/ink/、深色 ./logo/tv/，切主题会重新加载）。深色切完只等 320ms 时偶发
  // 「部分台标还没加载」→ rail 面 dark 侧 18 处 0px→67px 假红（2026-12-16 复现）。
  // ⚠️ 只等「非 lazy」的图：侧栏列表 60 张台标默认 loading="lazy"，视口外永不加载，
  //   若把它们也算进来会每次干等 1500ms 超时，把采样时序拖过 SI_IDLE_MS(5s) 让 stage 面假红。
  //   需要它们加载的面（rail）在 step.post 里先改成 eager 再进来等。
  const waitImages = () => page.evaluate(() => Promise.all([...document.images].filter((i) => i.loading !== 'lazy').map((i) => (i.complete ? 0 : new Promise((r) => {
    i.onload = i.onerror = r;
    setTimeout(r, 1500);
  })))));
  await waitImages();
  if (theme === 'dark') {
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await sleep(320);
    await waitImages();
    await sleep(120);   // 等 transition 走完，否则读到过渡起点的值
  }

  const out = {};
  for (const step of DEF.steps) {
    if (step.pre) {
      await page.evaluate('(() => { ' + step.pre + ' })()')
        .catch((e) => { console.log('  预处理 ' + step.name + ' 失败: ' + e.message.slice(0, 120)); });
      await sleep(450);
    }
    if (step.open) {
      await page.evaluate(([fn, args]) => {
        const f = window[fn];
        if (typeof f !== 'function') throw new Error('缺打开函数 ' + fn);
        f(...args);
      }, step.open).catch((e) => { console.log('  打开 ' + step.name + ' 失败: ' + e.message.slice(0, 120)); });
      await sleep(450);
    }
    // post：**open 之后**再把内容固定下来。pre 是 open 之前跑；凡是「打开函数自己会
    // 重写 innerHTML」的容器（#egGrid 就是），pre 写进去的会被当场冲掉，只能靠 post。
    if (step.post) {
      await page.evaluate('(() => { ' + step.post + ' })()')
        .catch((e) => { console.log('  后处理 ' + step.name + ' 失败: ' + e.message.slice(0, 120)); });
      await sleep(260);
    }
    await waitImages();
    out[step.name] = await page.evaluate(({ rootSel, props }) => {
      const root = document.querySelector(rootSel);
      if (!root) return null;
      return [root, ...root.querySelectorAll('*')].map((el, i) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const first = (el.getAttribute('class') || '').trim().split(/\s+/)[0] || '';
        const key = el.id || `#${i}:${el.tagName.toLowerCase()}.${first}`;
        return [key, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height),
          ...props.map((p) => cs[p])];
      });
    }, { rootSel: step.root, props: PROPS });
    if (step.open) {
      // closeDrawer 是通用的（DRAWER_IDS 单点维护），没它就直接按 Esc 清场
      await page.evaluate((id) => {
        if (typeof window.closeDrawer === 'function') window.closeDrawer(id);
        else window.hideAllDrawers && window.hideAllDrawers();
      }, step.root.slice(1)).catch(() => { /* 关不掉下一步会自己覆盖 */ });
      await sleep(220);
    }
  }
  await ctx.close();
  return out;
}

// 按**元素身份**对齐的比对（KEYED=1 时启用）。
//
// 为什么需要它：索引比对的前提是「DOM 顺序不变」。可面板结构重排（设置面板加左侧分类栏、
// 侧栏顶部多插一颗提醒键）会让插入点之后的**每一个**元素都算差异，几百条红里
// 真回归混在位移噪声中看不出来 —— 这正是重采基线前最危险的时刻。
// 按身份对齐后只剩三类可读信息：新增了谁、消失了谁、同一元素哪个值变了。
// 判据：新增/消失必须能逐条对上「本次改动的设计意图」；值变化必须是零或能解释。
function compareKeyed(label, a, b) {
  if (!a || !b) { ok(false, label + '：有一侧没抓到'); return 1; }
  const SHOW = Number(process.env.KEYED_SHOW || 40);
  let diffs = 0;
  const lines = [];
  const note = (m) => { if (lines.length < SHOW) lines.push(m); diffs += 1; };
  // 身份标签里带序号（`#12:span.ri`），插入一个元素就让它后面所有标签平移，
  // 直接按标签对齐会退化成「全新增 / 全消失」。这里剥掉序号前缀，用
  // 「tag.class + 该 tag.class 第几次出现」当身份 —— 对插入/删除稳定，
  // 只有同类元素的相对顺序变了才失效。
  const identOf = (r) => String(r[0]).replace(/^#\d+:/, '');
  const keyed = (arr) => {
    const seen = new Map(), m = new Map();
    arr.forEach((r) => {
      const k0 = identOf(r);
      const n = (seen.get(k0) || 0) + 1;
      seen.set(k0, n);
      const k = k0 + '@' + n;
      if (!m.has(k)) m.set(k, r);
    });
    return m;
  };
  const ma = keyed(a), mb = keyed(b);
  const added = [...mb.keys()].filter((k) => !ma.has(k));
  const gone = [...ma.keys()].filter((k) => !mb.has(k));
  added.forEach((k) => note('+ ' + k));
  gone.forEach((k) => note('- ' + k));
  for (const [k, x] of ma) {
    const y = mb.get(k);
    if (!y) continue;
    let hit = false;
    for (let i = 1; i <= 4; i++) {
      if (Math.abs(x[i] - y[i]) > 1) { note(`${k} 位置/尺寸 ${x.slice(1, 5)} → ${y.slice(1, 5)}`); hit = true; break; }
    }
    if (hit) continue;
    for (let i = 5; i < x.length; i++) {
      const p = PROPS[i - 5];
      const same = LOOSE.includes(p) ? looseEqual(x[i], y[i]) : norm(x[i]) === norm(y[i]);
      if (!same) note(`${k}.${p}: ${JSON.stringify(x[i])} → ${JSON.stringify(y[i])}`);
    }
  }
  lines.forEach((l) => console.log('  ' + l));
  if (diffs > lines.length) console.log('  …另有 ' + (diffs - lines.length) + ' 条未显示');
  ok(diffs === 0, `${label}（${a.length}→${b.length} 个元素，按身份对齐）`,
    diffs === 0 ? '0 处差异'
      : `新增 ${added.length} / 消失 ${gone.length} / 存续元素值变化 ${diffs - added.length - gone.length}`);
  return diffs;
}

function compare(label, a, b) {
  if (process.env.KEYED) return compareKeyed(label, a, b);
  let diffs = 0;
  const note = (m) => { if (diffs < 20) console.log('  ' + m); diffs += 1; };
  if (!a || !b) { ok(false, label + '：有一侧没抓到'); return 1; }
  if (a.length !== b.length) note(`元素数 ${a.length} → ${b.length}`);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i], y = b[i];
    if (!x || !y) { note(`${i} 一侧缺元素`); continue; }
    if (x[0] !== y[0]) { note(`${i} 元素身份 ${x[0]} → ${y[0]}`); continue; }
    for (let k = 1; k <= 4; k++) {
      if (Math.abs(x[k] - y[k]) > 1) { note(`${x[0]} 位置/尺寸 ${x.slice(1, 5)} → ${y.slice(1, 5)}`); break; }
    }
    for (let k = 5; k < x.length; k++) {
      const p = PROPS[k - 5];
      const same = LOOSE.includes(p) ? looseEqual(x[k], y[k]) : norm(x[k]) === norm(y[k]);
      if (!same) note(`${x[0]}.${p}: ${JSON.stringify(x[k])} → ${JSON.stringify(y[k])}`);
    }
  }
  ok(diffs === 0, `${label}（${a.length} 个元素）`, diffs === 0 ? '0 处差异' : diffs + ' 处差异');
  return diffs;
}

(async () => {
  const browser = await chromium.launch({
    executablePath,
    headless: true, args: ['--no-first-run'],
  });
  console.log(`== ${face}：${DEF.desc}（${DEF.steps.length} 步，浅色 + 深色）`);
  let diffs = 0;

  if (WRITE) {
    const out = {
      note: '由 tools/smoke/face-style.js --write 生成；口径见该文件头部注释',
      face, at: new Date().toISOString().slice(0, 10), __props: PROPS,
    };
    for (const theme of ['light', 'dark']) out[theme] = await grab(browser, BASE, theme);
    const missing = DEF.steps.filter((s) => !out.light[s.name] || !out.light[s.name].length);
    ok(missing.length === 0, '每步都取到元素', DEF.steps.map((s) => s.name + ':' + ((out.light[s.name] || []).length)).join(' '));
    if (!fail) {
      fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
      fs.writeFileSync(FIXTURE, JSON.stringify(out) + '\n');
      const kb = (fs.statSync(FIXTURE).size / 1024).toFixed(0);
      console.log('基线已写入 ' + path.relative(path.join(__dirname, '..', '..'), FIXTURE) + `（${kb}KB）`);
    }
  } else if (AGAINST) {
    for (const theme of ['light', 'dark']) {
      const a = await grab(browser, AGAINST, theme);
      const b = await grab(browser, BASE, theme);
      for (const s of DEF.steps) diffs += compare(`${theme}/${s.name}`, a[s.name], b[s.name]);
    }
  } else {
    const base = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    for (const theme of ['light', 'dark']) {
      const b = await grab(browser, BASE, theme);
      for (const s of DEF.steps) diffs += compare(`${theme}/${s.name}`, base[theme][s.name], b[s.name]);
    }
  }

  await browser.close();
  console.log('\nFACE-STYLE(' + face + '): ' + (diffs || fail ? 'FAIL' : 'OK'));
  process.exit(diffs || fail ? 1 : 0);
})();
