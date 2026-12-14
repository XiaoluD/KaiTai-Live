// 更新进度对话框闸门（2026-12-12 二十改，C 版「步骤式」）
//
// 守三件事：
//   1) **阶段映射是对的**：原生四段回调（download 有比例 / download 无总长 / unzip / swap）
//      落到三步条上分别是哪一步、百分比该不该继续当进度用。这层映射错了，界面上就是
//      「解压阶段还挂着 42%」——比没有进度更糟，因为它看起来像停住了。
//   2) **约束没被放宽**：不放「取消」（Updater.swift 没有中止入口）、失败必须弹出来
//      （只飘 4 秒 toast，人不在屏幕前就彻底错过）。
//   3) **两个进度入口不同时出现**：对话框在时顶栏那条 2px 必须收着，否则两个数字打架。
//
// 用法: node tools/smoke/update-dialog.js [baseURL]   （默认 http://127.0.0.1:39107）
const { chromium } = require('./pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const ok = (name, cond, got) => {
  if (cond) { pass++; console.log('OK   ' + name); }
  else { fail++; console.log('FAIL ' + name + '  got=' + JSON.stringify(got)); }
};

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));
  // 不能用 networkidle：频道台标是 jsdelivr 上的远程图，一次 60 多张，
  // 网络受限时它们会长时间挂着不给响应 → networkidle 永远不到 → 30s 超时，
  // 而失败信息只说 page.goto 超时，看起来像被测页面坏了（2026-12-13 实测：
  // 9 秒后仍有 60+ 个 image 请求 pending）。这套件其余脚本都用 domcontentloaded。
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await sleep(1500);

  const snap = () => page.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    const d = $('updDlg');
    const strip = $('updStrip');
    const bar = d && d.querySelector('.upd-bar');
    const fill = bar && bar.querySelector('i');
    const rect = d ? d.getBoundingClientRect() : null;
    return {
      hidden: d ? d.hidden : 'MISSING',
      display: d ? getComputedStyle(d).display : 'MISSING',
      stage: d ? d.getAttribute('data-stage') : null,
      title: $('updDlgTitle') ? $('updDlgTitle').textContent : null,
      pct: $('updDlgPct') ? $('updDlgPct').textContent : null,
      meta: $('updDlgMeta') ? $('updDlgMeta').textContent : null,
      note: $('updDlgNote') ? $('updDlgNote').textContent : null,
      steps: d ? [...d.querySelectorAll('[data-upd-step]')].map((el) => ({
        n: el.getAttribute('data-upd-step'),
        done: el.classList.contains('done'),
        cur: el.classList.contains('cur'),
      })) : null,
      bg: $('updDlgBg') ? !$('updDlgBg').hidden : null,
      retry: $('updDlgRetry') ? !$('updDlgRetry').hidden : null,
      close: $('updDlgClose') ? !$('updDlgClose').hidden : null,
      barDisplay: bar ? getComputedStyle(bar).display : null,
      barAnim: fill ? getComputedStyle(fill).animationName : null,
      fillW: fill ? fill.style.width : null,
      stripHidden: strip ? strip.hidden : null,
      rect: rect ? [Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height)] : null,
      btnTexts: d ? [...d.querySelectorAll('button')].map((b) => b.textContent.trim()) : null,
    };
  });

  // ---- 0) 启动态：不显示、无「取消」 ----
  let s = await snap();
  ok('启动态对话框不显示（display:none）', s.hidden === true && s.display === 'none',
    [s.hidden, s.display]);
  ok('没有任何「取消 / 中止」按钮（原生没有中止入口）',
    s.btnTexts && !s.btnTexts.some((t) => /取消|中止|停止/.test(t)), s.btnTexts);

  // ---- 1) 下载中 42% ----
  await page.evaluate(() => window.__upd('download', 44 * 1048576, 104 * 1048576));
  s = await snap();
  ok('显示出来且 data-stage=download', s.hidden === false && s.stage === 'download',
    [s.hidden, s.stage]);
  ok('标题「正在下载更新」', s.title === '正在下载更新', s.title);
  ok('42% + 明细带总量与速度位', s.pct === '42%' && /44\.0 MB \/ 104\.0 MB/.test(s.meta),
    [s.pct, s.meta]);
  ok('步骤：检查 done / 下载 cur / 安装未开始',
    s.steps[0].done && s.steps[1].cur && !s.steps[2].done, s.steps);
  ok('条宽 42%', s.fillW === '42%', s.fillW);
  ok('只有「在后台继续」，没有关窗键', s.bg === true && s.retry === false && s.close === false,
    [s.bg, s.retry, s.close]);
  ok('对话框在时顶栏条收着（不留两个进度）', s.stripHidden === true, s.stripHidden);

  // ---- 2) 几何：居中、不遮满屏 ----
  const [x, y, w, h] = s.rect;
  ok('宽度 420', w === 420, w);
  ok('水平居中（左右余量差 ≤2）', Math.abs(x - (1440 - x - w)) <= 2, [x, 1440 - x - w]);
  ok('不遮满屏（面积 < 视口 60%）', (w * h) / (1440 * 900) < 0.6, [w, h]);

  // ---- 3) 无总长：不装出百分比，条切成流动高光 ----
  await page.evaluate(() => window.__upd('download', 3 * 1048576, -1));
  s = await snap();
  ok('data-stage=unknown', s.stage === 'unknown', s.stage);
  ok('百分比显示「—」而不是 0%', s.pct === '—', s.pct);
  ok('说明写清「没给文件总长」', /没给文件总长/.test(s.note || ''), s.note);
  ok('条在跑不确定动画（不是静止的 0%）', s.barAnim && s.barAnim !== 'none', s.barAnim);

  // ---- 4) 解压：切到「安装」步，百分比不再当进度 ----
  await page.evaluate(() => window.__upd('unzip', 0, -1));
  s = await snap();
  ok('data-stage=unzip', s.stage === 'unzip', s.stage);
  ok('标题「正在解压…」', s.title === '正在解压…', s.title);
  ok('步骤：前两步 done / 安装 cur', s.steps[0].done && s.steps[1].done && s.steps[2].cur, s.steps);
  ok('说明写清「没有细分进度」', /没有细分进度/.test(s.note || ''), s.note);
  const grey = await page.evaluate(() => {
    const el = document.getElementById('updDlgPct');
    const cs = getComputedStyle(el);
    return cs.color;
  });
  const inkDim = await page.evaluate(() => {
    const d = document.getElementById('updDlg');
    const sp = document.createElement('span');
    sp.style.color = 'var(--color-ink-3)';
    sp.style.display = 'none';
    d.appendChild(sp);
    const c = getComputedStyle(sp).color;
    sp.remove();
    return c;
  });
  ok('解压时百分比降成次级色（不再扮演进度）', grey === inkDim, [grey, inkDim]);

  // ---- 5) 替换重启：三步全绿，没有「当前」 ----
  await page.evaluate(() => window.__upd('swap', 0, -1));
  s = await snap();
  ok('data-stage=swap + 标题「即将重启…」', s.stage === 'swap' && s.title === '即将重启…',
    [s.stage, s.title]);
  ok('三步全 done、没有 cur', s.steps.every((x) => x.done) && s.steps.every((x) => !x.cur),
    s.steps);

  // ---- 6) 失败：必须弹出来、给原因、给重试/关闭 ----
  await page.evaluate(() => window.__updErr('下载超时'));
  await sleep(120);
  s = await snap();
  ok('失败也弹出来（收起过/已隐藏都要弹）', s.hidden === false && s.stage === 'error',
    [s.hidden, s.stage]);
  ok('标题「更新失败」+ 原因进明细', s.title === '更新失败' && s.meta === '下载超时',
    [s.title, s.meta]);
  ok('说明交代「重试会重新下载」', /重新下载/.test(s.note || ''), s.note);
  ok('失败态：重试 + 关闭，撤掉「后台继续」',
    s.retry === true && s.close === true && s.bg === false, [s.retry, s.close, s.bg]);
  ok('失败态不画进度条（没有进度可言）', s.barDisplay === 'none', s.barDisplay);

  // ---- 7) 关闭：对话框与顶栏条都不留 ----
  await page.click('#updDlgClose');
  await sleep(120);
  s = await snap();
  ok('点「关闭」后两处都收起', s.hidden === true && s.stripHidden === true,
    [s.hidden, s.stripHidden]);

  // ---- 8) 收起：顶栏条接手 ----
  await page.evaluate(() => window.__upd('download', 52 * 1048576, 104 * 1048576));
  await page.click('#updDlgBg');
  await sleep(120);
  s = await snap();
  ok('「在后台继续」→ 对话框收起 + 顶栏条出现',
    s.hidden === true && s.stripHidden === false, [s.hidden, s.stripHidden]);

  ok('pageerror 为 0', errors.length === 0, errors.slice(0, 2));

  await browser.close();
  console.log('\nUPDATE-DIALOG: ' + (fail ? 'FAIL' : 'OK') + `（${pass} OK / ${fail} FAIL）`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('UPDATE-DIALOG: 脚本自身出错', e); process.exit(2); });
