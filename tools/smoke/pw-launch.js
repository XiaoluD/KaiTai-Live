// playwright-core 启动助手：自带 bundled chromium 在本机已损坏（Target crashed），
// 统一改用系统 Chrome。所有 smoke 脚本 require 本文件拿 chromium 对象。
// 背景：playwright 自带内核三内核全崩（2026-12-02 实测），系统 Chrome 正常。
// 路径不写死版本号：node 升版后 versions/<ver>/ 目录会变（2026-12-07 踩到
// 22.22.2-6 整个目录消失，冒烟全挂）。这里按候选顺序探测，命中即可。
const fs = require('fs');
const os = require('os');

const CANDIDATES = [
  '/Users/sean/.workbuddy/binaries/node/workspace/node_modules/playwright-core',
  ...(() => {
    const base = '/Users/sean/.workbuddy/binaries/node/versions';
    try {
      return fs.readdirSync(base)
        .map((v) => `${base}/${v}/lib/node_modules/@playwright/cli/node_modules/playwright-core`)
        .sort()
        .reverse();   // 新版本优先
    } catch (e) { return []; }
  })(),
];

const PW = CANDIDATES.find((p) => {
  try { return fs.existsSync(p) && fs.existsSync(`${p}/package.json`); } catch (e) { return false; }
});

if (!PW) {
  console.error('找不到 playwright-core，已试过:\n' + CANDIDATES.join('\n'));
  process.exit(3);
}

const PW_DESC = 'playwright-core via system Chrome (' + PW.replace(os.homedir(), '~') + ')';
module.exports = { chromium: require(PW).chromium, PW_DESC };
