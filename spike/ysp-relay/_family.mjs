import dns from 'node:dns'; dns.setDefaultResultOrder('ipv4first')
import { requestPlayUrls, UPSTREAM_HEADERS } from './api.js'
import { CHANNELS } from './channels.js'
const ch = CHANNELS.find(c => c.id === (process.argv[2] || 'cctv1'))
const code = async (u) => {
  try { const r = await fetch(u, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(9000) })
    const b = await r.arrayBuffer().catch(()=>new ArrayBuffer(0))
    return r.status + '/' + b.byteLength } catch (e) { return 'E' }
}
const grab = async (u) => {
  const r = await fetch(u, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(9000) })
  const txt = await r.text()
  if (!txt.trimStart().startsWith('#EXTM3U')) return null
  const dir = r.url.split('/').slice(0, -1).join('/')
  const sids = txt.split('\n').map(s=>s.trim()).filter(s=>s && !s.startsWith('#'))
    .map(s => (s.match(/-(\d+)\.ts/) || [])[1]).filter(Boolean)
  return { host: new URL(r.url).hostname, dir, sids }
}
const { urls } = await requestPlayUrls(ch)
const A = await grab(urls[0])
const B = await grab(urls[1])
if (!A || !B) { console.log('拿到清单失败', !!A, !!B); process.exit(1) }
console.log('入口A', A.host, '窗口', A.sids.join(','))
console.log('入口B', B.host, '窗口', B.sids.join(','))
console.log('两家目录是否相同:', A.dir === B.dir)
const flip = (h) => h.startsWith('bk') ? h.slice(2) : 'bk' + h
const mk = (dir, sid) => `${dir}/2024078203-${sid}.ts`
for (const sid of A.sids) {
  const out = []
  for (const [tag, d] of [['A', A.dir], ['A-bk', A.dir.replace('://', '://bk')], ['B', B.dir], ['B-bk', B.dir.replace('://', '://bk')]]) {
    out.push(`${tag}=${await code(mk(d, sid))}`)
  }
  console.log(`sid ${sid}  ${out.join('  ')}`)
}
