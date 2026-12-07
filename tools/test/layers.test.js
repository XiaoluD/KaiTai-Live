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

const DOMAIN = '30-sources-domain.js';
const UI = '31-sources-ui.js';

/* ---------- 静态：层内成分 ---------- */

test('domain 层不含取元素助手 $()', () => {
  const src = read(DOMAIN);
  // $() 是 00-core.js 里的 getElementById 简写，出现在 domain 层意味着在操作界面
  const hits = src.match(/\$\(/g) || [];
  assert.deepStrictEqual(hits, [], 'domain 层出现了 $() 调用');
});

test('domain 层只有一处 document 用法，且是离屏 video 探活', () => {
  const src = read(DOMAIN);
  const hits = src.match(/document\.\w+/g) || [];
  // 唯一例外：probeOne() 用 document.createElement('video') 做流可用性探测，
  // 这个元素不进界面，属于「用 DOM API 的探测」而非 UI。改成 2 处就说明有人加了真界面代码。
  assert.deepStrictEqual(hits, ['document.createElement']);
  assert.match(src, /document\.createElement\('video'\)/);
});

test('domain 层不直接调 UI 层的函数', () => {
  const src = read(DOMAIN);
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
  const uiSrc = read(UI);
  const domSrc = read(DOMAIN);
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
  assert.deepStrictEqual(hits, [DOMAIN + '×1']);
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
