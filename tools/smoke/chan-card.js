#!/usr/bin/env node
/* 频道卡片的三条可见契约（2026-12-12 新增，同日二改）
 *
 * 为什么单独一个文件：这三条都是**新的、靠快照守不住**的东西。
 *  1. 台标**不许有框**（2026-12-12 二改）。前一天为了修「暗色图标太丑」铺了一层浅色
 *     垫底 + 1px 描边，用户的下一句反馈就是「那个框框去掉」。这条只能量
 *     computedStyle 的 backgroundColor / border —— face-style 快照会记下值，
 *     但它不会告诉你「那个值意味着一个可见的方框」。
 *  2. 「直播」胶囊与收藏星都在卡片右缘、都是绝对定位 —— 卡片高 53px 时
 *     胶囊(20) + 星(22) + 上 5 + 下 4 = 51 刚好，紧凑密度下卡高 45 就会叠。
 *     用户提的原话是「注意遮挡问题」，判据只能是两矩形不相交 + 上下分居。
 *  3. 网格形态此前 `display:none` 掉了台标，用户要求加回来。判据是**可见且有尺寸** ——
 *     只查 display 不够：宽高为 0 的图在快照里也不报错。
 *
 * 用法：node tools/smoke/chan-card.js http://127.0.0.1:39107
 */
const { chromium, executablePath } = require('./pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39107';
let fail = 0;
const ok = (cond, label, extra) => {
  if (!cond) fail++;
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' — ' + extra : ''));
};

// 某个 CSS 颜色的相对亮度（0 = 全黑，1 = 全白）。rgba 会先按白底合成，
// 因为台标垫底下面就是卡片底（浅色主题下接近白），合成后再比才是眼睛看到的。
// 2026-12-12 二改后「垫底」这一条没了（框已去掉），但函数留着 —— 对比度相关的
// 判据都走它，删了下次还得重写一份。
const lum = (s) => {
  const m = String(s).match(/[\d.]+/g);
  if (!m) return null;
  let [r, g, b] = m.slice(0, 3).map(Number);
  const a = m.length > 3 ? Number(m[3]) : 1;
  if (a < 1) {
    r = r * a + 255 * (1 - a);
    g = g * a + 255 * (1 - a);
    b = b * a + 255 * (1 - a);
  }
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};

