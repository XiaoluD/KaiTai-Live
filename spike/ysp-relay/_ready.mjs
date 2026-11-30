import { requestPlayUrls, UPSTREAM_HEADERS } from './api.js'
import { CHANNELS } from './channels.js'
const ch = CHANNELS.find(c => c.id === process.argv[2] || 'cctv1')
const get = async (u) => {
  try { const r = await fetch(u, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(8000) }); return r.status } catch (e) { return 'E:' + e.message.slice(0,20) }
}
const { urls } = await requestPlayUrls(ch)
const r = await fetch(urls[0], { headers: UPSTREAM_HEADERS })
const txt = await r.text(); const base = r.url
const dir = base.split('/').slice(0, -1).join('/')
const segs = txt.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'))
const range = (txt.match(/SEGMENT_RANGE:(\d+)-(\d+)/) || []).slice(1)
const seq = txt.match(/MEDIA-SEQUENCE:(\d+)/)[1]
console.log('窗口 seq=', seq, ' range=', range.join(' -> '))
const ids = segs.map(s => (s.match(/-(\d+)\.ts/) || [])[1])
console.log('清单分片 id:', ids.join(', '))
console.log('range 末位 =', range[1], ' → 大于它的应是预公告未就绪\n')

// 对窗口内每个分片，按 4 秒间隔连测 6 轮
const targets = ids.map(id => ({ id, url: `${dir}/2024078203-${id}.ts` }))
for (let round = 1; round <= 6; round++) {
  const row = []
  for (const t of targets) row.push(`${t.id}:${await get(t.url)}`)
  console.log(`第${round}轮(约${(round-1)*4}s后)  ` + row.join('  '))
  await new Promise(r => setTimeout(r, 4000))
}
