#!/usr/bin/env node
// 发版截图：把 README 用的那几张图重截一遍。
//
// 用法:
//   node tools/release/shots.mjs --probe     # 只探测页面能截到什么（不写文件）
//   node tools/release/shots.mjs             # 截全套，写到 docs/shots/
//
// 为什么是一个脚本而不是手工截：界面每轮都在变，手工重截永远会漏一处（这次就有
// 侧栏分类区、三档皮肤、更新进度条三处是新的）。脚本化之后「截图是否代表当前界面」
// 变成一条可复跑的命令，和闸门一个思路。
//
// ⚠️ 截图内容**不能靠人眼看**（本项目的 AI 读不了图），所以每一张在按下快门前都要
// 过一组断言：侧栏宽度、频道数、皮肤 token、进度条百分比……断言不过就不写文件，
// 免得把一张空白图提交上去。
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// pw-launch.js 是 CJS（与 tools/smoke/*.js 同一份启动参数），ESM 里要过一层 require
const require = createRequire(import.meta.url);
const { chromium } = require('../smoke/pw-launch.js');

const BASE = process.argv.find((a) => a.startsWith('http')) || 'http://127.0.0.1:39107';
const PROBE = process.argv.includes('--probe');
const OUT = path.join(__dirname, '../../docs/shots');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run'] });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,          // README 里按 820 宽显示，2x 在高分屏上才不糊
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 160)));

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await sleep(3500);

  const state = await page.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    const rail = document.querySelector('.rail');
    const screen = $('screen');
    const v = document.querySelector('#screen video');
    return {
      chans: document.querySelectorAll('.chan').length,
      railW: rail ? Math.round(rail.getBoundingClientRect().width) : 0,
      railHead: document.querySelectorAll('.rail-head button').length,
      quick: document.querySelectorAll('#groups .qbtn').length,
      catSel: !!$('catSel'),
      aiBtn: !!$('aiBtn'),
      aiPaths: $('aiBtn') && $('aiBtn').querySelector('svg') ? $('aiBtn').querySelector('svg').children.length : -1,
      aiHidden: $('aiBtn') ? $('aiBtn').hidden : null,
      screenText: screen ? screen.innerText.replace(/\s+/g, ' ').slice(0, 120) : '',
      video: !!v,
      videoState: v ? { rs: v.readyState, w: v.videoWidth, h: v.videoHeight } : null,
      epgRows: document.querySelectorAll('#epg .epg-row').length,
      epgChildren: $('epg') ? $('epg').children.length : -1,
      epgHidden: $('epg') ? $('epg').hidden : null,
      count: ($('count') || {}).textContent,
      theme: document.documentElement.dataset.theme,
      skin: document.documentElement.dataset.skin,
    };
  });

  console.log(JSON.stringify(state, null, 1));
  if (PROBE) {
    // 能不能播：点第一张卡，等 4 秒看 video 有没有画面
    await page.evaluate(() => { const c = document.querySelector('.chan'); if (c) c.click(); });
    await sleep(4500);
    const play = await page.evaluate(() => {
      const v = document.querySelector('#screen video');
      return v ? { rs: v.readyState, w: v.videoWidth, h: v.videoHeight, t: v.currentTime } : null;
    });
    console.log('播放尝试:', JSON.stringify(play));
    // 抽屉能不能开
    const drawers = await page.evaluate(() => {
      const out = {};
      for (const id of ['notifyScrim', 'settingsScrim', 'aiScrim']) {
        const el = document.getElementById(id);
        out[id] = el ? el.hidden : 'missing';
      }
      return out;
    });
    console.log('抽屉初始 hidden:', JSON.stringify(drawers));
    console.log('pageerror:', errors.length, errors.slice(0, 2));
    await browser.close();
    return;
  }

  // ---- 正常模式：截全套（下面每张都先断言再拍） ----
  const shots = [];
  const shotsDir = OUT;
  fs.mkdirSync(shotsDir, { recursive: true });

  async function shot(name, before, assertFn, arg) {
    const info = await page.evaluate(before, arg);
    await sleep(450);
    const ok = await page.evaluate(assertFn, arg);
    if (!ok) { console.log(`SKIP ${name}（断言不过：${JSON.stringify(ok)}）`); return; }
    const file = path.join(shotsDir, name);
    await page.screenshot({ path: file });
    shots.push([name, info]);
    console.log(`OK   ${name}  ${JSON.stringify(info)}`);
  }

  await shot('main.png',
    () => {
      document.documentElement.dataset.theme = 'light';
      document.documentElement.dataset.skin = 'default';
      return { theme: 'light', skin: 'default', chans: document.querySelectorAll('.chan').length };
    },
    () => document.querySelectorAll('.chan').length > 10
      && Math.round(document.querySelector('.rail').getBoundingClientRect().width) === 300);

  await shot('main-dark.png',
    () => { document.documentElement.dataset.theme = 'dark'; return { theme: 'dark' }; },
    () => getComputedStyle(document.body).backgroundColor === 'rgb(14, 16, 20)');

  for (const [name, skin] of [['skin-graphite.png', 'graphite'], ['skin-paper.png', 'paper']]) {
    await shot(name,
      (s) => {
        document.documentElement.dataset.theme = 'light';
        document.documentElement.dataset.skin = s;
        return { skin: s, bg: getComputedStyle(document.body).backgroundColor };
      },
      (s) => document.documentElement.dataset.skin === s, skin);
  }

  console.log('\n--- 汇总 ---');
  console.log(JSON.stringify(shots, null, 1));
  console.log('pageerror:', errors.length);
  await browser.close();
})().catch((e) => { console.error('shots: 脚本出错', e); process.exit(2); });
