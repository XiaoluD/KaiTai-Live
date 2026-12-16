// B 版（web-next）vendor 产物新鲜度闸门（01-解耦五问「下一刀」第 6 项收尾）。
//
// 背景：web/vendor 下的 b-topbar.js / b-sidebar.js / b-stage.js / b-drawers.js / b-theme.css
// 是 web-next 的**构建产物**，线上页面只读它们（运行时零依赖 web-next）。
// 以前只有 theme-wiring.test.js 比 b-theme.css 的 token 值——管不到 b-*.js，也管不到
// 非 token 的 CSS 变化；而且它的判据是「语义值相等」，源码里改了工具类但产物没重编不会红。
//
// 这里用 web-next 构建末尾写出的 web/vendor/b-manifest.json 做**指纹级**判定：
//   1. 清单齐全：恰好 5 个产物，不多不少，vendor 里没有清单外的 b-* 文件
//   2. 产物未手改：磁盘上每个产物的 sha256 必须等于清单记录
//   3. 源码未漂移：清单里每个输入文件（构建实际读到的源）的 sha256 必须仍然相等
//      → 改了 web-next 源忘了 npm run build:all，这里红
//   4. 清单自洽：输入非空、不含 node_modules、不许漏掉 web-next/src 下任何文件
//      （Tailwind 扫描整个 src，所以 b-theme.css 的输入天然覆盖全部 src 与根配置）
//
// 只依赖 node 内置（fs / path / crypto），**不需要 node_modules**——CI 的
// `bash tools/test/run.sh` 与本地同样判定，没有 skip 分支。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..', '..');
const VENDOR = path.join(ROOT, 'web', 'vendor');
const MANIFEST_REL = 'web/vendor/b-manifest.json';
const EXPECTED = ['b-topbar.js', 'b-sidebar.js', 'b-stage.js', 'b-drawers.js', 'b-theme.css'];
const BUILD_FIX = 'cd web-next && npm run build:all';

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const readManifest = () => JSON.parse(fs.readFileSync(path.join(ROOT, MANIFEST_REL), 'utf8'));

test('B 版产物清单：文件存在且恰好登记 5 个产物', () => {
  assert.ok(fs.existsSync(path.join(ROOT, MANIFEST_REL)),
    `缺少 ${MANIFEST_REL}（先跑 ${BUILD_FIX} 生成并在提交里带上）`);
  const m = readManifest();
  assert.deepStrictEqual(Object.keys(m.artifacts || {}), EXPECTED,
    '清单登记的产物集合不对：b-*.js 四个面 + b-theme.css 一个不能少，也不许多出未登记的条目');

  // vendor 里所有 b-* 文件（b-manifest.json 自身除外）都必须在清单里：
  // 多出一个 b-xxx.js 说明加了新面却没接入新鲜度闸门
  const onDisk = fs.readdirSync(VENDOR).filter((n) => /^b-.*\.(js|css)$/.test(n)).sort();
  assert.deepStrictEqual(onDisk, [...EXPECTED].sort(),
    'web/vendor 里的 b-* 文件与清单不一致（b-manifest.json 只是清单自身）');
});

test('B 版产物未手改：文件 sha256 与清单记录一致', () => {
  const m = readManifest();
  const bad = [];
  for (const name of EXPECTED) {
    const abs = path.join(VENDOR, name);
    const buf = fs.readFileSync(abs);
    const entry = m.artifacts[name] || {};
    if (buf.length !== entry.bytes) bad.push(`${name}: 字节数 ${buf.length} ≠ 清单 ${entry.bytes}`);
    const got = sha(buf);
    if (got !== entry.sha256) bad.push(`${name}: sha256 ${got.slice(0, 12)}… ≠ 清单 ${String(entry.sha256).slice(0, 12)}…`);
  }
  assert.deepStrictEqual(bad, [],
    '产物与清单对不上：要么手改了 web/vendor/b-*（生成物改它等于白改，重新构建即可），'
    + `要么构建后没刷新清单，跑 ${BUILD_FIX}：\n  ` + bad.join('\n  '));
});

test('B 版源码未漂移：清单里每个输入文件的 sha256 仍然一致', () => {
  const m = readManifest();
  const bad = [];
  for (const name of EXPECTED) {
    const entry = m.artifacts[name] || {};
    const inputs = entry.inputs || {};
    if (!Object.keys(inputs).length) {
      bad.push(`${name}: 清单没有记录任何输入文件`);
      continue;
    }
    for (const [rel, want] of Object.entries(inputs)) {
      if (rel.includes('node_modules')) {
        bad.push(`${name}: 输入里混进了 node_modules（${rel}）——清单只能记仓库内源文件`);
        continue;
      }
      const abs = path.join(ROOT, rel);
      if (!fs.existsSync(abs)) {
        bad.push(`${name}: 输入文件已不存在 ${rel}`);
        continue;
      }
      const got = sha(fs.readFileSync(abs));
      if (got !== want) bad.push(`${name}: ${rel} 内容已变（源码改了没重新构建？）`);
    }
  }
  assert.deepStrictEqual(bad, [],
    `B 版源码与产物不同步，跑 ${BUILD_FIX} 并提交产物 + 清单：\n  ` + bad.join('\n  '));
});

test('B 版清单覆盖面：web-next/src 全部文件与根配置都被某个产物登记为输入', () => {
  const m = readManifest();
  const covered = new Set();
  for (const name of EXPECTED) {
    for (const rel of Object.keys(m.artifacts[name].inputs || {})) covered.add(rel);
  }
  const walk = (dir, out = []) => {
    for (const n of fs.readdirSync(dir)) {
      const abs = path.join(dir, n);
      if (fs.statSync(abs).isDirectory()) walk(abs, out);
      else out.push(path.relative(ROOT, abs).split(path.sep).join('/'));
    }
    return out;
  };
  const required = [
    ...walk(path.join(ROOT, 'web-next', 'src')),
    'web-next/index.html',
    'web-next/package.json',
    'web-next/package-lock.json',
    'web-next/vite.lib.config.js',
    'web-next/vite.theme.config.js',
  ];
  const missing = [...new Set(required)].filter((r) => !covered.has(r)).sort();
  assert.deepStrictEqual(missing, [],
    '这些 web-next 源/配置不在任何产物的输入清单里，改了它们闸门不会红：\n  ' + missing.join('\n  '));
});
