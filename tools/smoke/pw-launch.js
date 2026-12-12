// 冒烟脚本的启动助手：定位 playwright-core 与 Chrome 可执行文件，两者都按序探测。
//
// 历史（2026-12-12 重写）：本文件原先只认本机两处 WorkBuddy 自带的 playwright-core，
// 而 Chrome 路径由 20 个脚本各自写死成 /Applications/Google Chrome.app/...，另有 7 个
// 脚本跨工程 require 了旧目录 /Users/sean/WorkBuddy/2026-11-20-.../pw-launch.js。
// 结果是「三层闸门」的第二层只有原作者这一台机器能跑：换机器、上 CI、删掉旧工程，
// 全都报「找不到 playwright-core」或「ENOENT Chrome」。现在改为：
//
//   playwright-core：KAITAI_PW_CORE → 仓库 node_modules → 全局 npm root → 本机历史位置
//   Chrome        ：KAITAI_CHROME → 平台默认安装位置（mac/linux/win）
//
// 探到哪一个都往 stderr 打一行，冒烟日志里能直接看出「这次用的是谁的内核」——
// 排查「CI 上绿、本机红」时这是第一条要看的信息。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

const HERE = __dirname;
const ROOT = path.resolve(HERE, '../..');

const exists = (p) => {
  try { return !!p && fs.existsSync(p); } catch (e) { return false; }
};

// ---------- playwright-core ----------
function pwCandidates() {
  const list = [];
  if (process.env.KAITAI_PW_CORE) list.push(process.env.KAITAI_PW_CORE);
  // 仓库自带依赖是首选（版本可随仓库锁定，CI 上 npm i 后必然命中）
  list.push(path.join(ROOT, 'node_modules/playwright-core'));
  list.push(path.join(process.cwd(), 'node_modules/playwright-core'));
  // 全局安装（npm i -g playwright-core / @playwright/test 都会带这个包）
  try {
    const g = execSync('npm root -g', {
      encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (g) {
      list.push(path.join(g, 'playwright-core'));
      list.push(path.join(g, '@playwright/cli/node_modules/playwright-core'));
      list.push(path.join(g, '@playwright/test/node_modules/playwright-core'));
    }
  } catch (e) { /* 没有 npm 就跳过这条来源 */ }
  // 本机历史位置（WorkBuddy 自带 node）作为最后兜底。保留它是为了让老机器在
  // 没跑过 npm i 的情况下也能继续用；新环境应当走前两条。
  const base = path.join(os.homedir(), '.workbuddy/binaries/node');
  list.push(path.join(base, 'workspace/node_modules/playwright-core'));
  try {
    for (const v of fs.readdirSync(path.join(base, 'versions')).sort().reverse()) {
      list.push(path.join(base, 'versions', v, 'lib/node_modules/@playwright/cli/node_modules/playwright-core'));
    }
  } catch (e) { /* 没有就跳过 */ }
  return list;
}

const PW = pwCandidates().find((p) => exists(p) && exists(path.join(p, 'package.json')));

if (!PW) {
  console.error('找不到 playwright-core。按以下顺序试过：\n  ' + pwCandidates().join('\n  '));
  console.error('修法（任选其一）：\n'
    + '  · 在仓库根目录 npm i -D playwright-core\n'
    + '  · npm i -g playwright-core\n'
    + '  · 设 KAITAI_PW_CORE=/绝对路径/to/playwright-core');
  process.exit(3);
}

// ---------- Chrome ----------
// 为什么优先系统 Chrome 而不是 playwright 自带的 chromium：自带内核在本机三内核
// 全崩（Target crashed，2026-12-02 实测），系统 Chrome 正常。CI 上没有系统 Chrome
// 时会回落到自带内核（playwright install chromium 提供）。
function chromeCandidates() {
  const list = [];
  if (process.env.KAITAI_CHROME) list.push(process.env.KAITAI_CHROME);
  if (process.platform === 'darwin') {
    list.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
  } else if (process.platform === 'win32') {
    list.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    );
  } else {
    list.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    );
  }
  return list;
}

const CHROME = chromeCandidates().find(exists) || '';

if (!CHROME) {
  console.error('[pw-launch] 没找到系统 Chrome，将回落到 playwright 自带 chromium'
    + '（本机实测自带内核对 WebKit 媒体栈不稳，CI 上可接受）。'
    + '要指定内核：设 KAITAI_CHROME=/path/to/chrome');
}

const PW_DESC = 'playwright-core via system Chrome ('
  + PW.replace(os.homedir(), '~') + ' / '
  + (CHROME ? CHROME.replace(os.homedir(), '~') : 'bundled chromium') + ')';

module.exports = {
  chromium: require(PW).chromium,
  // 只有 watch-meeting-visual.js 用它（BROWSER=webkit 分支）；WebKit 必须走
  // playwright 自己的内核，没有"系统 WebKit"这种回落，所以这里不给可执行文件路径。
  webkit: require(PW).webkit,
  // 显式传 undefined 时 playwright 走自带内核，正好是"没系统 Chrome"想要的回落行为
  executablePath: CHROME || undefined,
  PW_DESC,
};
