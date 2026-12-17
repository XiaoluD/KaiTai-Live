#!/usr/bin/env node
/* TV 十尺模式冒烟（2026-12-17 落地；原型 card-tv-flow，用户选型 V2 同列版）
 *
 * 主题四档里的「TV」档 data-layout=tv（2026-12-17 落地；同日 05 卡片已移除）：首页 T03 大预览台（左列 5 张卡 + 右预览窗），
 * 播放中毛玻璃左抽屉换台（同列版：↑↓ 选台、右上「即将切换」卡、右下当前台胶囊）。
 * 守的是「坏了会被一眼看出来」的几件事：
 *   1. 设置里点 TV → data-layout=tv + 强制深色 + 「明暗」行隐藏；设置视图里 Esc 只关设置、不退出 TV
 *      （v1 实测踩坑：Esc 被 TV 当「返回」直接把主题退了）；
 *   2. 首页：预览窗 #screen 与信息覆层 .tv-pv-hit 同框（.stage 的 12px 边已清零，不然错位）；
 *      左列 30 张卡、焦点落在当前台、信息层有真实 EPG（台名/节目/进度/接下来）；
 *   3. ↓ 换焦点 → 260ms 防抖后真切台（state.current 跟着走）；→ 焦点上预览窗（body.tv-pvfoc）；
 *   4. 回车 → 播放态 #screen 铺满整窗；无操作 3.2s HUD 淡出，鼠标移动 HUD 再出现
 *      （监听必须在 window：挂 #tvRoot 收不到，它是 pointer-events:none）；
 *   5. 播放态 ↓ → 换台抽屉贴左通高（宽≈--tv-col-w）+ 右上浮卡 + 右下胶囊；
 *      ↓ 选到别的台浮卡变「即将切换」；回车切台收起抽屉 + OSD「已切到 X」；
 *   6. 播放态 Esc → 首页（当前台高亮跟着新台）；首页 Esc → 退出 TV 回上一个主题（classic）；
 *   7. 刷新（重启）后从 localStorage 直接恢复 TV 首页；窗口 ≤960 自动隐藏 TV 层，拉回 >960 恢复；
 *   8. 分组浮层（换台抽屉里按 ←）：弹出玻璃卡（不压右上浮卡）、当前分组标「当前」；
 *      ↑↓ 选分组 → 回车切换（state.activeCat 同步、列表换成新分组、抽屉标题跟着变、OSD 提示）；
 *      ←/Esc 只关分组浮层、不关换台抽屉。
 *
 * 用法：node tools/smoke/tv-mode.js http://127.0.0.1:39199
 */
const { chromium, executablePath } = require('./pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39197';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (cond, label, extra) => {
  if (!cond) fail++;
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' — ' + extra : ''));
};

