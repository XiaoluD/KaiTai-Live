'use strict';
/* 状态写入口契约（P1 解耦收尾，2026-12-16）
 *
 * 背景：stateW 设计成「每个 state 字段一个 setter」，但它由 Object.keys(state)
 * 生成；tlsDowngrade / yspRetried 当时并不在 state 字面量里，stateW 自然也没有
 * 这两个 setter，于是 3 个文件 4 处仍直接 `state.xxx = ...` 绕过写入口。
 * 现在补齐声明并迁移，锁死两条：
 *   1) 除 00-core.js（state 声明 + stateW 实现）外，web/js 下不得出现
 *      `state.x =` / `state['x'] =` 之类的直接赋值；
 *   2) stateW 为 state 的每个字段都生成了 setter（含 tlsDowngrade / yspRetried）。
 * 读取仍可直接 state.xxx（读点多且无收益，见 00-core.js 的状态写入口注释）。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { load } = require('./harness');

const ROOT = path.join(__dirname, '..', '..');
const JS_DIR = path.join(ROOT, 'web', 'js');

/* 与 icons.lint.js 同一套剥注释口径：块注释 + 行注释都替换为空格并保留行号。 */
const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:'"\\])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));

const OTHER_FILES = fs.readdirSync(JS_DIR).filter((f) => f.endsWith('.js') && f !== '00-core.js');

/* 匹配 state.<field> = / += / ++ 以及 state['<field>'] =；
   排除 === / == / != / <= 等比较，也排除 obj.state.x（前面是 .）与 myState.x（前面是单词字符）。 */
const WRITE_RE = /(^|[^A-Za-z0-9_$.])state\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*([^\]\n]+?)\s*\])\s*(?:\+\+|--|(?:\*\*|<<|>>|>>>|\?\?|&&|\|\||[+\-*/%&|^])?=(?!=))/g;

test('除 00-core.js 外，web/js 不得直接写 state 字段（统一走 stateW.<字段>()）', () => {
  const hits = [];
  for (const f of OTHER_FILES) {
    const src = stripComments(fs.readFileSync(path.join(JS_DIR, f), 'utf8'));
    WRITE_RE.lastIndex = 0;
    let m;
    while ((m = WRITE_RE.exec(src))) {
      const line = src.slice(0, m.index + (m[1] ? m[1].length : 0)).split('\n').length;
      const field = m[2] ? '.' + m[2] : '[' + m[3] + ']';
      hits.push(f + ':' + line + '  state' + field + ' = …');
    }
  }
  assert.deepStrictEqual(hits, [], '这些位置绕过了状态写入口 stateW：\n' + hits.join('\n'));
});

test('stateW 覆盖 state 全部字段（含 tlsDowngrade / yspRetried），且 setter 真实写回 state', () => {
  const { evalIn } = load();
  const info = JSON.parse(evalIn(`JSON.stringify((() => {
    const keys = Object.keys(state);
    return {
      keys,
      noSetter: keys.filter((k) => typeof stateW[k] !== 'function'),
      hasTls: Object.prototype.hasOwnProperty.call(state, 'tlsDowngrade'),
      hasYsp: Object.prototype.hasOwnProperty.call(state, 'yspRetried'),
    };
  })())`));
  assert.strictEqual(info.noSetter.length, 0, '这些字段没有 stateW setter：' + info.noSetter.join(', '));
  assert.ok(info.hasTls, 'state 字面量缺少 tlsDowngrade 声明');
  assert.ok(info.hasYsp, 'state 字面量缺少 yspRetried 声明');

  evalIn(`stateW.tlsDowngrade('https://relay.example:10010'); stateW.yspRetried('https://relay.example:10010');`);
  assert.strictEqual(evalIn('state.tlsDowngrade'), 'https://relay.example:10010');
  assert.strictEqual(evalIn('state.yspRetried'), 'https://relay.example:10010');
  evalIn(`stateW.yspRetried(null);`);
  assert.strictEqual(evalIn('state.yspRetried'), null);
});

/* ---------- 读侧：不许读 state 上根本没声明的字段（2026-12-16） ----------
 * 起因：80-watch 的 watchPickRoute 读 `state.failedUrls`，而集合早在 12-08 就归位成
 * 40-playback 的模块局部 playerFailedUrls，state 字面量里从没有这个键 —— 读侧永远拿到
 * undefined，`|| new Set()` 把「跳过已失败线路」悄悄架空成空集合。写侧有 stateW 闸门，
 * 读侧一直没有闸门，这类「幽灵字段」因此能长期躺过 CI。 */

test('web/js 只读 state 上声明过的字段（幽灵字段会静默退化成 undefined）', () => {
  const { evalIn } = load();
  const declared = new Set(JSON.parse(evalIn('JSON.stringify(Object.keys(state))')));
  const hits = [];
  for (const f of fs.readdirSync(JS_DIR).filter((x) => x.endsWith('.js'))) {
    const src = stripComments(fs.readFileSync(path.join(JS_DIR, f), 'utf8'));
    const READ_RE = /(^|[^A-Za-z0-9_$.])state\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*['"]([A-Za-z_$][\w$]*)['"]\s*\])/g;
    let m;
    while ((m = READ_RE.exec(src))) {
      const field = m[2] || m[3];
      if (field === 'xxx') continue; // 注释示例已被剥掉，保留防御
      if (!declared.has(field)) {
        const line = src.slice(0, m.index).split('\n').length;
        hits.push(f + ':' + line + '  state.' + field);
      }
    }
  }
  assert.deepStrictEqual(hits, [], '读了 state 上未声明的字段：\n  ' + hits.join('\n  '));
});

test('watchPickRoute 真的跳过已失败的线路（曾因 state.failedUrls 幽灵字段失效）', () => {
  const { evalIn } = load();
  const it = (u) => `({ ch: { name: 'CCTV1', url: '${u}' }, src: { name: 'S' } })`;
  const picked = JSON.parse(evalIn(`(() => {
    stateW.current({ name: 'CCTV1', url: 'http://x.test/1.m3u8' });
    stateW.aggregated([{ name: 'CCTV1', items: [${it('http://x.test/1.m3u8')}, ${it('http://x.test/2.m3u8')}] }]);
    tryNextItemOnFail();                      // 记下 1.m3u8 失败
    const r = watchPickRoute([${it('http://x.test/1.m3u8')}, ${it('http://x.test/2.m3u8')}], '');
    const out = { url: r.ch.url, failed: [...failedPlayUrls()] };
    // 还原，避免影响后续用例（fake timer 里待触发的那次换线不会执行）
    playerFailedUrls = null; stateW.current(null); stateW.aggregated([]);
    return JSON.stringify(out);
  })()`));
  assert.deepStrictEqual(picked.failed, ['http://x.test/1.m3u8'], 'tryNextItemOnFail 没把失败线路记进集合');
  assert.strictEqual(picked.url, 'http://x.test/2.m3u8', 'watchPickRoute 没有跳过已失败的线路');
});
