'use strict';
/* 视频几何模块化闸门（2026-12-15）
 *
 * 这个测试不是测像素，而是锁住模块边界：
 *   1. 网页侧只有一个测量/发布出口（10a-video-geometry.js）
 *   2. 10-mpv-pip.js 只是薄封装，旧四路触发不允许复活
 *   3. 契约消息必须带 epoch；布局形状不变时不发，PiP 归位强发一次
 * 这三条一旦破掉，用户看到的就会回到「黑块先放大 / 画面追着界面跑」。 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { load, JS_DIR, INDEX_FILES } = require('./harness');

const read = (f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8');
/* 注释里会写「不再用 setInterval」「不再监听 window resize」这类说明，
 * 静态闸门口径必须只看代码，否则说明文字自己会把闸门点红。 */
const codeOnly = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const geomSrc = codeOnly(read('10a-video-geometry.js'));
const pipSrc = codeOnly(read('10-mpv-pip.js'));

test('index.html 先加载几何模块，再加载播放薄封装', () => {
  const a = INDEX_FILES.indexOf('10a-video-geometry.js');
  const b = INDEX_FILES.indexOf('10-mpv-pip.js');
  assert.ok(a >= 0, '10a-video-geometry.js 没被 index.html 引入');
  assert.ok(b >= 0, '10-mpv-pip.js 没被 index.html 引入');
  assert.ok(a < b, '几何模块必须排在 10-mpv-pip.js 之前');
});