(async () => {
  const browser = await chromium.launch({
    executablePath,
    headless: true, args: ['--no-first-run'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => document.querySelectorAll('#list .chan').length > 0,
    null, { timeout: 15000 });
  // 顶层 const（state）落在全局词法环境里，page.evaluate 的 eval 看不见 → 用 <script> 桥接。
  // 与 sidebar-race.js 同一手法（那边是 window.__R = { railModel, listModel }）。
  await page.addScriptTag({
    content: 'window.__R = { state, renderList, listModel, railModel };',
  });

  // ---------- 1. 台标：不画框（2026-12-12 二改）----------
  // 上一版为修「暗色图标」铺了一层浅色垫底 + 1px 描边，结果每个台标外面多出一个方框。
  // 用户要求去掉框，所以现在守的是**反面**：不许再有 background / border。
  // 这条也顺带防回退 —— 谁把 border 加回来，就是重新引入「四十个空格子」。
  const plate = await page.evaluate(() => {
    const img = document.querySelector('#list .chan img');
    const cs = getComputedStyle(img);
    const rail = document.querySelector('#rail') || document.querySelector('.rail');
    return {
      bg: cs.backgroundColor,
      borderW: cs.borderTopWidth,
      borderStyle: cs.borderTopStyle,
      rail: getComputedStyle(rail || document.body).backgroundColor,
      w: img.getBoundingClientRect().width,
      h: img.getBoundingClientRect().height,
    };
  });
  const noBg = plate.bg === 'rgba(0, 0, 0, 0)' || plate.bg === 'transparent';
  ok(noBg, '台标没有垫底色（直接落在侧栏底上）', plate.bg);
  ok(plate.borderW === '0px' || plate.borderStyle === 'none',
    '台标没有描边（用户要求去掉的那个框）', `${plate.borderW} ${plate.borderStyle}`);
  ok(plate.w > 0 && plate.h > 0, '列表形态：台标有实际尺寸', `${plate.w}x${plate.h}`);

  // ---------- 2. 直播胶囊 vs 收藏星：两矩形不相交，且上下分居 ----------
  const geo = await page.evaluate(async () => {
    // 造一张在播卡（列表里默认没有正在播的，胶囊 v-if 不成立）
    const R = window.__R;
    R.state.current = R.state.visibleRows[0].ch;
    R.renderList();
    // ⚠️ 必须等两帧：renderList 只是 bump 版本号，真正的新 DOM 由 Vue 在下一个 tick 建出来。
    // 同步读 DOM 拿到的是旧节点（旧节点上没有 .live-chip，于是永远「no chip/fav」）。
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const card = document.querySelector('#list .chan');
    const chip = card && card.querySelector('.live-chip');
    const fav = card && card.querySelector('.fav');
    if (!chip || !fav) return { err: 'no chip/fav' };
    const r = (el) => el.getBoundingClientRect();
    const c = r(card), p = r(chip), f = r(fav);
    const cs = getComputedStyle(chip);
    const cardCs = getComputedStyle(card);
    return {
      gap: Math.round(f.top - p.bottom),
      cardH: Math.round(c.height),
      chipMid: Math.round(p.top + p.height / 2 - c.top),
      favMid: Math.round(f.top + f.height / 2 - c.top),
      overlap: !(p.right <= f.left || p.left >= f.right || p.bottom <= f.top || p.top >= f.bottom),
      // 贴角：相对**内边距盒**（.chan 有 1px 边框），所以 top/right 都该是 0
      chipInset: { top: Math.round(p.top - c.top - 1), right: Math.round(c.right - p.right - 1) },
      radius: {
        tl: cs.borderTopLeftRadius, tr: cs.borderTopRightRadius,
        br: cs.borderBottomRightRadius, bl: cs.borderBottomLeftRadius,
      },
      cardRadius: cardCs.borderTopLeftRadius,
      favBox: Math.round(f.width),
      favSvg: Math.round((fav.querySelector('svg') || fav).getBoundingClientRect().width),
      /* 三改要求「角标下面的收藏图标，帮我纵向居中」。判据只能是「星的中心 vs
         角标底边到卡片底边这段带的中点」——写成「bottom 是几个像素」量不出居中，
         因为卡高会随密度变（53 / 45）。所以量相对值，允许 ±2px（round + 亚像素）。 */
      bandMid: Math.round((p.bottom - c.top + c.height) / 2),
      favOffBand: Math.round((f.top + f.height / 2 - c.top) - (p.bottom - c.top + c.height) / 2),
    };
  });
  if (geo.err) {
    ok(false, '找得到直播角标与收藏星', geo.err);
  } else {
    ok(geo.overlap === false, '直播角标与收藏星不相交（用户提的遮挡）',
      `gap=${geo.gap}px`);
    ok(geo.gap >= 2, '两者之间留出可见间隙', `gap=${geo.gap}px`);
    ok(geo.chipMid < geo.cardH / 2 && geo.favMid > geo.cardH / 2,
      '角标在上半、收藏星在下半（各自垂直居中于自己那半）',
      `卡片高 ${geo.cardH}：角标中心 ${geo.chipMid} / 星中心 ${geo.favMid}`);
    ok(Math.abs(geo.favOffBand) <= 2,
      '收藏星在「角标底边 → 卡片底边」这段带里居中（±2px）',
      `带中点 ${geo.bandMid} / 星中心 ${geo.favMid} / 偏 ${geo.favOffBand}px`);
    // 「往上挪，可以变成角标」的可执行判据：贴住内边距盒的两个边 + 只圆外上角/内下角。
    // 四角全圆 = 浮在卡上的胶囊，两角贴边才是长在卡角上的角标 —— 这条快照区分不了
    // （它只记四个 radius 的值，不记「这个组合意味着贴边」）。
    ok(geo.chipInset.top === 0 && geo.chipInset.right === 0,
      '「直播」贴住卡片右上角（不浮在卡内）',
      `top+${geo.chipInset.top} right+${geo.chipInset.right}`);
    ok(geo.radius.tr !== '0px' && geo.radius.br === '0px' && geo.radius.tl === '0px',
      '角标只圆外上角，另两角贴边（角标形状而非胶囊）',
      `tl/tr/br/bl = ${geo.radius.tl} / ${geo.radius.tr} / ${geo.radius.br} / ${geo.radius.bl}`);
    const cardR = parseFloat(geo.cardRadius);
    ok(cardR - parseFloat(geo.radius.tr) <= 1.5,
      '外上圆角跟着卡片内圆角走（不戳出卡片轮廓）',
      `卡片 ${geo.cardRadius} vs 角标 ${geo.radius.tr}`);
    // 「收藏图标变小一点」：图形 ≤14（原 16），且容器仍比图形大（留误触缓冲，别贴边）
    ok(geo.favSvg <= 14 && geo.favBox > geo.favSvg,
      '收藏星变小且容器留出误触缓冲',
      `图形 ${geo.favSvg} / 容器 ${geo.favBox}`);
  }

  // ---------- 2b. 紧凑密度下再量一次居中 ----------
  // 2b. 紧凑密度下再量一次居中。角标也跟着 19 → 16。只量宽松那一档，
  // 「写死 top:19 的居中规则」在紧凑档会偏 —— 那才是这条断言存在的理由。
  // ⚠️ 卡高**不是**固定 53/45：它由内容撑开，不同机器字体度量不同，实测本机 53/45、
  // CI runner 60/50。所以下面只比「相对宽松档更矮」，不比绝对值。
  const geoC = await page.evaluate(async () => {
    document.body.classList.add('compact');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const card = document.querySelector('#list .chan');
    const chip = card.querySelector('.live-chip');
    const fav = card.querySelector('.fav');
    const c = card.getBoundingClientRect();
    const p = chip.getBoundingClientRect();
    const f = fav.getBoundingClientRect();
    document.body.classList.remove('compact');
    const bandMid = (p.bottom - c.top + c.height) / 2;
    return {
      cardH: Math.round(c.height),
      off: Math.round((f.top + f.height / 2 - c.top) - bandMid),
    };
  });
  // 判据是「比宽松档更矮」而不是「< 50」：绝对值不可移植。这张卡的高度不是写死的
  // px，是 flex 撑出来的 —— 换一台机器（字体度量不同、文本变宽）宽松档就是 60 而非 53，
  // 紧凑档跟着变成 50，「< 50」这条在 CI 上必红而布局其实完全正确（2026-12-12 首次进 CI
  // 就这么假红了一次）。要守的不变式只有两个：紧凑档确实更矮（否则这条断言退化成上一档
  // 的重复）、以及星仍然居中。
  ok(geoC.cardH < geo.cardH && geo.cardH - geoC.cardH >= 3 && Math.abs(geoC.off) <= 2,
    '紧凑密度下卡片变矮且收藏星仍然居中',
    `卡片高 ${geo.cardH} → ${geoC.cardH} / 偏 ${geoC.off}px`);

  // ---------- 3. 网格形态：台标要真的显示出来 ----------
  const grid = await page.evaluate(async () => {
    const btn = document.querySelector('#catView .vbtn:last-child');
    btn.click();
    // 同上：切形态也是异步重绘，不等两帧量到的还是列表形态的 48x32
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const img = document.querySelector('#list .chan img');
    const cs = getComputedStyle(img);
    const b = img.getBoundingClientRect();
    const nm = document.querySelector('#list .chan .nm');
    return {
      display: cs.display,
      w: Math.round(b.width), h: Math.round(b.height),
      nmSize: getComputedStyle(nm).fontSize,
      nmW: Math.round(nm.getBoundingClientRect().width),
    };
  });
  ok(grid.display !== 'none', '网格形态：台标 display 不是 none', grid.display);
  ok(grid.w > 0 && grid.h > 0, '网格形态：台标有实际尺寸', `${grid.w}x${grid.h}`);
  ok(grid.nmW >= 60, '网格形态：加了台标后台名仍有可读宽度', `${grid.nmW}px @${grid.nmSize}`);

  // ---------- 4. 计数字号（用户要求放大几个字号） ----------
  const cnt = await page.evaluate(() => getComputedStyle(document.getElementById('count')).fontSize);
  ok(parseFloat(cnt) >= 13, '页脚「显示 x/y 个频道」字号 ≥13', cnt);

  // ---------- 5. 「分类」标题已删但锚点还在 ----------
  const title = await page.evaluate(() => {
    const el = document.getElementById('catTitle');
    if (!el) return { exists: false };
    const b = el.getBoundingClientRect();
    return { exists: true, text: el.textContent.trim(), h: Math.round(b.height), display: getComputedStyle(el).display };
  });
  ok(title.exists === true, '#catTitle 锚点仍在（20-pwa-boot 要按 id 取）', 'exists');
  ok(title.text === '', '「分类」文字已删', JSON.stringify(title.text));
  ok(title.h === 0, '分类标题不占高度', `h=${title.h}`);

  // ---------- 6. 频道行头：字号；宽松/紧凑入口已删（2026-12-12 十四改）----------
  // 用户要求「去掉宽松和紧凑列表图标」。行头右侧那组按钮删了，**能力没删**：
  // settings.density 与 body.compact 那套行高规则都在，入口只剩设置 → 外观。
  // 所以这里守两件相反的事：① 那两个按钮确实不存在（没删干净会红）
  // ② 密度仍能经 saveSettings 生效（连能力一起删了也会红）。
  const dens = await page.evaluate(async () => {
    // ⚠️ 第 3 节把视图切成网格后没有切回来，这里必须先回列表 ——
    // 网格卡高 79/81，且网格的字号/行距不走 .compact 那一套，直接量会得到假绿/假红。
    document.querySelector('#catView .vbtn:first-child').click();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const head = document.querySelector('.rail-title-sub');
    const ht = document.querySelector('.rail-head-title');
    const cardH = () => Math.round(document.querySelector('#list .chan').getBoundingClientRect().height);
    const wait2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const base = cardH();
    saveSettings({ density: 'compact' });
    await wait2();
    const compact = cardH();
    saveSettings({ density: 'normal' });
    await wait2();
    const back = cardH();
    return {
      headGone: !head,
      htSize: ht ? getComputedStyle(ht).fontSize : '',
      htText: ht ? ht.textContent.trim() : '',
      dbtn: document.querySelectorAll('.dbtn').length,
      drow: document.querySelectorAll('.density-row').length,
      base, compact, back,
    };
  });
  /* 2026-12-17 用户定（3）：源更新按钮和左边「频道」行头一起删了；
     2026-12-17 晚 选型 13：「频道库」三字换成字标「小丑鱼·Nemo」+ 下方版本胶囊。 */
  ok(dens.headGone, '「频道」行头与源更新按钮已删（.rail-title-sub 不存在）', String(dens.headGone));
  ok(/小丑鱼.*Nemo.*v\d+\.\d+\.\d+/.test(dens.htText) && parseFloat(dens.htSize) >= 13,
    '头顶字标是「小丑鱼·Nemo」+ 版本胶囊（取代「频道库」），字号 ≥13',
    `${dens.htText} @${dens.htSize}`);
  ok(dens.dbtn === 0 && dens.drow === 0, '行头不再有宽松/紧凑按钮（十四改删除）',
    `dbtn ${dens.dbtn} / density-row ${dens.drow}`);
  ok(dens.compact < dens.base && dens.back === dens.base,
    '密度仍可经 saveSettings 生效且可还原（入口只剩设置→外观）',
    `${dens.base} → ${dens.compact} → ${dens.back}`);

  ok(errors.length === 0, 'pageerror 为 0', errors.length || '0');
  await browser.close();
  console.log(fail ? 'CHAN-CARD: FAIL' : 'CHAN-CARD: OK');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('CHAN-CARD: FAIL', e); process.exit(1); });
