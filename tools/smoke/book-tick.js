#!/usr/bin/env node
/* 预约到点切台的状态机（2026-12-13 新增）
 *
 * 为什么挑这块：bookTick 是仓库里**唯一**一段「时间 + 冲突 + 一次性/重复 + 错过」
 * 四件事纠缠在一起、且跑在 30 秒定时器里的逻辑。它出错的症状全是静默的 ——
 * 到点没切台、两条预约互相盖掉、重复预约当天播了两次。这类 bug 靠人眼守不住，
 * 而它又是纯 JS（不碰 mpv），完全可以当纯函数测。
 *
 * 测的是**决策**不是**播放**：playChannel 打成 spy，断言「决定切哪一台」。
 * 真实切台由 ai-protocol.js 端到端守（那边断言 state.current 真的变了）。
 *
 * 八个用例全部塞进一次 page.evaluate：页面里有个 30s tick 和一个 3s 启动 tick，
 * 分多次 evaluate 会让定时器插进来重复消费同一份数据（JS 单线程，一次同步跑完最干净）。
 *
 * 用法：node tools/smoke/book-tick.js http://127.0.0.1:39107
 */
const { chromium, executablePath } = require('./pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39107';
let fail = 0;
const ok = (cond, label, extra) => {
  if (!cond) fail++;
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' — ' + extra : ''));
};

(async () => {
  const browser = await chromium.launch({
    executablePath, headless: true, args: ['--no-first-run'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => document.querySelectorAll('#list .chan').length > 0,
    null, { timeout: 15000 });
  await page.addScriptTag({
    content: 'window.__R = { state, store, STORE_KEYS, bookTick, hm, normName };',
  });

  const res = await page.evaluate(() => {
    const R = window.__R;
    const KEY = R.STORE_KEYS.bookList;
    const out = {};
    const put = (label, pass, detail) => { out[label] = { pass: !!pass, detail: String(detail) }; };

    // ---- 替身：只记录「打算切哪台」，不真的去播放 ----
    const plays = [];
    window.playChannel = (ch) => { plays.push(ch.name); };
    const toasts = [];
    window.toast = (m) => { toasts.push(String(m)); };

    const names = R.state.aggregated.map((c) => c.name);
    if (names.length < 3) return { err: '频道太少：' + names.length };
    const [A, B, C] = names;
    const NOW = Date.now();
    const reset = (list) => {
      localStorage.setItem(KEY, JSON.stringify(list || []));
      plays.length = 0; toasts.length = 0;
    };
    const mk = (o) => Object.assign({
      id: 'b' + Math.random().toString(36).slice(2, 8), seq: 1,
      channel: A, tvgId: '', title: 'T', startTs: NOW, stopTs: NOW + 60000,
      created: NOW, days: 'once', timeHM: '',
    }, o);
    const read = () => JSON.parse(localStorage.getItem(KEY) || '[]');

    // 1. 空清单直接返回，不抛错
    reset([]);
    let threw = '';
    try { R.bookTick(); } catch (e) { threw = String(e); }
    put('empty', !threw && plays.length === 0, threw || 'no play');

    // 2. 到点且新鲜（10 秒前）→ 切台 + played
    reset([mk({ channel: A, seq: 1, startTs: NOW - 10000 })]);
    R.bookTick();
    let b = read()[0] || {};
    put('fresh', plays.length === 1 && plays[0] === A && b.played === true && b.playedAt > 0,
      `plays=${plays.join('|')} played=${b.played}`);

    // 3. 超 90 秒窗口（10 分钟前）→ 标错过、不切台
    reset([mk({ channel: A, seq: 1, startTs: NOW - 600000 })]);
    R.bookTick();
    b = read()[0] || {};
    put('missed', plays.length === 0 && b.missed === true && !b.played &&
      toasts.some((t) => t.indexOf('已错过') >= 0),
      `plays=${plays.length} missed=${b.missed} toast=${toasts.join('|').slice(0, 40)}`);

    // 4. 两条同时到点 → seq 大的赢，另一条标 skipped 且记下被谁顶掉
    reset([
      mk({ channel: A, seq: 11, title: '旧', startTs: NOW - 20000 }),
      mk({ channel: B, seq: 22, title: '新', startTs: NOW - 5000 }),
    ]);
    R.bookTick();
    const l4 = read();
    const w4 = l4.find((x) => x.seq === 22) || {};
    const s4 = l4.find((x) => x.seq === 11) || {};
    put('conflict', plays.length === 1 && plays[0] === B && w4.played === true &&
      s4.skipped === true && s4.skippedBy === '新',
      `plays=${plays.join('|')} winner.played=${w4.played} loser.skipped=${s4.skipped} by=${s4.skippedBy}`);

    // 5. 已播过的不再触发（定时器每 30 秒会再来一次）
    R.bookTick();
    put('idempotent', plays.length === 1, 'plays=' + plays.length);

    // 6. 重复预约：当日播一次就锁住 lastDay，同一天不再播第二次
    const d = new Date();
    const timeHM = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    reset([mk({ channel: C, seq: 1, days: 'all', timeHM, startTs: NOW - 5000 })]);
    R.bookTick();
    let r6 = read()[0] || {};
    const firstRound = plays.length;
    R.bookTick();
    r6 = read()[0] || {};
    put('recurring-once-a-day',
      firstRound === 1 && plays[0] === C && r6.lastResult === 'played' &&
      !!r6.lastDay && plays.length === 1,
      `round1=${firstRound} round2=${plays.length} lastResult=${r6.lastResult}`);

    // 7. 开播前 2 分钟 → 提醒一次（不切台）
    reset([mk({ channel: A, seq: 1, startTs: NOW + 60000 })]);
    R.bookTick();
    b = read()[0] || {};
    put('remind', plays.length === 0 && b.reminded === true &&
      toasts.some((t) => t.indexOf('即将在') >= 0),
      `plays=${plays.length} reminded=${b.reminded}`);

    // 8. 提醒不重复（再来一个 tick 不该再弹）
    const toastsBefore = toasts.length;
    R.bookTick();
    put('remind-once', toasts.length === toastsBefore, `toasts ${toastsBefore} → ${toasts.length}`);

    localStorage.removeItem(KEY);
    return out;
  });
  if (res.err) {
    ok(false, '用例前置条件', res.err);
    await browser.close();
    console.log('BOOK-TICK: FAIL');
    process.exit(1);
  }

  const board = [
    ['empty', '空清单直接返回，不抛错、不切台'],
    ['fresh', '到点（10 秒前）真切台，并记 played'],
    ['missed', '超 90 秒窗口标「错过」，不切台、有提示'],
    ['conflict', '两条同时到点：seq 大的赢，另一条标跳过并记下被谁顶掉'],
    ['idempotent', '已播过的不会因下一个 tick 再播一次'],
    ['recurring-once-a-day', '重复预约当天只播一次（lastDay 锁住）'],
    ['remind', '开播前 2 分钟提醒一次（且不切台）'],
    ['remind-once', '同一个预约不重复提醒'],
  ];
  for (const [k, label] of board) {
    const r = res[k] || { pass: false, detail: 'missing' };
    ok(r.pass, label, r.detail);
  }

  ok(errors.length === 0, 'pageerror 为 0', errors.length || '0');
  await browser.close();
  console.log(fail ? 'BOOK-TICK: FAIL' : 'BOOK-TICK: OK');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('BOOK-TICK: FAIL', e); process.exit(1); });