(async () => {
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-first-run'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(() => {
    try { document.cookie = 'nemo-auth-ok=ok; path=/'; } catch (_) { /* 隐私模式：下面如实失败 */ }
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push('PAGEERR ' + String(e).slice(0, 160)));
  page.on('response', (r) => {
    if (r.status() >= 400 && !/favicon|__shell/.test(r.url())) errs.push(r.status() + ' ' + r.url());
  });

  const waitBootGone = async () => {
    try { await page.waitForFunction(() => !document.getElementById('boot'), null, { timeout: 6000 }); } catch (_) { /* 超时后面断言会红 */ }
    await sleep(120);
  };

  const st = () => page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const R = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
    const cur = q('.tv-card.tv-foc');
    return {
      layout: document.documentElement.dataset.layout,
      theme: document.documentElement.dataset.theme,
      body: document.body.className,
      root: (q('#tvRoot') || {}).className || '',
      scr: R(q('.screen')), pv: R(q('.tv-pv-hit')),
      cur: (typeof state === 'object' && state && state.current) ? (state.current.name || '') : null,
      foc: cur ? +cur.dataset.i : null,
      focName: cur && cur.querySelector('.tv-cname') ? cur.querySelector('.tv-cname').textContent : null,
      curCard: q('.tv-card.tv-cur') ? +q('.tv-card.tv-cur').dataset.i : null,
      hudOff: q('#tvHud') ? q('#tvHud').classList.contains('tv-hud-off') : null,
      drawer: R(q('.tv-drawer')), peek: R(q('.tv-peek')),
      peekTxt: q('.tv-peek') ? q('.tv-peek').innerText.replace(/\n+/g, ' | ').slice(0, 160) : null,
      nowTxt: q('.tv-now') ? q('.tv-now').innerText.replace(/\n+/g, ' | ').slice(0, 90) : null,
      osd: q('#tvOsd') ? q('#tvOsd').innerText.replace(/\n+/g, ' | ').slice(0, 60) : '',
      info: q('.tv-info') ? q('.tv-info').innerText.replace(/\n+/g, ' | ').slice(0, 160) : null,
      cards: document.querySelectorAll('.tv-card').length,
      cat: (typeof state === 'object' && state) ? (state.activeCat || '') : null,
      vis: (typeof state === 'object' && state && Array.isArray(state.visibleRows)) ? state.visibleRows.length : 0,
      drawerHd: q('.tv-drawer .tv-hd') ? q('.tv-drawer .tv-hd').innerText.replace(/\n+/g, ' | ') : '',
      grpHidden: q('#tvGrp') ? q('#tvGrp').hidden : null,
      grpRect: R(q('#tvGrp')),
      grpRows: [...document.querySelectorAll('#tvGrp .tv-grp-row')].map((e) => e.innerText.replace(/\n+/g, ' ').trim()),
      grpFoc: q('#tvGrp .tv-grp-row.tv-foc') ? +q('#tvGrp .tv-grp-row.tv-foc').dataset.g : null,
      grpFocTxt: q('#tvGrp .tv-grp-row.tv-foc b') ? q('#tvGrp .tv-grp-row.tv-foc b').textContent : '',
      grpOn: q('#tvGrp .tv-grp-row.tv-on b') ? q('#tvGrp .tv-grp-row.tv-on b').textContent : '',
    };
  });

  const openSettings = async () => {
    await page.evaluate(() => { const b = document.getElementById('settingsBtn'); if (b) b.click(); });
    await sleep(440);
  };

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await waitBootGone();

  // ── 1. 设置里点 TV ───────────────────────────────────────────────────────
  await openSettings();
  const hasBtn = await page.evaluate(() => !!document.querySelector('#setLayout button[data-v="tv"]'));
  ok(hasBtn, '设置 → 主题行有第 4 颗按钮「TV」（末位；卡片已移除）', String(hasBtn));
  if (hasBtn) { await page.click('#setLayout button[data-v="tv"]'); await sleep(760); }
  let s = await st();
  ok(s.layout === 'tv' && s.theme === 'dark', '点 TV → data-layout=tv 且强制深色', s.layout + '/' + s.theme);
  const themeRowHidden = await page.evaluate(() => {
    const e = document.getElementById('setTheme');
    const r = e && e.closest('.row');
    return r ? r.hidden : null;
  });
  ok(themeRowHidden === true, 'TV 下设置里「明暗」行隐藏', 'hidden=' + themeRowHidden);
  await page.keyboard.press('Escape'); await sleep(500);
  s = await st();
  ok(!/settings-view/.test(s.body) && s.layout === 'tv' && /tv-home/.test(s.body),
    '设置视图里 Esc 只关设置，TV 主题不退出（Esc 先手分层）', s.body + ' / layout=' + s.layout);

  // ── 2. 首页 T03 几何 ────────────────────────────────────────────────────
  ok(!!s.scr && !!s.pv && s.scr.join() === s.pv.join(),
    '首页：预览窗 #screen 与信息覆层 .tv-pv-hit 同框（.stage 12px 边已清零）', JSON.stringify(s.scr) + ' vs ' + JSON.stringify(s.pv));
  ok(s.cards === 30 && s.foc === 0, '首页：左列 30 张卡、焦点落在当前台', 'cards=' + s.cards + ' foc=' + s.foc);
  ok(/CCTV/.test(s.info || '') && /已播/.test(s.info || '') && /接下来/.test(s.info || ''),
    '首页：信息层有台名 / 节目 / 已播 N% / 接下来', (s.info || '').slice(0, 76));

  // ── 3. 方向键选台 + 焦点上预览窗 ────────────────────────────────────────
  await page.keyboard.press('ArrowDown'); await sleep(620);
  s = await st();
  ok(s.foc === 1 && s.curCard === 1 && /CCTV/.test(s.cur || ''),
    '首页 ↓：焦点下移一张 → 防抖后真切台（state.current 同步）', 'foc ' + s.foc + ' / curCard ' + s.curCard + ' / cur ' + s.cur);
  await page.keyboard.press('ArrowDown'); await sleep(420);
  await page.keyboard.press('ArrowUp'); await sleep(480);
  s = await st();
  ok(s.foc === 1, '首页 ↑：回上一张', 'foc=' + s.foc);
  await page.keyboard.press('ArrowRight'); await sleep(360);
  s = await st();
  ok(/tv-pvfoc/.test(s.body), '首页 →：焦点上预览窗（body.tv-pvfoc 品牌环）', s.body);
  await page.keyboard.press('ArrowLeft'); await sleep(260);
  s = await st();
  ok(!/tv-pvfoc/.test(s.body), '首页 ←：焦点回左列', '');

  // ── 4. 播放态：铺满 + HUD 淡出/唤醒 ─────────────────────────────────────
  await page.keyboard.press('Enter'); await sleep(680);
  s = await st();
  ok(/tv-play/.test(s.body) && s.scr && s.scr.join() === '0,0,1280,800',
    '首页回车 → 播放态：#screen 铺满整窗', JSON.stringify(s.scr));
  await sleep(3500);
  s = await st();
  ok(s.hudOff === true, '播放态无操作 3.2s：HUD 淡出', 'hudOff=' + s.hudOff);
  await page.mouse.move(600, 400); await sleep(320);
  s = await st();
  ok(s.hudOff === false, '播放态鼠标移动：HUD 再出现（监听挂 window）', 'hudOff=' + s.hudOff);

  // ── 5. 换台抽屉（V2 同列版） ─────────────────────────────────────────────
  await page.keyboard.press('ArrowDown'); await sleep(620);
  s = await st();
  ok(/tv-switch/.test(s.body) && s.root === 'tv-mode-switch', '播放态 ↓ → 换台抽屉（tv-mode-switch）', s.root);
  ok(s.drawer && s.drawer[0] === 0 && s.drawer[1] === 0 && s.drawer[3] === 800 && s.drawer[2] > 380 && s.drawer[2] < 480,
    '抽屉贴左通高、宽 ≈ --tv-col-w', JSON.stringify(s.drawer));
  ok(s.peek && s.peek[0] > 700, '右上「正在播放/即将切换」浮卡在右半边', JSON.stringify(s.peek));
  ok(/正在播/.test(s.nowTxt || '') || /CCTV/.test(s.nowTxt || ''), '右下当前台胶囊有内容', s.nowTxt);
  const before = s.cur;
  await page.keyboard.press('ArrowDown'); await sleep(460);
  s = await st();
  ok(s.foc === 2 && /即将切换/.test(s.peekTxt || ''), '换台：↓ 选到别的台 → 浮卡变「即将切换」+ 该台节目', 'foc=' + s.foc + ' / ' + s.peekTxt);
  await page.keyboard.press('Enter'); await sleep(820);
  s = await st();
  ok(/tv-play/.test(s.body) && s.cur !== before, '换台：回车切台、收起抽屉回播放态', 'cur ' + before + ' → ' + s.cur);
  ok(!!s.osd && s.osd.length > 0, '换台：OSD 提示「已切到 X」', s.osd);

  // ── 6. Esc 分层 ─────────────────────────────────────────────────────────
  await page.keyboard.press('Escape'); await sleep(500);
  s = await st();
  ok(/tv-home/.test(s.body) && s.root === 'tv-mode-home', '播放态 Esc → 回首页', s.root);
  ok(s.curCard === s.foc && s.foc === 2, '切台后回首页：当前台高亮跟着新台走', 'curCard ' + s.curCard + ' / foc ' + s.foc);
  await page.keyboard.press('Escape'); await sleep(620);
  s = await st();
  ok(s.layout === 'classic' && !/tv-/.test(s.body), '首页 Esc → 退出 TV，回上一个主题（classic）', s.layout + ' / ' + s.body);
  const savedLayout = await page.evaluate(() => {
    try { return JSON.parse(localStorage.getItem('nemo-settings') || '{}').layout || ''; } catch (_) { return ''; }
  });
  ok(savedLayout === 'classic', '退出后设置存储 layout 写回 classic', savedLayout);

  // ── 7. 重启恢复 + 窄窗降级 ──────────────────────────────────────────────
  await openSettings();
  await page.click('#setLayout button[data-v="tv"]'); await sleep(700);
  await page.keyboard.press('Escape'); await sleep(420);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitBootGone();
  await sleep(380);
  s = await st();
  ok(s.layout === 'tv' && /tv-home/.test(s.body) && s.cards === 30,
    '刷新（重启）后从 localStorage 直接恢复 TV 首页', s.body + ' / cards=' + s.cards);
  await page.setViewportSize({ width: 900, height: 700 }); await sleep(520);
  const narrow = await page.evaluate(() => ({
    active: typeof TV !== 'undefined' ? TV.active : null,
    hidden: document.getElementById('tvRoot').hidden,
  }));
  ok(narrow.active === false && narrow.hidden === true, '窗口 ≤960：TV 层自动隐藏（不叠在原生界面上）', JSON.stringify(narrow));
  await page.setViewportSize({ width: 1280, height: 800 }); await sleep(520);
  s = await st();
  ok(/tv-home/.test(s.body) && s.cards === 30 && s.scr.join() === s.pv.join(), '拉回 >960：TV 自动恢复，预览窗仍同框', s.body);

  // ── 8. 分组浮层（换台抽屉里按 ←） ────────────────────────────────────────
  await page.keyboard.press('Enter'); await sleep(620);           // 首页 → 播放态
  await page.keyboard.press('ArrowDown'); await sleep(520);       // ↓ → 换台抽屉
  s = await st();
  ok(/tv-switch/.test(s.body) && /央视频/.test(s.drawerHd || ''), '分组前：换台抽屉标题带当前分组名（央视频）', s.drawerHd);
  await page.keyboard.press('ArrowLeft'); await sleep(360);
  s = await st();
  ok(/tv-switch/.test(s.body) && s.grpHidden === false && s.grpRows.length >= 4,
    '换台态 ← → 弹出分组浮层（收藏 / 最近观看 / 分类… / 全部频道）', 'rows=' + s.grpRows.length + ' / ' + JSON.stringify(s.grpRows.slice(0, 4)));
  ok(s.grpOn === '央视频' && s.grpFocTxt === '央视频' && /当前/.test(s.grpRows.join(' ')),
    '分组浮层：当前分组标「当前」，焦点落在它上面', 'on=' + s.grpOn + ' / foc=' + s.grpFocTxt);
  ok(s.grpRect && s.peek && s.grpRect[0] + s.grpRect[2] <= s.peek[0],
    '分组浮层在抽屉与右上浮卡之间（不压浮卡）', JSON.stringify(s.grpRect) + ' / peek ' + JSON.stringify(s.peek));
  const onIdx = s.grpFoc;
  const lastIdx = s.grpRows.length - 1;
  for (let i = 0; i < lastIdx - onIdx; i++) { await page.keyboard.press('ArrowDown'); await sleep(70); }
  await sleep(160);
  s = await st();
  ok(s.grpFoc === lastIdx && s.grpFocTxt === '全部频道', '分组浮层：↑↓ 选到「全部频道」', 'foc=' + s.grpFoc + ' / ' + s.grpFocTxt);
  await page.keyboard.press('Enter'); await sleep(620);
  s = await st();
  ok(/tv-switch/.test(s.body) && s.grpHidden === true && s.cat === '' && s.vis > 30 && s.cards === s.vis,
    '分组：回车切到「全部频道」→ activeCat 同步成空串、列表换成全部频道（卡片数 = visibleRows）',
    'cat=' + JSON.stringify(s.cat) + ' / vis=' + s.vis + ' / cards=' + s.cards);
  ok(/全部频道/.test(s.drawerHd || '') && /分组：全部频道/.test(s.osd || ''),
    '分组：抽屉标题跟着变「全部频道 · N 个台」，OSD 提示「分组：全部频道」', s.drawerHd + ' / ' + s.osd);
  await page.keyboard.press('ArrowLeft'); await sleep(320);
  s = await st();
  ok(s.grpHidden === false && s.grpOn === '全部频道', '再按 ←：分组浮层打开，当前项变成「全部频道」', 'on=' + s.grpOn);
  await page.keyboard.press('ArrowUp'); await sleep(160);
  await page.keyboard.press('ArrowLeft'); await sleep(300);
  s = await st();
  ok(s.grpHidden === true && /tv-switch/.test(s.body), '分组浮层里 ← 只关浮层、不关换台抽屉', s.body + ' / hidden=' + s.grpHidden);
  await page.keyboard.press('ArrowLeft'); await sleep(300);
  await page.keyboard.press('Escape'); await sleep(300);
  s = await st();
  ok(s.grpHidden === true && /tv-switch/.test(s.body), '分组浮层里 Esc 同样只关浮层、不关换台抽屉', s.body + ' / hidden=' + s.grpHidden);
  await page.keyboard.press('Escape'); await sleep(420);
  s = await st();
  ok(/tv-play/.test(s.body), '再按 Esc：收起换台抽屉回播放态', s.body);

  ok(errs.length === 0, 'pageerror 与非 favicon 的 4xx 资源为 0', JSON.stringify(errs.slice(0, 4)));

  await browser.close();
  if (fail) { console.log('\nTV-MODE: FAIL（' + fail + ' 条）'); process.exit(1); }
  console.log('\nTV-MODE: OK');
})();
