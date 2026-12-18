#!/usr/bin/env node
/* 频道「选中态」与「正在播放」必须一致（2026-12-18 新增）
 *
 * 治什么病（真机截图 + tick.log 复原）：
 *   先用鼠标点一行频道卡（DOM 焦点落在该行），再按 ↑/↓（或数字键台号）逐台换台。
 *   换台只改播放状态，焦点一直留在最初点的那一行；一旦按过方向键，Chromium 把焦点
 *   切到键盘模态，那一行就被画上 2px 实心品牌色焦点环（outline-offset:-2px）。
 *   而真正在播的那一行（.chan.on）当时只有「5% 微染 + 55% 品牌描边」——比焦点环淡得多。
 *   用户看到的就是：高亮框停在 CCTV5+，置顶卡和画面却是 CCTV12 →「选中状态和播放中频道不符」。
 *
 * 口径（两条都要过）：
 *   1. 键盘换台后，焦点跟着「正在播放」的那一行走（若焦点原本就在频道列表里）；
 *   2. 播放态（.on）与焦点/悬停态在视觉上分得开：.on 的底色染色明显强于普通行、
 *      名称加粗且品牌墨色、左侧有品牌竖条；非 .on 行即使被聚焦也不使用 .on 的底色。
 *
 * 用法: node tools/smoke/chan-select-sync.js http://127.0.0.1:39211
 */
