#!/usr/bin/env node
// 发布笔记汇总：读 .changes/*.md，按 since 分组、type 排序，输出
//   1) CHANGELOG.md 顶部插入新段落
//   2) stdout 输出 GitHub Release 正文（用 gh release edit <tag> --notes-file 或手工粘贴）
// 用法: node tools/release/build-notes.mjs <version>   例: node tools/release/build-notes.mjs v1.6.7
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const version = process.argv[2];
if (!version) { console.error('用法: node tools/release/build-notes.mjs <version>'); process.exit(1); }

const dir = path.join(__dirname, '../../.changes');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md');
const notes = [];
for (const f of files) {
  const raw = fs.readFileSync(path.join(dir, f), 'utf8');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) { console.error(`跳过（格式缺 frontmatter）: ${f}`); continue; }
  const meta = {};
  m[1].split('\n').forEach((line) => {
    const kv = line.match(/^(\w+):\s*(.+)$/);
    if (kv) meta[kv[1]] = kv[2].trim();
  });
  notes.push({ file: f, ...meta, body: m[2].trim() });
}

const mine = notes.filter((n) => n.since === version);
if (!mine.length) { console.error(`没有 since: ${version} 的笔记`); process.exit(1); }

// 兜底是 `${TYPE_TITLE[type] || type}`：不在表里的 type 会原样当标题（2026-12-12 就出现过
// `### refactor` 夹在中文标题中间）。所以新 type 要往这两张表里同时加，否则风格会破。
const TYPE_TITLE = { feature: '✨ 新功能', fix: '🛠 修复', perf: '⚡ 性能', refactor: '♻️ 重构', docs: '📄 文档' };
const order = { feature: 0, fix: 1, perf: 2, refactor: 3, docs: 4 };
const grouped = {};
for (const n of mine) (grouped[n.type] ||= []).push(n);

let section = `## ${version}\n\n`;
for (const type of Object.keys(grouped).sort((a, b) => (order[a] ?? 9) - (order[b] ?? 9))) {
  section += `### ${TYPE_TITLE[type] || type}\n\n`;
  for (const n of grouped[type]) {
    const lines = n.body.split('\n');
    section += `- **${lines[0].trim()}**\n`;
    lines.slice(1).filter((l) => l.trim()).forEach((l) => { section += `  ${l.trim()}\n`; });
  }
  section += '\n';
}

// 1) CHANGELOG.md 插入（已有则替换该版本段，无则插到头部之后）
const root = path.join(__dirname, '../..');
const clPath = path.join(root, 'CHANGELOG.md');
let cl = fs.existsSync(clPath) ? fs.readFileSync(clPath, 'utf8') : '# 更新日志\n\n';
const headerEnd = cl.indexOf('\n\n') + 2;   // 头部标题后
const re = new RegExp(`## ${version}[\\s\\S]*?(?=\\n## |$)`);
// 替换路径只补一个 \n：正则用的是前瞻 `(?=\n## |$)`，匹配段本身没吃掉那个换行，
// 补两个就在下一版标题前多出一行空白 —— 而且**每重跑一次多一行**（2026-12-13 发 v1.9.10
// 时为了取 Release 正文重跑了一遍，CHANGELOG.md 就多出 1 行 diff）。插入路径不受影响。
if (re.test(cl)) cl = cl.replace(re, section.trimEnd() + '\n');
else cl = cl.slice(0, headerEnd) + section + cl.slice(headerEnd);
fs.writeFileSync(clPath, cl);
console.log(`CHANGELOG.md 已更新（${mine.length} 条笔记 → ${version}）`);
console.log('---- GitHub Release 正文 ----');
console.log(section.trimEnd());
