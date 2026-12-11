'use strict';
/* 分层契约测试（P2）
 *
 * 目的不是测某个函数算得对不对，而是锁住「层与层的方向」：
 *   - domain 层不许碰界面（不取 DOM、不调 render*、不弹 toast）
 *   - domain 层想让界面变化，只能 emit 事实事件
 *   - 界面层必须真的订阅了那些事件（否则 emit 出去没人听，界面静默不刷新）
 *
 * 这些是最容易被「顺手加一行 renderGroups()」破坏的约束，静态扫描比人工评审可靠。 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { load, JS_DIR } = require('./harness');

const read = (f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8');

/* 2026-12-08 起两层都拆成了多个文件，断言一律按「整组」扫，不盯单个文件。
   这样再加分片时不用改测试；反过来谁把 UI 函数塞进 domain 组，立刻会被抓到。 */
const DOMAIN_FILES = [
  '30-sources-domain.js',    // 源管理 / 更新 / 探活
  '32-prefs-domain.js',      // 收藏 / 历史 / 偏好
  '33-epg-domain.js',        // EPG 抓取与匹配
  '34-catchup-domain.js',    // 回看模板与探测
];
const UI_FILES = [
  '31-sources-ui.js',        // 分类栏 / 频道列表 + 订阅编排
  '35-source-panel-ui.js',   // 源管理界面
  '36-epg-ui.js',            // EPG 面板
  '55-epg-picker.js',        // 频道+节目选择器（录制与预约共用）
];
const DOMAIN = DOMAIN_FILES[0];
const UI = UI_FILES[0];
const readAll = (list) => list.map(read).join('\n');

/* ---------- 静态：层内成分 ---------- */

