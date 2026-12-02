// playwright-core 启动助手：自带 bundled chromium 在本机已损坏（Target crashed），
// 统一改用系统 Chrome。所有 smoke 脚本 require 本文件拿 chromium 对象。
// 背景：playwright 自带内核三内核全崩（2026-12-02 实测），系统 Chrome 正常。
const PW = '/Users/sean/.workbuddy/binaries/node/versions/22.22.2-6/lib/node_modules/@playwright/cli/node_modules/playwright-core';
const PW_DESC = 'playwright-core@1.66-alpha via system Chrome';
module.exports = { chromium: require(PW).chromium, PW_DESC };
