'use strict';
/* 台标本地化契约测试（2026-12-15）
 *
 * 钉死三件事，任何一件悄悄退化都会让频道列表「整列没图标」：
 *   ① 随包台标准确 52 张，web/logo/tv（暗色）与 web/logo/ink（浅色墨色版）文件名一一对应；
 *   ② fanmingming 形态的远程地址（/tv/<名>.png，含 %2B、中文百分号编码）能改写到随包文件；
 *   ③ 认不出 URL 时按频道名兜底（WUSI321 源那种 logo-cache/<hash>.png —— 远程主机 TLS 都
 *      握不上手），且带 4K/高清 等后缀要能归一；白名单外的名字必须返回空串（不瞎猜）。
 *
 * 加载方式：ink.js 是 ESM（import { isDark } from './theme.js'），这里不做打包 —— 把
 * import 换成常量桩、去掉 export 关键字后包进 new Function 求值，直接拿到同一份纯函数。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const TV_DIR = path.join(ROOT, 'web', 'logo', 'tv');
const INK_DIR = path.join(ROOT, 'web', 'logo', 'ink');

function loadInk() {
  let src = fs.readFileSync(path.join(ROOT, 'web-next', 'src', 'lib', 'ink.js'), 'utf8');
  src = src.replace(/^import\s+\{[^}]*\}\s+from\s+['"]\.\/theme\.js['"];?\s*$/m, 'const isDark = { value: false };');
  src = src.replace(/\bexport\s+function\s+/g, 'function ');
  src += '\nreturn { localLogo, inkFor, logoSrc, localLogoForName, BUNDLED };';
  // eslint-disable-next-line no-new-func
  return new Function('window', src)(undefined);
}

const ink = loadInk();
const decode = (p) => decodeURIComponent(p);

test('随包台标：tv/ink 各 52 张且文件名集合与白名单一致', () => {
  const tv = fs.readdirSync(TV_DIR).filter((f) => f.endsWith('.png')).map((f) => f.replace(/\.png$/, ''));
  const ik = fs.readdirSync(INK_DIR).filter((f) => f.endsWith('.png')).map((f) => f.replace(/\.png$/, ''));
  assert.strictEqual(ink.BUNDLED.size, 52, '白名单必须是 52 个');
  assert.deepStrictEqual([...tv].sort(), [...ink.BUNDLED].sort(), 'web/logo/tv 与白名单必须一一对应');
  assert.deepStrictEqual([...ik].sort(), [...ink.BUNDLED].sort(), 'web/logo/ink 与白名单必须一一对应');
});

test('台标素材：去文字图形版（2026-12-15）—— tv/ink 同名同尺寸，卫视 256 方形、央视 480 宽', () => {
  // 素材由 tools/make-mark-logos.py 从 tools/logo-src 生成：图形去文字、重排画布。
  // 尺寸钉死是防「有人拿回老素材/直接改图」——CSS 的 .chan img(46px 高 / 84px 上限)
  // 是按这套方形画布与 480 宽长条调的，比例变了会挤或糊。
  const pngSize = (buf) => ({ w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });
  for (const name of ink.BUNDLED) {
    const tv = pngSize(fs.readFileSync(path.join(TV_DIR, name + '.png')));
    const ik = pngSize(fs.readFileSync(path.join(INK_DIR, name + '.png')));
    assert.deepStrictEqual(tv, ik, `${name}: tv/ink 尺寸必须一致`);
    if (name.startsWith('CCTV') || name === 'CGTN' || name === 'CETV1') {
      assert.strictEqual(tv.w, 480, `${name} 央视/教育台标统一 480 宽`);
      assert.ok(tv.h > 60 && tv.h < 200, `${name} 高度应保持原标识比例（60..200），实为 ${tv.h}`);
    } else {
      assert.deepStrictEqual(tv, { w: 256, h: 256 }, `${name} 卫视图形统一 256×256 方形画布`);
    }
  }
});

test('fanmingming 远程地址 → 随包路径（中文百分号编码 / %2B 都要认）', () => {
  const hn = 'https://fastly.jsdelivr.net/gh/fanmingming/live@master/tv/%E6%B9%96%E5%8D%97%E5%8D%AB%E8%A7%86.png';
  const loc = ink.localLogo(hn);
  assert.match(loc, /^\.\/logo\/tv\/.+\.png$/);
  assert.ok(fs.existsSync(path.join(TV_DIR, path.basename(decode(loc)))), '改写到磁盘上真实存在的文件');
  // 浅色主题（桩里 isDark=false）→ 墨色版
  assert.match(ink.logoSrc(hn), /^\.\/logo\/ink\//);

  const c5 = 'https://raw.githubusercontent.com/fanmingming/live/master/tv/CCTV5%2B.png';
  assert.strictEqual(decode(ink.localLogo(c5)), './logo/tv/CCTV5+.png');
  assert.ok(fs.existsSync(path.join(INK_DIR, 'CCTV5+.png')));
});

test('按频道名兜底：卫视全列 + 4K/高清后缀归一；白名单外返回空串', () => {
  const ws = [
    '湖南卫视', '浙江卫视', '东方卫视', '北京卫视', '江苏卫视', '湖北卫视', '广东卫视',
    '广西卫视', '黑龙江卫视', '海南卫视', '重庆卫视', '深圳卫视', '四川卫视', '河南卫视',
    '东南卫视', '贵州卫视', '江西卫视', '辽宁卫视', '安徽卫视', '河北卫视', '山东卫视',
    '天津卫视', '吉林卫视', '陕西卫视', '宁夏卫视', '内蒙古卫视', '云南卫视', '山西卫视',
    '青海卫视', '西藏卫视', '新疆卫视',
  ];
  assert.strictEqual(ws.length, 31);
  for (const n of ws) {
    const p = ink.localLogoForName(n);
    assert.match(p, /^\.\/logo\/tv\//, `${n} 必须命中随包台标`);
    assert.ok(fs.existsSync(path.join(TV_DIR, path.basename(decode(p)))), `${n} → ${p} 文件不存在`);
    // 墨色版也要认得（logoSrc 走的同一条 tvName 解析）
    assert.match(ink.logoSrc(p), /^\.\/logo\/ink\//, `${n} 浅色主题必须换墨色版`);
  }
  // 实际用户源里的显示名带画质后缀
  assert.strictEqual(ink.localLogoForName('湖南卫视4K'), ink.localLogoForName('湖南卫视'));
  assert.strictEqual(ink.localLogoForName('东方卫视HD'), ink.localLogoForName('东方卫视'));
  // 白名单外：不猜
  assert.strictEqual(ink.localLogoForName('湖南电视台'), '');
  assert.strictEqual(ink.localLogoForName('武汉台'), '');
  assert.strictEqual(ink.localLogoForName(''), '');
  // 未知远程地址原样放行（不改成不存在的本地文件）
  const custom = 'https://example.com/logos/自定义台.png';
  assert.strictEqual(ink.localLogo(custom), '');
  assert.strictEqual(ink.logoSrc(custom), custom);
});

test('接线：侧栏产物要挂出按名映射，聚合层要调用它', () => {
  const sidebar = fs.readFileSync(path.join(ROOT, 'web', 'vendor', 'b-sidebar.js'), 'utf8');
  assert.ok(sidebar.includes('ktLocalLogoForName'), 'web/vendor/b-sidebar.js 需重新构建以导出 ktLocalLogoForName');
  assert.ok(sidebar.includes('ktLocalLogo'), 'b-sidebar.js 需导出 ktLocalLogo');
  const sources = fs.readFileSync(path.join(ROOT, 'web', 'js', '06-sources.js'), 'utf8');
  assert.ok(sources.includes('ktLocalLogoForName'), '06-sources.js 聚合后要按名兜底改写');
});
