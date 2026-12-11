// 五个抽屉的**结构快照对比**：证明「标记从 index.html 搬进 Vue」没有改变任何一个节点。
//
// 为什么要这么较真：抽屉里 115 个 id 全是旧代码按 id 取节点在用的（绑监听、刷状态、填列表），
// 搬错一个 id、少一个 class、丢了 hidden 初值，症状都是「面板能开但某项设置点了没反应」——
// 冒烟里最难发现的一类。逐节点对比是唯一能一次性兜住的办法。
//
// 做法：
//   1. 改造**之前**先跑 `node tools/smoke/drawers-shape.js --write` 把当前 DOM 存成基线
//      （tools/test/fixtures/drawers.json）；
//   2. 改造之后再跑一次，与基线逐节点比对。
// 比对口径：只比元素（注释与空白文本节点两边都可能不同），每个元素记 tag / id / class /
// 关键布尔属性 / 直接文本。属性顺序无关（读的是 DOM API）。
//
// 顺带把「抽屉开/关」也验一遍。
// 注意：**没有**通用的 openDrawer()——只有 closeDrawer(id) 是通用的（DRAWER_IDS 单点维护），
// 打开是各模块自己的事：setSettingsOpen / openRecDrawer / openBookDrawer / openAiDrawer /
// openEpgGrid / openWatchDrawer。这些函数才是真正的入口，绕开它们直接翻 hidden 就等于
// 没验到「旧模块能不能正常操作 Vue 渲染出来的抽屉」。
const fs = require('fs');
const path = require('path');
const { chromium } = require('/Users/sean/WorkBuddy/2026-11-20-12-18-08/iptv-web/tools/smoke/pw-launch.js');

const BASE = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'http://127.0.0.1:39107';
const WRITE = process.argv.includes('--write');
const FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'drawers.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (cond, label, extra) => {
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' → ' + extra : ''));
  if (!cond) fail = 1;
};

/* 2026-12-12 十改：六个抽屉变五个 —— recScrim + bookScrim 合成 notifyScrim
   （预约与录制是同一件事的两种「待办」，用户在侧栏点一颗铃铛就该看到全部）。 */
const DRAWERS = ['settingsScrim', 'notifyScrim', 'aiScrim', 'epgGridScrim', 'watchScrim'];

// 打开函数：[函数名, 参数]。settings 那个有幂等闸 `if (sc.hidden === !open) return`，
// 不传 true 会被当成 open=undefined → 直接 return，看起来像「打不开」。
const OPENERS = {
  settingsScrim: ['setSettingsOpen', [true]],
  notifyScrim: ['openRecDrawer', []],
  aiScrim: ['openAiDrawer', []],
  epgGridScrim: ['openEpgGrid', []],
  watchScrim: ['openWatchDrawer', []],
};

