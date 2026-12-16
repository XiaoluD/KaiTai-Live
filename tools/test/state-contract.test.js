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