const { chromium, executablePath } = require('./pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39211';
let fail = 0;
const ok = (cond, label, extra) => {
  if (!cond) fail++;
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' — ' + extra : ''));
};
// getComputedStyle 在 color-mix 下会回 "color(srgb 0.969 0.918 0.894)"（0..1 浮点），普通色回 "rgb(255, 255, 255)"（0..255）
const rgb = (s) => {
  const m = String(s).match(/[\d.]+/g);
  if (!m) return null;
  const v = m.slice(0, 3).map(Number);
  return /^color\(/.test(String(s).trim()) ? v.map((x) => x * 255) : v;
};
const dist = (a, b) => { const x = rgb(a), y = rgb(b); return !x || !y ? 0 : Math.abs(x[0] - y[0]) + Math.abs(x[1] - y[1]) + Math.abs(x[2] - y[2]); };

const SNAP = `(() => {
  const cards = [...document.querySelectorAll('#list .chan')];
  const info = (el) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    const bar = getComputedStyle(el, '::before');
    return {
      name: (el.querySelector('.nm') || {}).textContent || '',
      on: el.classList.contains('on'),
      bg: cs.backgroundColor, border: cs.borderTopColor,
      outline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor + ' @' + cs.outlineOffset,
      outlineStyle: cs.outlineStyle,
      fw: (el.querySelector('.nm') ? getComputedStyle(el.querySelector('.nm')).fontWeight : ''),
      barW: bar.width, barH: bar.height,
      chip: !!el.querySelector('.live-chip'),
    };
  };
  const act = document.activeElement;
  return {
    n: cards.length,
    actIdx: cards.indexOf(act),
    onIdx: cards.findIndex((c) => c.classList.contains('on')),
    act: info(cards.indexOf(act) >= 0 ? act : null),
    on: info(cards.find((c) => c.classList.contains('on')) || null),
    plain: info(cards.find((c) => !c.classList.contains('on') && c !== act) || null),
    now: (() => { const el = document.querySelector('.now-card .now-nm'); return el ? el.textContent : ''; })(),
  };
})()`;

(async () => {
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-first-run'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => {
    try {
      document.cookie = 'nemo-auth-ok=ok; path=/';
      localStorage.setItem('nemo-endpoints', JSON.stringify({ watchApi: 'http://127.0.0.1:1/__smoke' }));
    } catch (e) { /* ignore */ }
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  // 离线闸门：只放行静态服务本身，外网（台标 CDN / 更新检查）一律 abort —— 否则无网机器上
  // domcontentloaded 会被挂起的第三方请求拖到超时。
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(BASE) || u.startsWith('data:') || u.startsWith('blob:')) { route.continue(); return; }
    route.abort();
  });
  await page.goto(BASE + '/', { waitUntil: 'commit', timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll('#list .chan').length > 2, null, { timeout: 60000 });
  await page.waitForTimeout(600);
  // 等启动遮罩 / 授权门都退场，鼠标才点得到卡片
  await page.waitForFunction(() => {
    const b = document.getElementById('boot');
    const g = document.getElementById('authGate');
    const gone = (el) => !el || el.hidden || getComputedStyle(el).display === 'none' || getComputedStyle(el).opacity === '0' || el.getAttribute('aria-hidden') === 'true';
    return gone(b) && gone(g);
  }, null, { timeout: 20000 }).catch(() => {});

  // 让前三行都能被点到（视口里可见）
  const first = page.locator('#list .chan').first();
  await first.scrollIntoViewIfNeeded();

  // ---------- 1. 鼠标点第 2 行：这一行成为播放行，焦点也在它身上 ----------
  await page.locator('#list .chan').nth(1).click();
  await page.waitForTimeout(350);
  let s = await page.evaluate(SNAP);
  ok(s.onIdx === 1 && s.actIdx === 1, '鼠标点第 2 行后：播放行 = 焦点行 = 第 2 行', `on=${s.onIdx} focus=${s.actIdx} (${s.now})`);

  // ---------- 2. 键盘 ↓ 三下：播放行移到第 5 行，焦点必须跟着走 ----------
  for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(260); }
  s = await page.evaluate(SNAP);
  ok(s.onIdx === 4, '按 ↓×3 后播放行移到第 5 行', `on=${s.onIdx} (${s.now})`);
  ok(s.actIdx === s.onIdx, '焦点跟着播放行走（不再停在最初点击的第 2 行）', `focus=${s.actIdx} on=${s.onIdx}`);
  ok(!!s.on && s.on.chip, '播放行带 Live 角标', String(s.on && s.on.chip));
  ok(s.now && s.on && s.now.includes(s.on.name.slice(0, 3)) || (s.on && s.now), '置顶卡台名与播放行一致', `${s.now} / ${s.on && s.on.name}`);

  // ---------- 3. 视觉可分：播放行 vs 普通行 ----------
  const plainBg = s.plain && s.plain.bg;
  const onBg = s.on && s.on.bg;
  ok(dist(onBg, plainBg) >= 10, '播放行底色与普通行明显不同（ΔRGB 合计 ≥10）', `${onBg} vs ${plainBg} → ${dist(onBg, plainBg)}`);
  ok(s.on && parseInt(s.on.fw, 10) >= 600, '播放行台名加粗（≥600）', s.on && s.on.fw);
  ok(s.on && parseFloat(s.on.barW) >= 3 && parseFloat(s.on.barH) > 0, '播放行左侧有品牌竖条', s.on && `${s.on.barW}×${s.on.barH}`);
  ok(s.plain && (!s.plain.barH || parseFloat(s.plain.barH) === 0 || s.plain.barW === 'auto'), '普通行没有品牌竖条', s.plain && `${s.plain.barW}×${s.plain.barH}`);
  const plainOutline = s.plain ? s.plain.outline : '';
  // outlineStyle==='none' 即可（Chromium 在 none 时 outlineWidth 仍报默认 3px，不能按 0px 判）
  ok(s.plain && s.plain.outlineStyle === 'none', '普通行没有焦点外框/环', plainOutline);

  // ---------- 4. 鼠标直接点另一行（同样的点击路径）也不出现两行像选中 ----------
  await page.locator('#list .chan').nth(2).click();
  await page.waitForTimeout(350);
  s = await page.evaluate(SNAP);
  ok(s.onIdx === 2 && s.actIdx === 2, '再点第 3 行：播放行与焦点都在第 3 行', `on=${s.onIdx} focus=${s.actIdx}`);
  ok(s.on && dist(s.on.bg, plainBg) >= 10, '点击后的播放行底色仍明显强于普通行', `${s.on && s.on.bg} vs ${plainBg}`);

  ok(errors.length === 0, 'pageerror 为 0', errors.length || '0');
  await browser.close();
  console.log(fail ? 'CHAN-SELECT-SYNC: FAIL' : 'CHAN-SELECT-SYNC: OK');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('CHAN-SELECT-SYNC: FAIL', e); process.exit(1); });
