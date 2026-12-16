#!/usr/bin/env node
/* B 版 vendor 产物「新鲜度清单」写入器。
 *
 * 产出：web/vendor/b-manifest.json（提交进仓库）
 *   每个产物（b-topbar.js / b-sidebar.js / b-stage.js / b-drawers.js / b-theme.css）一条：
 *     - sha256 / bytes：产物文件本身的指纹（抓「绕过构建手改产物」）
 *     - inputs：构建这个产物实际读到的源文件 → 内容 sha256（抓「改了源码忘了构建」）
 *
 * 为什么要有它：web/vendor/b-*.js 与 b-theme.css 是 web-next 的构建产物，线上页面零依赖
 * web-next 只读这些文件；以前只有 theme-wiring.test.js 比 token 值，管不到 b-*.js 与
 * 非 token 变更。清单化后闸门（tools/test/b-vendor-fresh.test.js）只读仓库文件 + node 内置
 * crypto，CI 不装 node_modules 也能判。
 *
 * 用法（由 npm run build:lib / build:theme / build:all 在末尾自动调用）：
 *   node scripts/stamp-manifest.mjs --scope=lib    只刷新 4 个 b-*.js 条目（保留原 theme 条目）
 *   node scripts/stamp-manifest.mjs --scope=theme  只刷新 b-theme.css 条目（保留原 js 条目）
 *   node scripts/stamp-manifest.mjs --scope=all    全部重刷（默认）
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const HERE = import.meta.dirname
const WEB_NEXT = path.resolve(HERE, '..')
const REPO = path.resolve(WEB_NEXT, '..')
const VENDOR = path.join(REPO, 'web', 'vendor')
const MANIFEST = path.join(VENDOR, 'b-manifest.json')
const FACES = ['topbar', 'sidebar', 'stage', 'drawers']

// 主题产物的输入：Tailwind v4 会扫描整个 web-next/src 生成 utilities，
// 所以 src 下任何文件（含全部 .vue）都算 theme 的输入。
const THEME_STATIC_INPUTS = [
  'web-next/index.html',
  'web-next/package.json',
  'web-next/package-lock.json',
  'web-next/vite.theme.config.js',
]

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const relPath = (abs) => path.relative(REPO, abs).split(path.sep).join('/')

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const abs = path.join(dir, name)
    const st = fs.statSync(abs)
    if (st.isDirectory()) walk(abs, out)
    else out.push(relPath(abs))
  }
  return out
}

function hashInputs(rels) {
  const out = {}
  for (const rel of rels) {
    const abs = path.join(REPO, rel)
    if (!fs.existsSync(abs)) {
      console.error(`b-manifest: 清单引用的输入文件不存在：${rel}`)
      process.exit(1)
    }
    out[rel] = sha(fs.readFileSync(abs))
  }
  return out
}

function artifactEntry(outName, rels) {
  const abs = path.join(VENDOR, outName)
  if (!fs.existsSync(abs)) {
    console.error(`b-manifest: 产物不存在：web/vendor/${outName}（先跑 npm run build:all）`)
    process.exit(1)
  }
  const buf = fs.readFileSync(abs)
  return { sha256: sha(buf), bytes: buf.length, inputs: hashInputs(rels) }
}

function libEntries() {
  const entries = {}
  for (const face of FACES) {
    const metaPath = path.join(WEB_NEXT, 'dist', `freshness-${face}.json`)
    if (!fs.existsSync(metaPath)) {
      console.error(`b-manifest: 缺少 ${relPath(metaPath)}（先跑 npm run build:lib）`)
      process.exit(1)
    }
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
    entries[meta.artifact] = artifactEntry(meta.artifact, meta.inputs)
  }
  return entries
}

function themeEntry() {
  const inputs = [
    ...walk(path.join(WEB_NEXT, 'src')),
    ...THEME_STATIC_INPUTS,
  ].sort()
  return { 'b-theme.css': artifactEntry('b-theme.css', inputs) }
}

function loadExisting() {
  if (!fs.existsSync(MANIFEST)) return {}
  try {
    return JSON.parse(fs.readFileSync(MANIFEST, 'utf8')).artifacts || {}
  } catch {
    console.error('b-manifest: 旧清单不是合法 JSON，按全部重刷处理')
    return {}
  }
}

const scopeArg = process.argv.find((a) => a.startsWith('--scope='))
const scope = scopeArg ? scopeArg.slice('--scope='.length) : 'all'
if (!['all', 'lib', 'theme'].includes(scope)) {
  console.error(`b-manifest: 未知 --scope=${scope}（只接受 all | lib | theme）`)
  process.exit(1)
}

const existing = scope === 'all' ? {} : loadExisting()
const artifacts = {
  ...existing,
  ...(scope === 'theme' ? {} : libEntries()),
  ...(scope === 'lib' ? {} : themeEntry()),
}
// 顺序固定，避免无意义的 diff
const ordered = {}
for (const name of ['b-topbar.js', 'b-sidebar.js', 'b-stage.js', 'b-drawers.js', 'b-theme.css']) {
  if (artifacts[name]) ordered[name] = artifacts[name]
}

const manifest = {
  note: '自动生成，别手改。生成器 web-next/scripts/stamp-manifest.mjs；改了 web-next 源码后跑 cd web-next && npm run build:all',
  generator: 'web-next/scripts/stamp-manifest.mjs',
  artifacts: ordered,
}
fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n')
console.log(`b-manifest: 写入 ${relPath(MANIFEST)}（${Object.keys(ordered).length} 个产物，scope=${scope}）`)
