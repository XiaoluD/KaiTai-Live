'use strict';
/* 存储键单一来源契约（P1 解耦收尾，2026-12-16）
 *
 * 背景：STORE_KEYS + store.* 建立后，仍有 4 个键在 00-store.js 之外裸读写：
 *   nemo-endpoints（00-config）、kt.cinema.helpSeen（19z-cinema-help）、
 *   __nemo_current（40-playback）、watch_duck_pct（81-watch-media）。
 * 裸调用绕过了统一封装：改键名要全仓搜、拒写降级每处重写 try/catch，
 * 「除 00-store.js 外 0 处裸 localStorage」的验收判据不成立。现在全部归位并锁死：
 *   1) 除 00-store.js 外，web/js 下任何脚本（注释剥掉后）不得出现 localStorage；
 *   2) STORE_KEYS 的键值字面量只许出现在 00-store.js（不许另写一份绕过常量表）。
 * 扫描范围只含产品脚本 web/js/*.js；tools/smoke 与 tools/audit 直接写 localStorage
 * 是夹具造数据，不是产品代码。
 * 改前改动记录 / 验收口径见 01-解耦五问.html「下一刀」第 1 项。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const JS_DIR = path.join(ROOT, 'web', 'js');

/* 与 icons.lint.js 同一套剥注释口径：块注释 + 行注释都替换为空格并保留行号；
   引号/URL 里的 // 不算注释（'http://' 前是 ':'，不匹配）。 */
const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:'"\\])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));

const FILES = fs.readdirSync(JS_DIR).filter((f) => f.endsWith('.js'));
const OTHER_FILES = FILES.filter((f) => f !== '00-store.js');
const cleaned = new Map(FILES.map((f) => [f, stripComments(fs.readFileSync(path.join(JS_DIR, f), 'utf8'))]));

test('除 00-store.js 外，web/js 不得直接访问 localStorage', () => {
  const hits = [];
  for (const f of OTHER_FILES) {
    cleaned.get(f).split('\n').forEach((line, i) => {
      if (/\blocalStorage\b/.test(line)) hits.push(f + ':' + (i + 1) + '  ' + line.trim());
    });
  }
  assert.deepStrictEqual(hits, [],
    '这些位置绕过了 00-store 的封装，应改用 STORE_KEYS.xxx + store.*：\n' + hits.join('\n'));
});

const storeSrc = fs.readFileSync(path.join(JS_DIR, '00-store.js'), 'utf8');
const readKeys = () => {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(storeSrc, ctx, { filename: '00-store.js' });
  return vm.runInContext('STORE_KEYS', ctx);
};

test('四个历史裸键已并入 STORE_KEYS；改名后新键前缀为 nemo-（__nemo_current 同）', () => {
  const K = readKeys();
  assert.strictEqual(K.endpointStore, 'nemo-endpoints');
  assert.strictEqual(K.cinemaHelpSeen, 'kt.cinema.helpSeen');
  assert.strictEqual(K.meetingCurrent, '__nemo_current');
  assert.strictEqual(K.watchDuckPct, 'watch_duck_pct');
});

test('改名迁移：LEGACY_STORE_KEYS 覆盖全部带品牌的键，旧键值会复制到新键（不覆盖新值、旧键保留）', () => {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(storeSrc, ctx, { filename: '00-store.js' });
  const K = vm.runInContext('STORE_KEYS', ctx);
  const L = vm.runInContext('LEGACY_STORE_KEYS', ctx);
  // 每个 nemo- 前缀的键都必须有对应的旧键（kaitai-*），否则老用户数据迁不过来
  for (const [name, val] of Object.entries(K)) {
    if (val.startsWith('nemo-')) {
      assert.ok(L[name], '缺 LEGACY_STORE_KEYS.' + name);
      assert.strictEqual(L[name], val.replace(/^nemo-/, 'kaitai-'));
    }
  }
  assert.strictEqual(L.meetingCurrent, '__kaitai_current');

  // 在带 localStorage 的沙箱里重跑：旧键 → 新键；已有新值时不覆盖；旧键不删
  const bag = new Map([
    ['kaitai-book-list', '[{"id":1}]'],
    ['__kaitai_current', '{"url":"x"}'],
    ['kaitai-settings', '{"old":1}'],
    ['nemo-vol', 'new'],
    ['kaitai-vol', 'old'],
  ]);
  const ls = {
    getItem: (k) => (bag.has(k) ? bag.get(k) : null),
    setItem: (k, v) => { bag.set(k, String(v)); },
    removeItem: (k) => { bag.delete(k); },
  };
  const ctx2 = { localStorage: ls };
  vm.createContext(ctx2);
  vm.runInContext(storeSrc, ctx2, { filename: '00-store.js' });
  assert.strictEqual(bag.get('nemo-book-list'), '[{"id":1}]');
  assert.strictEqual(bag.get('__nemo_current'), '{"url":"x"}');
  assert.strictEqual(bag.get('nemo-settings'), '{"old":1}');
  assert.strictEqual(bag.get('nemo-vol'), 'new', '新键已有值时不能被旧键覆盖');
  assert.ok(bag.has('kaitai-book-list'), '旧键应原样保留（回退旧版不丢数据）');
});

test('STORE_KEYS 的键值只定义在 00-store.js（不许在其他脚本里重复字面量）', () => {
  const K = readKeys();
  const hits = [];
  for (const [name, val] of Object.entries(K)) {
    for (const f of OTHER_FILES) {
      const code = cleaned.get(f);
      for (const q of ["'", '"', '`']) {
        if (code.includes(q + val + q)) {
          hits.push(f + ' 出现 STORE_KEYS.' + name + ' 的字面量 ' + q + val + q + '，应改用 STORE_KEYS.' + name);
          break;
        }
      }
    }
  }
  assert.deepStrictEqual(hits, [], hits.join('\n'));
});