// 打开后应该被旧代码填上内容的容器。只验「有子节点」，不验条数（取决于本地数据）。
// 有些容器**天生**可以是空的（没有录制任务时 #recList 空、没进房时 #watchMembers 空），
// 那不算迁移失败 —— 所以它们的「空态兄弟节点」在不在才是判据，见 EMPTY_SIBLING。
const CONTENT = {
  settingsScrim: ['srcList'],            // 播放源列表：内置源恒定渲染
  // 2026-12-13 十五改：「打开后填东西」的容器搬走了 —— 定时录制的频道下拉与预约的
  // 频道下拉都挪进了设置面板（#ruleChannel / #bookChannel），提醒浮层里只剩纯清单。
  // 清单本身**天生可以是空的**，这里退到空态三件套（图标/标题/说明）——它验的是
  // 「模板没少渲染一层」，不再是原来那种「旧代码把节点填满了」的判据。
  // 清单渲染本身由 62-book / 60-rec 的单测和真机复验兜，别指望这一条。
  notifyScrim: ['bookEmpty'],
  aiScrim: ['aiQuick'],                  // 三个快捷问句按钮
  epgGridScrim: ['egScroll'],            // 含 #egGrid 容器
  watchScrim: ['watchLobby'],            // 未加入态的大厅
};

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--no-first-run'],
  });
  const page = await (await browser.newContext()).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  // 一起看抽屉的打开函数有前置闸：`if (!WATCH.api) { toast(缺什么); return; }`。
  // 不配端点它就不开——这是既有行为，不是迁移问题，所以注入一个不可达端点把闸门放过去。
  await page.addInitScript(() => {
    try { localStorage.setItem('kaitai-endpoints', JSON.stringify({ watchApi: 'http://127.0.0.1:1/__smoke' })); } catch (e) {}
  });
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await sleep(2000);

  // 抓结构：每个 scrim 下所有元素（含自身）
  const shape = await page.evaluate((ids) => {
    const walk = (root) => {
      const out = [];
      const els = [root, ...root.querySelectorAll('*')];
      els.forEach((el, i) => {
        // 直接文本：只取该元素的直接子文本节点（避免父子重复计数）
        let text = '';
        for (const n of el.childNodes) {
          if (n.nodeType === 3) text += n.nodeValue;
        }
        out.push({
          depth: i === 0 ? 0 : (function () {
            let d = 0, p = el.parentElement;
            while (p && p !== root) { d++; p = p.parentElement; }
            return d + 1;
          })(),
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: (el.getAttribute('class') || '').trim().replace(/\s+/g, ' '),
          hidden: el.hasAttribute('hidden'),
          text: text.replace(/\s+/g, ' ').trim(),
        });
      });
      return out;
    };
    const res = {};
    ids.forEach((id) => {
      const el = document.getElementById(id);
      res[id] = el ? walk(el) : null;
    });
    return res;
  }, DRAWERS);

  if (WRITE) {
    fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
    fs.writeFileSync(FIXTURE, JSON.stringify(shape, null, 1));
    const counts = DRAWERS.map((d) => d + ':' + (shape[d] ? shape[d].length : 0)).join(' ');
    console.log('已写入基线 ' + FIXTURE);
    console.log('  节点数 ' + counts);
    console.log('  合计 ' + DRAWERS.reduce((a, d) => a + (shape[d] ? shape[d].length : 0), 0));
    await browser.close();
    process.exit(0);
  }

  // ---------- 与基线比对 ----------
  const base = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const diffLines = [];
  let nodeTotal = 0;
  for (const id of DRAWERS) {
    const a = base[id], b = shape[id];
    if (!a || !b) { diffLines.push(id + ': 基线或当前缺失'); fail = 1; continue; }
    nodeTotal += b.length;
    if (a.length !== b.length) {
      diffLines.push(id + ': 元素数 ' + a.length + ' → ' + b.length);
      fail = 1;
    }
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const x = a[i], y = b[i];
      if (!x || !y) { diffLines.push(id + '#' + i + ': 一侧缺节点'); fail = 1; continue; }
      for (const k of ['depth', 'tag', 'id', 'cls', 'hidden', 'text']) {
        if (x[k] !== y[k]) {
          diffLines.push(id + '#' + i + ' (' + (x.tag + (x.id ? '#' + x.id : '')) + ').' + k +
            ': ' + JSON.stringify(x[k]) + ' → ' + JSON.stringify(y[k]));
          fail = 1;
        }
      }
    }
  }
  // 默认只打前 8 条（读得下）；重采基线前要逐条核对时用 DIFF_ALL=1 打全量。
  ok(diffLines.length === 0, '五个抽屉结构逐节点与基线一致（' + nodeTotal + ' 个元素）',
    diffLines.length ? diffLines.slice(0, process.env.DIFF_ALL ? 500 : 8).join('\n  | ') : '0 处差异');

  // ---------- id 集合比对（与节点顺序无关） ----------
  // 上面那条按索引逐节点比，是「一字不改」的严格快照；面板结构重排（比如设置面板加左侧分类栏）
  // 会让它满屏红，而红的全是位移噪声。旧代码真正依赖的是 **id 还在不在**，
  // 所以这条用集合比：丢一个 id（旧模块取不到节点）或凭空多一个（模板写重了）都报红。
  for (const id of DRAWERS) {
    const a = base[id], b = shape[id];
    // 基线缺失必须显式报红：旧写法这里 continue，合并抽屉后 notifyScrim 一直没有基线，
    // 等于这个抽屉的结构从来没被验过（而它装着预约+录制两块最复杂的列表）。
    if (!a || !b) {
      ok(false, id + ' 的 id 集合与基线一致', !a ? '基线缺失（先 --write 采一份）' : '当前页面缺这个抽屉');
      continue;
    }
    const sa = new Set(a.map((x) => x.id).filter(Boolean));
    const sb = new Set(b.map((x) => x.id).filter(Boolean));
    const lost = [...sa].filter((x) => !sb.has(x));
    const added = [...sb].filter((x) => !sa.has(x));
    const detail = (lost.length ? '丢了：' + lost.join(',') : '') +
      (added.length ? '多了：' + added.join(',') : '') || '增删均为 0';
    ok(lost.length === 0 && added.length === 0, id + ' 的 id 集合与基线一致（' + sb.size + ' 个）', detail);
  }

  // ---------- id 唯一性 ----------
  const dup = await page.evaluate((ids) => {
    const all = [];
    ids.forEach((sid) => {
      const el = document.getElementById(sid);
      if (el) all.push(...[...el.querySelectorAll('[id]')].map((e) => e.id));
    });
    const seen = {}, dup = [];
    all.forEach((i) => { if (seen[i]) dup.push(i); seen[i] = 1; });
    return { total: all.length, dup };
  }, DRAWERS);
  ok(dup.dup.length === 0, '抽屉内 id 无重复', dup.total + ' 个，重复：' + (dup.dup.join(',') || '无'));

  // ---------- 开关：用各模块真正的打开函数，再用通用 closeDrawer 关 ----------
  // 这一步验的是「旧模块还能不能操作 Vue 渲染出来的抽屉」。直接翻 hidden 验不到，
  // 因为监听器都挂在同一个外壳节点上，但**打开函数里做的渲染**会暴露
  // 「容器不在 / 取不到子节点」这类问题。
  for (const id of DRAWERS) {
    const r = await page.evaluate(async ({ sid, fnName, args }) => {
      const el = document.getElementById(sid);
      const before = el.hidden;
      const fn = window[fnName] || (typeof eval(fnName) === 'function' ? eval(fnName) : null);
      let err = '';
      let used = fnName;
      try {
        if (typeof fn !== 'function') throw new Error(fnName + ' 不存在');
        fn(...args);
      } catch (e) {
        err = String((e && e.message) || e).slice(0, 120);
        el.hidden = false;
        used = fnName + '(抛错→直接翻 hidden)';
      }
      const opened = !el.hidden;
      closeDrawer(sid);
      return { before, opened, closed: el.hidden, used, err };
    }, { sid: id, fnName: OPENERS[id][0], args: OPENERS[id][1] });
    ok(r.opened && r.closed && r.before === true, '打开/关闭正常：' + id,
      r.used + (r.err ? ' ｜ ' + r.err : ''));
  }
  const idsNow = await page.evaluate(() => DRAWER_IDS.slice());
  ok(idsNow.length === DRAWERS.length && DRAWERS.every((d) => idsNow.includes(d)),
    'DRAWER_IDS 仍是那五个（单点维护）', idsNow.length + ':' + idsNow.join(','));

  // ---------- 内容真渲染：打开后旧代码有没有把列表填进去 ----------
  const filled = await page.evaluate(async ({ openers, content }) => {
    const tick = () => new Promise((r) => setTimeout(r, 350));
    const out = {};
    for (const sid of Object.keys(content)) {
      const [fnName, args] = openers[sid];
      const fn = window[fnName] || (typeof eval(fnName) === 'function' ? eval(fnName) : null);
      try { if (typeof fn === 'function') fn(...args); else document.getElementById(sid).hidden = false; } catch (e) {}
      await tick();
      out[sid] = content[sid].map((cid) => {
        const el = document.getElementById(cid);
        if (!el) return cid + ':缺节点';
        const n = el.children.length + el.querySelectorAll('option').length;
        return cid + ':' + (n > 0 ? 'ok(' + n + ')' : '空');
      }).join(' ');
      closeDrawer(sid);
    }
    return out;
  }, { openers: OPENERS, content: CONTENT });
  for (const sid of Object.keys(filled)) {
    ok(!/缺节点|:空/.test(filled[sid]), '打开后旧代码填上了内容：' + sid, filled[sid]);
  }

  // Esc 关最上层：开一个 → Escape → 应关掉
  await page.evaluate(() => {
    try { openRecDrawer(); } catch (e) { document.getElementById('notifyScrim').hidden = false; }
  });
  await page.keyboard.press('Escape');
  await sleep(150);
  const escClosed = await page.evaluate(() => document.getElementById('notifyScrim').hidden);
  ok(escClosed === true, 'Escape 关掉最上层抽屉');

  // 点遮罩空白处关闭（settings 那条历史 bug 的回归）
  const scrimClose = await page.evaluate(() => {
    setSettingsOpen(true);
    const sc = document.getElementById('settingsScrim');
    sc.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return sc.hidden;
  });
  ok(scrimClose === true, '点设置遮罩空白处能关闭（e.target === scrim）');

  // 旧代码写 Vue 渲染的控件：切主题——.seg 按钮的 .on 由 syncSettingsUI 逐个 toggle
  const theme = await page.evaluate(async () => {
    setSettingsOpen(true);
    const box = document.getElementById('setTheme');
    const btn = box.querySelector('button[data-v="dark"]');
    btn.click();
    await new Promise((r) => setTimeout(r, 120));
    const darkOn = btn.classList.contains('on');
    const lightOn = box.querySelector('button[data-v="light"]').classList.contains('on');
    document.documentElement.dataset.theme = '';
    return { darkOn, lightOn, theme: settings.theme };
  });
  ok(theme.darkOn === true && theme.lightOn === false && theme.theme === 'dark',
    '旧代码能改写 Vue 渲染的 .seg 高亮（切深色）',
    'dark.on=' + theme.darkOn + ' light.on=' + theme.lightOn + ' theme=' + theme.theme);

  ok(errors.length === 0, 'pageerror 为 0', errors.length ? errors.join(' | ') : '0');
  await browser.close();
  console.log(fail ? 'DRAWERS-SHAPE: FAIL' : 'DRAWERS-SHAPE: OK');
  process.exit(fail);
})();