test('旧四路触发已彻底移除，10-mpv-pip.js 只剩薄封装', () => {
  const forbidden = [
    [/\bsetInterval\s*\(/, '500ms 轮询复活'],
    [/addEventListener\(\s*['"](?:resize|scroll)['"]/, 'window resize / scroll 监听复活'],
    [/\bonMpvResizeEnd\b/, '200ms resize-end 回补复活'],
    [/\bmpvLastRect\b/, '旧去重缓存复活'],
    [/\bmpvObserver\b/, '旧观察器复活'],
    [/\bgetBoundingClientRect\s*\(/, '测量逻辑回流到播放文件'],
    [/mpvCall\(\s*['"]rect['"]/, '旧 op=rect 上报复活'],
    [/\bnew ResizeObserver\s*\(/, '第二处 ResizeObserver 复活'],
  ];
  forbidden.forEach(([re, why]) => assert.ok(!re.test(pipSrc), why));

  // 五个委托点必须都在：start/stop/suspend/resume/forcePublish 各有唯一职责。
  ['start', 'stop', 'suspend', 'resume', 'forcePublish'].forEach((name) => {
    assert.ok(pipSrc.includes('VideoGeometry.' + name + '()'), '缺少委托 VideoGeometry.' + name);
  });
});

test('原生自己收 overscan，不依赖网页 resize 回补', () => {
  const rust = fs.readFileSync(
    path.join(JS_DIR, '..', '..', 'src-tauri', 'src', 'mpv', 'mod.rs'), 'utf8'
  );
  assert.match(rust, /const RESIZE_SETTLE_MS/, '缺少缩放停止 debounce 常量');
  assert.match(rust, /resize_seq/, '缺少 resize 序号，拖动中的旧线程没法作废');
  // 2026-12-15 `9efba14`（呈现同步）把 `ApplyMode { Settled, Interactive }` 撤了：落地只剩
  // `apply_geometry_with` 一条路，拖动/静止的区分改由 `web_stretch::presentation_size()` 决定。
  // 旧断言写的 `ApplyMode::Settled, "缩放停止"` 因此永远匹配不上（#108 自那时起一直红）。
  // 不变量没变：缩放停止后仍要由原生 debounce 触发一次精确收尾 —— 按现在的写法断言。
  assert.match(rust, /apply_geometry_with\(&shared, "缩放停止"\)/, '缩放停止后没有原生 debounce 收尾落地');
});

test('几何模块只有一个观察器、一个跨桥出口，消息带 epoch', () => {
  assert.strictEqual((geomSrc.match(/new ResizeObserver\s*\(/g) || []).length, 1,
    'ResizeObserver 不止一个，等于又开了隐藏触发源');
  assert.match(geomSrc, /observer\.observe\(el\)/, '观察的不是 #screen 节点');
  assert.match(geomSrc, /op:\s*['"]geometry['"]/, '没有发 geometry 契约');
  assert.match(geomSrc, /epoch:\s*epoch/, '契约没带 epoch');
  assert.ok(!/window\.addEventListener|setInterval/.test(geomSrc),
    '几何模块不应认识 window 缩放或轮询');
  assert.ok(!/op:\s*['"]rect['"]/.test(geomSrc), '几何模块不应再发旧 rect 消息');
});

/* 运行期：用最小 DOM + 假桥跑一遍发布节奏。 */
function makeCtx() {
  const ctx = load(['10a-video-geometry.js']);
  const screen = ctx.sandbox.document.getElementById('screen');
  screen.getBoundingClientRect = () => screen.__rect;
  screen.__rect = { left: 240, top: 52, right: 1200, bottom: 852, width: 960, height: 800 };
  Object.defineProperty(ctx.sandbox.document.documentElement, 'clientWidth', { value: 1440, configurable: true });
  Object.defineProperty(ctx.sandbox.document.documentElement, 'clientHeight', { value: 900, configurable: true });

  const sent = [];
  ctx.sandbox.nativeBridge = {
    postMessage: (msg) => { sent.push(msg); return Promise.resolve({ ok: true }); },
  };

  let observer = null;
  ctx.sandbox.ResizeObserver = class {
    constructor(cb) { this.cb = cb; this.disconnected = false; observer = this; }
    observe(el) { this.el = el; }
    disconnect() { this.disconnected = true; }
  };
  return { ctx, screen, sent, getObserver: () => observer };
}

function runRaf(ctx) {
  for (const [id, job] of [...ctx.timers.pending]) {
    if (job.kind === 'raf') {
      ctx.timers.pending.delete(id);
      job.fn();
    }
  }
}

test('首份契约立刻发；布局不变不发；PiP 归位强发一次', () => {
  const { ctx, screen, sent, getObserver } = makeCtx();
  const geo = ctx.get('VideoGeometry');

  geo.start();
  assert.strictEqual(sent.length, 1, 'start() 应当立刻发首份契约');
  assert.deepStrictEqual(
    { op: sent[0].op, l: sent[0].l, t: sent[0].t, r: sent[0].r, b: sent[0].b, vw: sent[0].vw, vh: sent[0].vh },
    { op: 'geometry', l: 240, t: 52, r: 240, b: 48, vw: 1440, vh: 900 }
  );
  assert.strictEqual(sent[0].epoch, 1, 'epoch 应从 1 开始');

  // 观察者同一帧来几条，合帧后内缩量没变 → 不跨桥。
  getObserver().cb();
  getObserver().cb();
  runRaf(ctx);
  assert.strictEqual(sent.length, 1, '纯窗口缩放不应发 geometry');

  // 布局形状变了（侧栏收起）→ epoch+1。
  screen.__rect = { left: 0, top: 52, right: 1440, bottom: 852, width: 1440, height: 800 };
  getObserver().cb();
  runRaf(ctx);
  assert.strictEqual(sent.length, 2, '布局变化应发一份契约');
  assert.strictEqual(sent[1].epoch, 2, 'epoch 必须递增');
  assert.strictEqual(sent[1].l, 0, '内缩量应跟着布局变');

  // PiP：suspend 后布局再变也不发；resume 恰好发一份，不产生双 epoch。
  geo.suspend();
  screen.__rect = { left: 240, top: 52, right: 1200, bottom: 852, width: 960, height: 800 };
  getObserver().cb();
  runRaf(ctx);
  assert.strictEqual(sent.length, 2, 'PiP 期间不应发主窗口几何');

  geo.resume();
  assert.strictEqual(sent.length, 3, 'PiP 归位应恰好强发一份');
  assert.strictEqual(sent[2].epoch, 3, 'resume 不应连发两个 epoch');
  assert.strictEqual(sent[2].l, 240, '归位后的内缩量应是新布局');

  geo.stop();
  assert.ok(getObserver().disconnected, 'stop 应断开观察器');
  screen.__rect = { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 };
  getObserver().cb();
  runRaf(ctx);
  assert.strictEqual(sent.length, 3, 'stop 后不应再发');
});
