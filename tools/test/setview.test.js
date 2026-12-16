'use strict';
/* SET-VIEW 纯逻辑单测（2026-12-16，对应 06-测试计划 L1 / 07-测试用例 C06 C07 C10）
 *
 * 只测能脱离真 DOM 的部分：新设置键默认值与归一落点、recDurDefault、bookQuick 布尔返回值、
 * bookTick 的提前提醒分钟数（settings.bookRemind）。视图态几何与归位交互由
 * proto/verify-setview.js（L5）覆盖。 */
const { test } = require('node:test');
const assert = require('node:assert');
const { load } = require('./harness');

test('C06 默认设置：recDur=0(number)、bookRemind=3(number)', () => {
  const { evalIn } = load();
  const s = JSON.parse(evalIn('JSON.stringify({ recDur: settings.recDur, bookRemind: settings.bookRemind })'));
  assert.strictEqual(s.recDur, 0);
  assert.strictEqual(typeof s.recDur, 'number');
  assert.strictEqual(s.bookRemind, 3);
  assert.strictEqual(typeof s.bookRemind, 'number');
});

test('C06 recDurDefault：合法档位原样返回，非法值落回 0（不限）', () => {
  const { evalIn } = load();
  const out = evalIn(`(() => {
    const r = {};
    for (const [k, v] of [['0', 0], ['30', 30], ['60', 60], ['120', 120], ['999', 999], ['45', 45], ['str60', '60'], ['null', null], ['undefined', undefined]]) {
      settings.recDur = v;
      r[k] = recDurDefault();
    }
    return JSON.stringify(r);
  })()`);
  const got = JSON.parse(out);
  assert.strictEqual(got['0'], 0);
  assert.strictEqual(got['30'], 30);
  assert.strictEqual(got['60'], 60);
  assert.strictEqual(got['120'], 120);
  assert.strictEqual(got['999'], 0);
  assert.strictEqual(got['45'], 0);
  assert.strictEqual(got['str60'], 60, "字符串 '60' 经 Number() 后按 60 处理");
  assert.strictEqual(got['null'], 0);
  assert.strictEqual(got['undefined'], 0);
});

test('C07 bookQuick 首次返回 true 并落库，重复返回 false 且不新增', () => {
  const { evalIn } = load();
  const out = JSON.parse(evalIn(`(() => {
    const now = Date.now();
    const ch = { name: '测试台', tvgId: 't1' };
    const prog = { start: now + 3600e3, stop: now + 7200e3, title: '测试节目' };
    const a = bookQuick(ch, prog);
    const n1 = loadBook().length;
    const b = bookQuick(ch, prog);
    const n2 = loadBook().length;
    return JSON.stringify({ a, b, n1, n2, types: [typeof a, typeof b] });
  })()`));
  assert.strictEqual(out.a, true);
  assert.strictEqual(out.n1, 1);
  assert.strictEqual(out.b, false);
  assert.strictEqual(out.n2, 1);
  assert.deepStrictEqual(out.types, ['boolean', 'boolean']);
});

test('C10 bookTick 提前量由 settings.bookRemind 决定：0 不提醒不置 reminded，3 在 2 分钟内开播时提醒一次', () => {
  const { evalIn } = load();
  const out = JSON.parse(evalIn(`(() => {
    const now = Date.now();
    const mk = () => ({ id: 'b1', channel: '测试台', tvgId: 't1', title: '测试节目',
      startTs: now + 60e3, stopTs: now + 3600e3, created: now, days: 'once', timeHM: '00:00' });
    store.setJson(BOOK_KEY, [mk()]);
    settings.bookRemind = 0;
    bookTick();
    const off = loadBook()[0].reminded === true;
    store.setJson(BOOK_KEY, [mk()]);
    settings.bookRemind = 3;
    bookTick();
    const on1 = loadBook()[0].reminded === true;
    bookTick();
    const still = loadBook().filter((b) => b.reminded === true).length;
    return JSON.stringify({ off, on1, still });
  })()`));
  assert.strictEqual(out.off, false, 'bookRemind=0 时不应置 reminded');
  assert.strictEqual(out.on1, true, 'bookRemind=3 时开播前 1 分钟应置 reminded');
  assert.strictEqual(out.still, 1);
});
