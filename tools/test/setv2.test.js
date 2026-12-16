'use strict';
/* SET-V2 纯逻辑单测（2026-12-16，对应 SET-V2 测试计划 L1）
 *
 * 只测能脱离真 DOM 的部分：出厂默认表 SETTINGS_DEFAULTS 的完整性（「每项可恢复默认」
 * 的落点就是它）与改动判定的口径（逐项 ↺ / 全部恢复 / 「已改动 N 项」都靠
 * settings[k] !== SETTINGS_DEFAULTS[k]）。搜索、折叠、双确认等交互由
 * proto/verify-setv2.js（L5）与 proto/verify-setview.js 覆盖。 */
const { test } = require('node:test');
const assert = require('node:assert');
const { load } = require('./harness');

test('SV2-01 SETTINGS_DEFAULTS 冻结，且与默认设置初值逐键一致', () => {
  const { evalIn } = load();
  const out = JSON.parse(evalIn(`(() => {
    const keys = Object.keys(SETTINGS_DEFAULTS);
    const diff = keys.filter((k) => String(settings[k]) !== String(SETTINGS_DEFAULTS[k]));
    return JSON.stringify({
      frozen: Object.isFrozen(SETTINGS_DEFAULTS),
      keys: keys.length,
      nameSort: SETTINGS_DEFAULTS.nameSort,
      diff,
    });
  })()`));
  assert.strictEqual(out.frozen, true, 'SETTINGS_DEFAULTS 必须 Object.freeze（不能被运行时改掉）');
  assert.ok(out.keys >= 18, '默认表不应少于 18 个键，实为 ' + out.keys);
  assert.strictEqual(out.nameSort, false, 'nameSort 默认 false（原名排序是可选开关）');
  assert.deepStrictEqual(out.diff, [], '无存储时 settings 必须逐键等于出厂默认');
});

test('SV2-02 SETTING_LIVE 的每个设置键在出厂默认表里都有落点', () => {
  const { evalIn } = load();
  const out = JSON.parse(evalIn(`JSON.stringify({
    missing: Object.keys(SETTING_LIVE).filter((k) => !Object.prototype.hasOwnProperty.call(SETTINGS_DEFAULTS, k)),
    n: Object.keys(SETTING_LIVE).length,
  })`));
  assert.ok(out.n >= 16, 'SETTING_LIVE 应覆盖 16 个以上的设置键，实为 ' + out.n);
  assert.deepStrictEqual(out.missing, [], '缺默认值的键：' + out.missing.join(','));
});

test('SV2-03 EXTRA_SET 的两个录制项有默认值（recFormat=mp4 / recCompress=false）', () => {
  const { evalIn } = load();
  const out = JSON.parse(evalIn(`JSON.stringify({
    keys: Object.keys(EXTRA_SET),
    recFormat: EXTRA_SET.recFormat.def,
    recCompress: EXTRA_SET.recCompress.def,
    fmtNow: EXTRA_SET.recFormat.get(),
    cmpNow: EXTRA_SET.recCompress.get(),
  })`));
  assert.deepStrictEqual(out.keys.sort(), ['recCompress', 'recFormat']);
  assert.strictEqual(out.recFormat, 'mp4');
  assert.strictEqual(out.recCompress, false);
  assert.strictEqual(out.fmtNow, 'mp4', '未存储时录制格式取默认 mp4');
  assert.strictEqual(out.cmpNow, false, '未存储时录制后压缩取默认 false');
});

test('SV2-04 应用图标默认与白名单：8 个图稿，浅色默认 g1-light / 深色默认 g1-dark', () => {
  const { evalIn } = load();
  const out = JSON.parse(evalIn(`JSON.stringify({
    icons: APP_ICONS,
    defL: SETTINGS_DEFAULTS.appIconLight,
    defD: SETTINGS_DEFAULTS.appIconDark,
    curL: settings.appIconLight,
    curD: settings.appIconDark,
  })`));
  assert.strictEqual(out.icons.length, 8, 'APP_ICONS 应为 4 组 × 浅/深 = 8 个图稿 id');
  assert.deepStrictEqual(out.icons, ['g0-light', 'g0-dark', 'g1-light', 'g1-dark', 'g2-light', 'g2-dark', 'g3-light', 'g3-dark']);
  assert.strictEqual(out.defL, 'g1-light');
  assert.strictEqual(out.defD, 'g1-dark');
  assert.strictEqual(out.curL, out.defL);
  assert.strictEqual(out.curD, out.defD);
  assert.ok(out.icons.includes(out.curL) && out.icons.includes(out.curD), '默认值必须在白名单内（两行才能各选 8 个）');
});