test('domain 层不含取元素助手 $()', () => {
  const src = readAll(DOMAIN_FILES);
  // $() 是 00-core.js 里的 getElementById 简写，出现在 domain 层意味着在操作界面
  const hits = src.match(/\$\(/g) || [];
  assert.deepStrictEqual(hits, [], 'domain 层出现了 $() 调用');
});

test('domain 层只有一处 document 用法，且是离屏 video 探活', () => {
  const src = readAll(DOMAIN_FILES);
  const hits = src.match(/document\.\w+/g) || [];
  // 唯一例外：probeOne() 用 document.createElement('video') 做流可用性探测，
  // 这个元素不进界面，属于「用 DOM API 的探测」而非 UI。改成 2 处就说明有人加了真界面代码。
  assert.deepStrictEqual(hits, ['document.createElement']);
  assert.match(src, /document\.createElement\('video'\)/);
});

test('domain 层不直接调 UI 层的函数', () => {
  const src = readAll(DOMAIN_FILES);
  const uiFuncs = [
    'renderSourceList', 'bindSourceManager', 'setupUpdateButton', 'setupExternalButton',
    'renderGroups', 'renderList', 'renderChannelList',
    'applyNowProgram', 'startProgTicker', 'toast',
    'epgTimelineHtml', 'epgTimelineBind', 'epgDayLabel', 'epgDayList', 'renderEpg', 'setupEpgPanel',
  ];
  // 定义处（function xxx）不算调用；只查 `xxx(` 形式
  const bad = uiFuncs.filter((n) => new RegExp('(?<!function )\\b' + n + '\\s*\\(').test(src));
  assert.deepStrictEqual(bad, [], 'domain 层直接调了 UI 函数：' + bad.join(','));
});

test('UI 层不定义 domain 层的函数（同一函数只能有一个家）', () => {
  const uiSrc = readAll(UI_FILES);
  const domSrc = readAll(DOMAIN_FILES);
  const names = (s) => (s.match(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm) || [])
    .map((l) => l.replace(/^async\s+/, '').replace(/^function\s+/, '').replace(/\s*\(.*$/, ''));
  const dup = names(uiSrc).filter((n) => names(domSrc).includes(n));
  assert.deepStrictEqual(dup, [], '两层的函数重名：' + dup.join(','));
});

test('epgListFor 只定义一次（曾因重复定义让新实现被旧版覆盖）', () => {
  const all = fs.readdirSync(JS_DIR).filter((f) => f.endsWith('.js'));
  const hits = [];
  for (const f of all) {
    const n = (read(f).match(/^function epgListFor\s*\(/gm) || []).length;
    if (n) hits.push(f + '×' + n);
  }
  // 不写死文件名（它在 33-epg-domain.js），只要求「全项目恰好一处、且只出现一次」
  assert.strictEqual(hits.length, 1, 'epgListFor 出现在多个文件：' + hits.join(', '));
  assert.ok(hits[0].endsWith('×1'), 'epgListFor 在同一文件里定义了多次：' + hits[0]);
});

test('index.html 按 30 → 31 顺序加载两层，且不再引用旧合并文件', () => {
  const html = fs.readFileSync(path.join(JS_DIR, '..', 'index.html'), 'utf8');
  const a = html.indexOf('js/30-sources-domain.js');
  const b = html.indexOf('js/31-sources-ui.js');
  assert.ok(a > 0 && b > 0, 'index.html 缺分层后的脚本标签');
  assert.ok(a < b, 'domain 层必须先于 UI 层加载');
  assert.ok(!/js\/30-sources\.js/.test(html), 'index.html 仍引用已删除的 30-sources.js');
});

test('index.html 引用的每个脚本在磁盘上都存在', () => {
  const html = fs.readFileSync(path.join(JS_DIR, '..', 'index.html'), 'utf8');
  const refs = [...html.matchAll(/<script src="\.\/js\/([\w.-]+\.js)"/g)].map((m) => m[1]);
  assert.ok(refs.length >= 10, '脚本标签数量异常：' + refs.length);
  const missing = refs.filter((f) => !fs.existsSync(path.join(JS_DIR, f)));
  assert.deepStrictEqual(missing, [], '引用了不存在的脚本：' + missing.join(','));
});

/* ---------- B 版迁移的产物接线（P1，2026-12-09） ----------
   顶栏标记已经搬进 web-next/src/components/TopBar.vue，线上页面留空 header。
   这两条守的是「产物在不在」和「有没有人又把静态标记贴回去」。 */

test('index.html 引用的 vendor 产物都在仓库里（构建物必须提交，不能靠现场 npm run）', () => {
  const html = fs.readFileSync(path.join(JS_DIR, '..', 'index.html'), 'utf8');
  const refs = [...html.matchAll(/<script src="\.\/vendor\/([\w.-]+\.js)"/g)].map((m) => m[1]);
  assert.ok(refs.includes('b-topbar.js'), 'index.html 没引入顶栏产物 b-topbar.js');
  assert.ok(refs.includes('b-sidebar.js'), 'index.html 没引入侧栏产物 b-sidebar.js');
  assert.ok(refs.includes('b-stage.js'), 'index.html 没引入画面区产物 b-stage.js');
  assert.ok(refs.includes('b-drawers.js'), 'index.html 没引入抽屉产物 b-drawers.js');
  const vendorDir = path.join(JS_DIR, '..', 'vendor');
  const missing = refs.filter((f) => !fs.existsSync(path.join(vendorDir, f)));
  assert.deepStrictEqual(missing, [], '引用了不存在的 vendor 产物：' + missing.join(','));
  // 顺序是硬约束，而且比"排在 99-boot 之前"更严：必须排在**所有 js/ 之前**。
  // 2026-12-09 踩到过：85-epggrid.js 在文件顶层就 $('gridBtn').addEventListener，
  // 那时顶栏还没渲染 → 抛错被它自己的 try/catch 吞掉 → 按钮安静变死键。
  const at = (p) => html.indexOf('<script src="./' + p + '"></script>');
  const atVue = at('vendor/vue.runtime.global.prod.js');
  const atBar = at('vendor/b-topbar.js');
  const atSide = at('vendor/b-sidebar.js');
  const atStage = at('vendor/b-stage.js');
  const atDrawers = at('vendor/b-drawers.js');
  const atBoot = at('js/99-boot.js');
  const firstJs = Math.min(...[...html.matchAll(/<script src="\.\/js\/[\w.-]+\.js"><\/script>/g)].map((m) => m.index));
  assert.ok(atVue > 0 && atBar > 0 && atSide > 0 && atStage > 0 && atDrawers > 0 && atBoot > 0, '关键脚本标签没找全');
  assert.ok(atVue < atBar, 'Vue 运行时必须排在 b-topbar.js 之前');
  assert.ok(atBar < atSide, '顶栏产物排在侧栏产物之前（先出顶栏，搜索框才先就位）');
  assert.ok(atBar < atStage, '画面区产物排在顶栏产物之后（顶栏先就位，搜索框不该等 5KB）');
  assert.ok(atSide < atStage, '画面区产物排在侧栏产物之后');
  assert.ok(atStage < atDrawers, '抽屉产物排在画面区产物之后（抽屉最大，别挤在前面挡首屏）');
  assert.ok(atDrawers < firstJs, '迁移产物必须排在所有 js/ 之前（顶层绑定的文件等不了 bindAll）');
  assert.ok(atDrawers < atBoot, '产物必须排在 99-boot.js 之前');
});

test('侧栏只有一处标记源：aside#rail 为空，旧容器 id 不许再出现', () => {
  const html = fs.readFileSync(path.join(JS_DIR, '..', 'index.html'), 'utf8');
  assert.ok(/<aside class="rail" id="rail">\s*<\/aside>/.test(html),
    'aside#rail 不是空的——侧栏标记应当只存在于 Sidebar.vue，留影子标记＝两套 DOM');
  const leaked = ['groups', 'list', 'count', 'updStatus', 'updSourcesBtn', 'settingsBtn', 'catTitle']
    .filter((id) => html.includes('id="' + id + '"'));
  assert.deepStrictEqual(leaked, [], 'index.html 里又出现了侧栏容器的静态标记：' + leaked.join(','));
});

test('顶栏只有一处标记源：index.html 里不许再出现顶栏控件的静态标记', () => {
  const html = fs.readFileSync(path.join(JS_DIR, '..', 'index.html'), 'utf8');
  assert.ok(/<header class="topbar" id="topbar">\s*<\/header>/.test(html),
    'header#topbar 不是空的——顶栏标记应当只存在于 TopBar.vue，留影子标记＝两套 DOM');
  const leaked = ['q', 'railToggle', 'stageTop', 'bookBtn', 'recBtn', 'recBadge', 'gridBtn']
    .filter((id) => html.includes('id="' + id + '"'));
  assert.deepStrictEqual(leaked, [], 'index.html 里又出现了顶栏控件的静态标记：' + leaked.join(','));
});

test('画面区只有一处标记源：screen / nowbar 为空挂载点，播放区 id 不许再出现', () => {
  const html = fs.readFileSync(path.join(JS_DIR, '..', 'index.html'), 'utf8');
  // #screen 尤其不能留影子标记：它是 mpv 层位置的来源（10-mpv-pip 的 ResizeObserver 绑在它上面），
  // 留一份静态标记 + Vue 再挂一次 = 两套 DOM，量到的 rect 不一定是谁的。
  assert.ok(/<div class="screen" id="screen">\s*<\/div>/.test(html),
    'div#screen 不是空的——画面标记应当只存在于 Screen.vue');
  assert.ok(/<div class="nowbar" id="nowbar">\s*<\/div>/.test(html),
    'div.nowbar 不是空的——信息条标记应当只存在于 NowBar.vue');
  // 挂载点本身各只能有一个，否则 entry 里的 getElementById 只能拿到第一个，另一份是死 DOM
  // 只数元素标签，不数裸文本：注释里也会写 id="nowbar"（P1 踩过同样的坑，
  // 当时 indexOf 命中了说明文字，报了个纯假红）
  for (const id of ['screen', 'nowbar']) {
    const n = (html.match(new RegExp('<div[^>]*\\bid="' + id + '"', 'g')) || []).length;
    assert.strictEqual(n, 1, '<div id="' + id + '"> 在 index.html 里出现了 ' + n + ' 次');
  }
  // 播放区控件与容器：这些 id 现在只该由 Vue 渲染出来
  // ⚠️ 2026-12-12 五改：`hqLabel` 已不存在（控制条去掉文案），从名单里摘掉 ——
  // 留着它不会红（index.html 里本来就没有），但会让人以为那个节点还在。
  const leaked = ['video', 'watchFloat', 'watchShareVideo', 'watchShareTag', 'playState',
    'playStateBadge', 'overlay', 'screenChip', 'playbar', 'pause', 'volwrap', 'vol', 'volico',
    'retry', 'hqBtn', 'pipBtn', 'fullscreen', 'now', 'srcSwitch',
    'aiBtn', 'watchBtn', 'epgBtn', 'openVlc', 'openInfuse', 'player']
    .filter((id) => html.includes('id="' + id + '"'));
  assert.deepStrictEqual(leaked, [], 'index.html 里又出现了播放区的静态标记：' + leaked.join(','));
});

/* 抽屉（P4）：五个 scrim 只留空壳，标记全在 Vue。
 * 2026-12-12 十改：recScrim + bookScrim 合成 notifyScrim（六个变五个）。
 * 这条闸门刻意**从组件源码反向扫 id**，不硬编码那 115 个——组件里加了新 id，
 * 闸门自动覆盖它，不会因为「忘了同步常量」而漏。 */
test('抽屉只有一处标记源：五个 scrim 为空挂载点，抽屉内 id 不许再出现在 index.html', () => {
  const html = fs.readFileSync(path.join(JS_DIR, '..', 'index.html'), 'utf8');
  const DRAWERS = ['settingsScrim', 'notifyScrim', 'aiScrim', 'epgGridScrim', 'watchScrim'];
  for (const id of DRAWERS) {
    // 外壳（class + hidden）刻意留给 HTML：openDrawer 那句 el.hidden=false 作用的就是它
    assert.ok(new RegExp('<div class="settings-scrim" id="' + id + '" hidden></div>').test(html),
      'div#' + id + ' 不是「空的 settings-scrim」——' + id + ' 的标记应当只存在于 components/drawers/*.vue');
    const n = (html.match(new RegExp('<div[^>]*\\bid="' + id + '"', 'g')) || []).length;
    assert.strictEqual(n, 1, '<div id="' + id + '"> 在 index.html 里出现了 ' + n + ' 次（entry 只挂第一个，多余的是死 DOM）');
  }
  const dir = path.join(JS_DIR, '..', '..', 'web-next', 'src', 'components', 'drawers');
  const ids = [];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.vue'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/\bid="([^"]+)"/g)) ids.push(m[1]);
  }
  // 五个 scrim 的 id 本来就在 index.html 里（那是挂载点本身），不算泄漏
  const inner = ids.filter((id) => !DRAWERS.includes(id));
  assert.ok(inner.length > 100, '抽屉组件里只扫到 ' + inner.length + ' 个 id，看起来模板没读对');
  const leaked = inner.filter((id) => html.includes('id="' + id + '"'));
  assert.deepStrictEqual(leaked, [], 'index.html 里又出现了抽屉内部的静态标记：' + leaked.join(','));
});

/* ---------- 运行期：事件真的接上了 ---------- */

const ctx = load();
const g = (name) => ctx.get(name);

test('UI 层加载后订阅了 domain 层的全部事实事件', () => {
  const bus = g('bus'), EV = g('EV');
  assert.strictEqual(bus.listeners(EV.sourcesReloaded), 1, 'sources:reloaded 没人听');
  assert.strictEqual(bus.listeners(EV.prefsChanged), 1, 'prefs:changed 没人听');
  assert.strictEqual(bus.listeners(EV.uiToast), 1, 'ui:toast 没人听');
});

test('toggleFav 只 emit prefsChanged，不再自己重画', () => {
  const bus = g('bus'), EV = g('EV'), state = g('state'), fn = g('toggleFav');
  const seen = [];
  const un = bus.on(EV.prefsChanged, (p) => seen.push(p));
  state.favs.length = 0;
  fn('卫视', '湖南卫视');
  un();
  assert.strictEqual(seen.length, 1, '收藏切换没有广播 prefs:changed');
  assert.strictEqual(seen[0].from, 'toggle-fav');
  // state.favs 是 vm 里的 Array，跨 realm 原型不同，先摊平到本 realm 再比
  assert.deepStrictEqual([...state.favs], ['卫视::湖南卫视']);
});

test('EV 里 prefsChanged / uiToast 是新增且取值不与旧事件冲突', () => {
  const EV = g('EV');
  assert.strictEqual(EV.prefsChanged, 'prefs:changed');
  assert.strictEqual(EV.uiToast, 'ui:toast');
});

/* ---------- 文件级耦合：不许新增双向依赖 ---------- */

test('文件级没有双向依赖（白名单已清空）', () => {
  const { analyze } = require('./coupling');
  const r = analyze();
  // 2026-12-07 清零：最后一对 60-rec-book ↔ 70-epg-ai 已按职责拆开——
  // EPG 定时规则引擎（依赖 recCreate/recRules）归 60，AI 抽屉+会话（依赖 aiMsgs/loadAiModels）归 70，
  // 剩下的 70 → 60 是单向的（AI 要建录制任务/预约），录制不再反向认识 AI。
  // 以后任何新增的环都应该当场修掉，不要把名字加进白名单——加了就等于默认它可以继续烂。
  const ALLOW = [];
  const unexpected = r.bidir.map((x) => x.key).filter((k) => !ALLOW.includes(k));
  assert.deepStrictEqual(unexpected, [], '新增了双向依赖：' + unexpected.join(' | '));
  assert.strictEqual(r.bidir.length, 0, '双向依赖对应当为 0，实际：' + r.bidir.length);
  // 单向边数只做观测，不设硬闸：重构本身会让边数上下浮动，
  // 卡死一个数字只会逼人在下次重构时顺手改断言，闸就废了。
});

test('文件级没有任意长环（SCC + 2~6 节点简单环）', () => {
  const { analyze } = require('./coupling');
  const r = analyze();
  // ⚠️ 2026-12-08 补：上面那条只测「A→B 且 B→A」，**2 节点环以外全都漏**。
  // A→B→C→A 照样让「双向依赖 0 对」这个结论听起来很干净，实际是有环的。
  // 现在按强连通分量兜底：分量里只要有 2 个以上文件，就是真环，不看长度。
  assert.deepStrictEqual(
    r.sccs.map((c) => c.join(' ↔ ')),
    [],
    '存在强连通分量（文件级真环）：' + r.sccs.map((c) => c.join(' ↔ ')).join(' | ')
  );
  // 简单环枚举是冗余的一道：SCC 说「有环」但给不出路径，这边给路径方便定位。
  assert.deepStrictEqual(r.cycles.map((c) => c.join(' → ')), [], '存在简单环');
});

test('底层组不引用任何上层文件（拆完 00-core 后的封口）', () => {
  const { analyze } = require('./coupling');
  const r = analyze();
  // 2026-12-08：00-core 拆成 6 个（+ store/bus 共 8 个底层文件），互相之间有单向依赖，
  // 但**一条指向上层的边都不能有**。这条守住了，“底层”才是真的底层——
  // 而不是“目前恰好没人反过来引用它”。
  const BASE = ['00-config.js', '00-store.js', '05-bus.js', '00-core.js', '01-settings.js',
    '02-channels.js', '03-bridge.js', '04-playurl.js', '06-sources.js'];
  const leaks = [];
  for (const [k, names] of Object.entries(r.edges)) {
    const [a, b] = k.split('|');
    if (BASE.includes(a) && !BASE.includes(b)) leaks.push(a + ' → ' + b + ' (' + names.join(', ') + ')');
  }
  assert.deepStrictEqual(leaks, [], '底层文件引用了上层：\n  ' + leaks.join('\n  '));
});

test('settings 写入口广播 settingsChanged（界面副作用交给订阅方）', () => {
  const bus = g('bus'), EV = g('EV'), settings = g('settings'), saveSettings = g('saveSettings');
  const seen = [];
  const un = bus.on(EV.settingsChanged, (p) => seen.push(p));
  saveSettings({ density: 'compact' });
  un();
  assert.strictEqual(settings.density, 'compact', '设置没写进内存');
  assert.strictEqual(seen.length, 1, '没有广播 settings:changed');
  assert.strictEqual(seen[0].density, 'compact', '广播里没带 patch');
  saveSettings({ density: 'normal' });   // 还原，避免影响后续用例
});

test('hq 历史布尔值被归一成三档字符串', () => {
  const hqLevel = g('hqLevel'), settings = g('settings');
  const keep = settings.hq;
  settings.hq = true;  assert.strictEqual(hqLevel(), 'std');
  settings.hq = false; assert.strictEqual(hqLevel(), 'off');
  settings.hq = '乱写'; assert.strictEqual(hqLevel(), 'off');
  settings.hq = 'sharp'; assert.strictEqual(hqLevel(), 'sharp');
  settings.hq = keep;
});

/* ---------- 加载顺序：index.html 是唯一真相来源 ---------- */

test('index.html 恰好引入 web/js 下的全部脚本，不多不少', () => {
  const { INDEX_FILES, onDiskFiles } = require('./harness');
  const disk = onDiskFiles();
  const missing = disk.filter((f) => !INDEX_FILES.includes(f));
  const extra = INDEX_FILES.filter((f) => !disk.includes(f));
  assert.deepStrictEqual(missing, [], '这些脚本没被 index.html 引入（写了但不会加载）：' + missing.join(', '));
  assert.deepStrictEqual(extra, [], 'index.html 引入了不存在的脚本：' + extra.join(', '));
  assert.strictEqual(new Set(INDEX_FILES).size, INDEX_FILES.length, 'index.html 有重复引入的脚本');
});

test('加载顺序满足硬约束：谁在顶层用了总线，就必须排在总线之后', () => {
  const { INDEX_FILES } = require('./harness');
  const at = (f) => {
    const i = INDEX_FILES.indexOf(f);
    assert.ok(i >= 0, f + ' 不在 index.html 里');
    return i;
  };
  // 00-core 顶层就调 store.json(...) 和 bus.setLogger(...)，必须等它们先定义
  assert.ok(at('00-store.js') < at('00-core.js'), '00-store 必须排在 00-core 之前（core 顶层读设置）');
  assert.ok(at('05-bus.js') < at('00-core.js'), '05-bus 必须排在 00-core 之前（core 顶层注入 logger）');

  // 不拍脑袋列举，按源码判断：文件里出现顶层 cmds.on / bus.on / bus.setLogger 的，
  // 就一定要求 05-bus 在它前面。新增文件若这么写，这条会自动为它生效。
  const busIdx = at('05-bus.js');
  const offenders = [];
  for (const f of INDEX_FILES) {
    if (f === '05-bus.js') continue;
    const src = read(f);
    const usesAtTop = /^(?:cmds\.on|bus\.(?:on|once|setLogger))\(/m.test(src);
    if (usesAtTop && at(f) < busIdx) offenders.push(f);
  }
  assert.deepStrictEqual(offenders, [], '这些文件在顶层用了总线却排在 05-bus 之前：' + offenders.join(', '));

  // 99-boot 是启动器，永远最后
  assert.strictEqual(at('99-boot.js'), INDEX_FILES.length - 1, '99-boot 必须是最后一个脚本');
});

test('全量加载后命令登记数与 main.swift 菜单动作一致（运行期口径）', () => {
  // 这条与 menu-wiring.js 的静态比对互补：静态比的是源码文本，
  // 这里比的是「真的都执行到了」——某文件加载失败会让它的命令整体缺失。
  const cmdNames = g('cmds').names();
  assert.ok(cmdNames.length >= 30, '命令登记过少（' + cmdNames.length + '），疑似某个文件没加载成功');
  assert.ok(cmdNames.includes('rec') && cmdNames.includes('ai') && cmdNames.includes('book'),
    '录制 / AI / 预约三个命令缺失：' + cmdNames.join(','));
});

/* ---------- 函数级调用环：只允许白名单 ---------- */

test('函数级调用环只在白名单里（文件级看不见的那一类）', () => {
  const { analyzeFn } = require('./fn-coupling');
  const r = analyzeFn();
  /* 白名单（2026-12-08）：这些都是**业务上真实的回流**，不是文件边界画错。
     40-playback 的播放失败重试链：
        playChannel → startBrowserPlay → nativeFallback → failPlayback
        → tryNextItemOnFail → playChannel
        重试需要返回值决定「还有没有下一条线路」，包成事件就把同步变隐式、
        还丢掉返回值；而这是播放核心路径，改动风险远大于收益。留。
     62-book 那条（openBookPop → renderBookList → renderBookGantt）已解掉：
        弹层里删掉一条预约后改 emit book:changed，由本文件末尾订阅重画，
        与录制模块的 rec:tasksChanged 同一套做法。
     新增任何一条都必须在这里写明原因，写不出原因就说明是设计错了。 */
  const ALLOW = [
    ['40-playback.js', 'armTimeout → failPlayback → tryNextItemOnFail → playChannel → startBrowserPlay → nativeFallback'],
    ['40-playback.js', 'armTimeout → failPlayback → tryNextItemOnFail → playChannel → startBrowserPlay'],
    ['40-playback.js', 'failPlayback → tryNextItemOnFail → playChannel → startBrowserPlay → nativeFallback'],
  ];
  const allowed = new Set(ALLOW.map(([f, c]) => f + '||' + c));
  const unexpected = [];
  for (const { file, cycles } of r.result) {
    for (const c of cycles) {
      const key = file + '||' + c.join(' → ');
      if (!allowed.has(key)) unexpected.push(key.replace('||', ' :: '));
    }
  }
  assert.deepStrictEqual(unexpected, [], '新增了函数级调用环：\n  ' + unexpected.join('\n  '));
  assert.ok(r.total <= ALLOW.length, '环数超出白名单（' + r.total + ' > ' + ALLOW.length + '）');
});
