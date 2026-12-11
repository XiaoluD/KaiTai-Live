// 侧栏迁移冒烟（B 版 P2，2026-12-09）：分类行 + 频道卡片归 Vue 之后，这一面的契约必须还成立。
// 用法: node tools/smoke/sidebar.js [baseURL]
//
// 判定口径一律「DOM 与模型一致」，不写死 30/61 这类数字——条数随源变化，
// 写死只会在换源那天变成假红。要钉住的是「Vue 画出来的和旧模块算出来的是同一份」。
const { chromium } = require('./pw-launch.js');
const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let fail = 0;
const ok = (cond, label, extra) => {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) fail = 1;
};
const skip = (label, why) => console.log(`SKIP ${label} — ${why}`);

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--no-first-run'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => {
    try { document.cookie = 'kaitai-auth-ok=ok; path=/'; } catch (_) { /* 隐私模式：下面会如实失败 */ }
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await sleep(1800);

  /* ---- 1. 分类区：快捷图标 + 下拉选项 与 railModel() 完全一致 ----
     2026-12-11 分类区从「7 行竖列表」改成「2 个图标 + 下拉」，判据跟着换但不放松：
     railModel() 仍是扁平的全量序列，模型里带 ico 的是快捷图标、不带的是下拉选项，
     两边各自逐项对齐、且合起来等于全长 —— 少渲染一段就当场红。 */
  const rail = await page.evaluate(() => {
    const m = railModel();
    /* :not([data-guide]) —— 2026-12-12 起 quick-row 第三个是「节目指南」按钮，它不在
       railModel 里（混进去会让下拉多一个假分类），而且没有 .qn 条数（节目指南不是分类，
       没有条数可言）。不排除它会先在 querySelector('.qn') 上抛 null，整个冒烟直接崩。 */
    const q = [...document.querySelectorAll('.quick-row .qbtn:not([data-guide])')];
    const opts = [...document.querySelectorAll('#catSel option')];
    return {
      modelQuick: m.filter((x) => x.ico).map((x) => x.label + '#' + x.n),
      modelCats: m.filter((x) => !x.ico).map((x) => x.label + ' · ' + x.n),
      domQuick: q.map((b) => b.getAttribute('aria-label') + '#' + b.querySelector('.qn').textContent),
      // 下拉里「收藏/最近观看」这两项只在它们正被选中时临时出现（见 Sidebar.vue 的 selVal），
      // 平时不列 —— 所以比对真实分类项时要先把临时项摘出去，另立一条断言单看它。
      domCats: opts.filter((o) => !o.dataset.quick).map((o) => o.textContent),
      tempQuick: opts.filter((o) => o.dataset.quick).map((o) => o.textContent),
      selVal: document.getElementById('catSel').value,
      onQuick: q.filter((b) => b.classList.contains('on')).length,
      onOpt: opts.filter((o) => o.selected && !o.dataset.quick).length,
      activeCat: state.activeCat,
    };
  });
  ok(JSON.stringify(rail.domQuick) === JSON.stringify(rail.modelQuick),
    '快捷图标（可访问名 + 计数）与 railModel() 里的快捷项一致',
    `${rail.domQuick.length} 个 · ${rail.domQuick.join(' / ')}`);
  ok(JSON.stringify(rail.domCats) === JSON.stringify(rail.modelCats),
    '下拉选项（标签 · 计数）与 railModel() 里的分类项一致',
    `${rail.domCats.length} 项 · ${rail.domCats.slice(0, 3).join(' / ')}…`);
  ok(rail.onQuick + rail.onOpt === 1, '恰好一个分类处于选中态（图标或下拉二选一）',
    `图标 ${rail.onQuick} + 选项 ${rail.onOpt}`);
  ok(rail.tempQuick.length === rail.onQuick,
    '快捷项正被选中时下拉才临时列出它（平时下拉里没有收藏/最近观看）',
    `临时项 ${rail.tempQuick.length} 个`);
  ok(rail.selVal === rail.activeCat, '下拉当前值 = state.activeCat', `${rail.selVal} / ${rail.activeCat}`);

  /* ---- 2. 首屏卡片数与计数行 ---- */
  const first = await page.evaluate(() => ({
    dom: document.querySelectorAll('#list .chan').length,
    model: listModel(document.getElementById('q').value).rows.length,
    countText: document.getElementById('count').textContent,
    modelCount: listModel(document.getElementById('q').value).countText,
    visibleRows: state.visibleRows.length,
  }));
  ok(first.dom === first.model && first.dom > 0, '首屏卡片数 = listModel() 行数', `${first.dom} 张`);
  ok(first.countText === first.modelCount, '计数行文案与模型一致', first.countText);
  ok(first.visibleRows === first.dom, 'state.visibleRows 与 DOM 同序同量', `${first.visibleRows} 行`);

  /* ---- 3. visibleRows 顺序真的对得上（第 5 条之前逐条比名字） ---- */
  const order = await page.evaluate(() => {
    const dom = [...document.querySelectorAll('#list .chan')].slice(0, 5).map((b) => b.querySelector('.nm').textContent);
    const rows = (state.visibleRows || []).slice(0, 5).map((r) => r.ch.name);
    return { dom, rows };
  });
  ok(JSON.stringify(order.dom) === JSON.stringify(order.rows), '卡片顺序 = state.visibleRows 顺序（台号/键盘依赖）', order.dom.slice(0, 3).join('/'));

  /* ---- 4. 搜索：卡片与计数一起变，清空还原 ---- */
  const node = await page.evaluate(() => document.querySelectorAll('#list .chan')[0].querySelector('.nm').textContent);
  const q = node.replace(/[0-9].*$/, '') || node.slice(0, 2);
  await page.evaluate((v) => {
    const el = document.getElementById('q');
    el.value = v; el.dispatchEvent(new Event('input', { bubbles: true }));
  }, q);
  await sleep(600);
  const searched = await page.evaluate(() => ({
    dom: document.querySelectorAll('#list .chan').length,
    model: listModel(document.getElementById('q').value).rows.length,
    countText: document.getElementById('count').textContent,
  }));
  ok(searched.dom === searched.model && searched.dom < first.dom,
    `搜索「${q}」后卡片数与模型一致且收敛`, `${first.dom} → ${searched.dom}`);
  ok(/^显示 \d+ \/ \d+ 个频道$/.test(searched.countText), '计数行仍是「显示 x / y 个频道」口径', searched.countText);

  await page.evaluate(() => {
    const el = document.getElementById('q');
    el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(500);
  const cleared = await page.evaluate(() => document.querySelectorAll('#list .chan').length);
  ok(cleared === first.dom, '清空搜索后卡片数还原', `${cleared}`);

  /* ---- 5. 无匹配时的空态文案 ---- */
  await page.evaluate(() => {
    const el = document.getElementById('q');
    el.value = 'zzzz没有这个台'; el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(500);
  const empty = await page.evaluate(() => ({
    dom: document.querySelectorAll('#list .chan').length,
    text: document.getElementById('count').textContent,
  }));
  ok(empty.dom === 0 && empty.text.indexOf('没有匹配') === 0, '无匹配 → 卡片清空 + 文案说清原因', empty.text);
  await page.evaluate(() => {
    const el = document.getElementById('q');
    el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(400);

  /* ---- 6. 收藏：点星 → 状态/计数/星形一起变，再点还原 ---- */
  const favN = "document.querySelector('.quick-row .qbtn .qn').textContent";
  const favBefore = await page.evaluate(`(() => ({ favs: state.favs.length, n: ${favN} }))()`);
  await page.evaluate(() => document.querySelectorAll('#list .chan')[2].querySelector('.fav').click());
  await sleep(400);
  const favAfter = await page.evaluate(`(() => ({
    favs: state.favs.length,
    n: ${favN},
    // 2026-12-11：星标从字符 ★/☆ 换成 SVG，判据从"文字等于 ★"改成"fill 被切成 currentColor"
    starFilled: !!document.querySelectorAll('#list .chan')[2].querySelector('.fav svg[fill="currentColor"]'),
    modelFav: listModel(document.getElementById('q').value).rows[2].fav,
  }))()`);
  ok(favAfter.favs === favBefore.favs + 1 && favAfter.n === String(Number(favBefore.n) + 1),
    '点星标 → 收藏 +1 且「收藏」分组计数 +1', `${favBefore.favs} → ${favAfter.favs}`);
  ok(favAfter.starFilled && favAfter.modelFav === true, '星形变实心（fill 切 currentColor），模型同步为已收藏');
  await page.evaluate(() => document.querySelectorAll('#list .chan')[2].querySelector('.fav').click());
  await sleep(400);
  const favBack = await page.evaluate(`(() => ({ favs: state.favs.length, n: ${favN} }))()`);
  ok(favBack.favs === favBefore.favs && favBack.n === favBefore.n, '再点一次还原（收藏与计数都回去）');

  /* ---- 7. 播放：点卡片起播 + 该卡片高亮（A 版这里本来是坏的，见 .changes 说明） ---- */
  const target = await page.evaluate(() => {
    const b = document.querySelectorAll('#list .chan')[1];
    const name = b.querySelector('.nm').textContent;
    b.click();
    return name;
  });
  await sleep(1500);
  const playing = await page.evaluate(() => ({
    current: state.current && state.current.name,
    onCount: document.querySelectorAll('#list .chan.on').length,
    onName: document.querySelector('#list .chan.on .nm') && document.querySelector('#list .chan.on .nm').textContent,
  }));
  ok(playing.current === target, '点卡片 → state.current 切到该频道', `${playing.current}`);
  ok(playing.onCount === 1 && playing.onName === target, '正在播的卡片有且只有一个高亮（.on）', `${playing.onCount} 个`);

  /* ---- 8. 键盘换台：↑↓ 走 state.visibleRows ---- */
  const beforeKey = await page.evaluate(() => state.current && state.current.name);
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  await sleep(1200);
  const afterKey = await page.evaluate(() => ({ name: state.current && state.current.name, on: document.querySelectorAll('#list .chan.on').length }));
  ok(afterKey.name && afterKey.name !== beforeKey, '↓ 键换台（读的仍是 state.visibleRows）', `${beforeKey} → ${afterKey.name}`);
  ok(afterKey.on === 1, '换台后高亮跟着走，不残留', `${afterKey.on} 个`);

  /* ---- 9. 分类切换：选下拉 → activeCat/卡片/选中态一起变 ---- */
  const catSwitch = await page.evaluate(async () => {
    const sel = document.getElementById('catSel');
    const opts = [...sel.options];
    const target = opts.find((o) => o.value && o.value !== sel.value && o.textContent.indexOf('卫视') === 0) || opts[2];
    sel.value = target.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 300));
    return {
      label: target.value,
      activeCat: state.activeCat,
      dom: document.querySelectorAll('#list .chan').length,
      model: listModel(document.getElementById('q').value).rows.length,
      selVal: document.getElementById('catSel').value,
      onQuick: document.querySelectorAll('.quick-row .qbtn.on').length,
    };
  });
  ok(catSwitch.activeCat === catSwitch.label && catSwitch.selVal === catSwitch.label,
    '选下拉 → activeCat 与下拉当前值一致', catSwitch.label);
  ok(catSwitch.onQuick === 0, '切到真实分类后快捷图标不再高亮', `${catSwitch.onQuick} 个`);
  ok(catSwitch.dom === catSwitch.model, '切分类后卡片数 = 模型行数', `${catSwitch.dom} 张`);

  /* ---- 9b. 快捷图标：点收藏 → 只留收藏的台；再点回到原分类 ---- */
  const quick = await page.evaluate(async () => {
    const tick = () => new Promise((r) => setTimeout(r, 300));
    const before = state.activeCat;
    const q0 = document.querySelector('.quick-row .qbtn');
    q0.click(); await tick();
    const on = { cat: state.activeCat, sel: document.getElementById('catSel').value,
                 dom: document.querySelectorAll('#list .chan').length,
                 onIcon: q0.classList.contains('on'),
                 pressed: q0.getAttribute('aria-pressed'),
                 temp: [...document.querySelectorAll('#catSel option[data-quick]')].map((o) => o.textContent),
                 favs: state.favs.length };
    q0.click(); await tick();
    return { before, on, back: state.activeCat };
  });
  ok(quick.on.cat === '收藏' && quick.on.dom === quick.on.favs && quick.on.onIcon,
    '点收藏图标 → 只列收藏的台，图标高亮', `${quick.on.dom} 张 / 收藏 ${quick.on.favs}`);
  ok(quick.on.sel === '收藏' && quick.on.pressed === 'true' && quick.on.temp.length === 1,
    '下拉跟着显示「收藏」（临时项），aria-pressed 同步', `${quick.on.sel} / ${quick.on.temp.join(',')}`);
  ok(quick.back === quick.before, '再点一次回到原分类（不是跳回全部频道）', `${quick.before} → ${quick.back}`);

  /* ---- 9c. 视图切换：列表 ↔ 网格，列数与形态跟着变，且落进 settings ---- */
  const views = await page.evaluate(async () => {
    const tick = () => new Promise((r) => setTimeout(r, 350));
    const el = document.getElementById('list');
    const btns = [...document.querySelectorAll('#catView .vbtn')];
    const colCount = () => getComputedStyle(el).gridTemplateColumns.split(' ').length;
    btns[1].click(); await tick();
    const grid = {
      cls: el.classList.contains('grid-mode'),
      cols: colCount(),
      chanView: settings.chanView,
      pressed: btns[1].getAttribute('aria-pressed'),
      // 网格形态里台名/分组之外的内容（节目行、「直播」胶囊）不该还占位
      prog: [...document.querySelectorAll('#list .chan .prog')].filter((p) => p.offsetParent !== null).length,
      chip: [...document.querySelectorAll('#list .chan .live-chip')].filter((c) => c.offsetParent !== null).length,
      persisted: (() => {
        for (const k of Object.keys(localStorage)) {
          try { const v = JSON.parse(localStorage.getItem(k)); if (v && v.chanView) return v.chanView; } catch (e) { /* 非 JSON 的键跳过 */ }
        }
        return null;
      })(),
    };
    btns[0].click(); await tick();
    return { grid, list: { cls: el.classList.contains('grid-mode'), cols: getComputedStyle(el).display, chanView: settings.chanView } };
  });
  ok(views.grid.cls && views.grid.cols >= 2, '切网格 → .grid-mode 生效且至少两列', `列数 ${views.grid.cols}`);
  ok(views.grid.chanView === 'grid' && views.grid.persisted === 'grid', '网格形态落进 settings 并持久化', `${views.grid.chanView} / ${views.grid.persisted}`);
  ok(views.grid.pressed === 'true' && views.grid.prog === 0 && views.grid.chip === 0,
    '网格里不显示节目行与「直播」胶囊', `prog ${views.grid.prog} · chip ${views.grid.chip}`);
  ok(!views.list.cls && views.list.chanView === 'list', '切回列表 → 形态与设置都还原', views.list.chanView);

  /* ---- 10. 分类兜底：当前分类消失时自动跳到有内容的那一类 ---- */
  const fallback = await page.evaluate(async () => {
    stateW.activeCat('这个分类不存在');
    renderGroups(); renderList();
    await new Promise((r) => setTimeout(r, 300));
    return { activeCat: state.activeCat, dom: document.querySelectorAll('#list .chan').length };
  });
  ok(fallback.activeCat !== '这个分类不存在' && fallback.dom > 0,
    '分类整类消失时自动兜底到有内容的分类', `→ ${fallback.activeCat} / ${fallback.dom} 张`);

  /* ---- 11. 密度设置仍然生效（compact 只改 CSS，不该被 Vue 打断） ---- */
  const density = await page.evaluate(async () => {
    const w0 = document.querySelector('#list .chan img').getBoundingClientRect().width;
    saveSettings({ density: 'compact' });
    await new Promise((r) => setTimeout(r, 300));
    const w1 = document.querySelector('#list .chan img').getBoundingClientRect().width;
    const cls = document.body.classList.contains('compact');
    saveSettings({ density: 'normal' });
    await new Promise((r) => setTimeout(r, 200));
    const w2 = document.querySelector('#list .chan img').getBoundingClientRect().width;
    return { w0: Math.round(w0), w1: Math.round(w1), w2: Math.round(w2), cls };
  });
  ok(density.cls && density.w1 < density.w0 && density.w2 === density.w0,
    '密度切换生效且可还原（compact 台标 48→40）', `${density.w0}→${density.w1}→${density.w2}`);

  /* ---- 12. 「正在播」进度条（依赖 EPG，没拉到就跳过而不是判失败） ---- */
  const prog = await page.evaluate(() => {
    if (!state.epg) return { skip: 'EPG 未就绪' };
    const withProg = [...document.querySelectorAll('#list .chan .prog')].filter((p) => p.offsetParent !== null);
    if (!withProg.length) return { skip: '当前分类没有节目单命中' };
    const w = withProg[0].querySelector('.prog-fill').getBoundingClientRect().width;
    const total = withProg[0].getBoundingClientRect().width;
    return { n: withProg.length, pct: Math.round((w / total) * 100) };
  });
  if (prog.skip) skip('「正在播」进度条', prog.skip);
  else ok(prog.pct >= 0 && prog.pct <= 100, '「正在播」进度条宽度在 0–100%', `${prog.n} 行 · ${prog.pct}%`);

  ok(errs.length === 0, '无 pageerror', errs.join(' | '));
  await browser.close();
  console.log(fail ? 'SIDEBAR: FAIL' : 'SIDEBAR: OK');
  process.exit(fail);
})();
