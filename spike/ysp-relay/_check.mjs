import dns from 'node:dns'; dns.setDefaultResultOrder('ipv4first')
import { requestPlayUrls, UPSTREAM_HEADERS } from './api.js'
import { CHANNELS } from './channels.js'
const ch = CHANNELS.find(c => c.id === process.argv[2] || 'cctv1')
const code = async (u) => {
  try { const r = await fetch(u, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(9000) })
    return r.status + ' ' + (r.headers.get('content-length') || '?') + 'B' } catch (e) { return 'E:' + e.message.slice(0,24) }
}
const { urls } = await requestPlayUrls(ch)
for (const u of urls) {
  const r = await fetch(u, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(9000) }).catch(e => null)
  if (!r) { console.log('清单取失败'); continue }
  const txt = await r.text()
  console.log('清单 HTTP', r.status, '入口 host', new URL(u).host)
  if (!txt.trimStart().startsWith('#EXTM3U')) { console.log('  正文:', txt.slice(0,120)); continue }
  const base = r.url
  const segs = txt.split('\n').map(s=>s.trim()).filter(s=>s && !s.startsWith('#'))
  for (const s of segs) {
    const abs = new URL(s, base).href
    console.log('  分片', s.slice(0,44), '->', await code(abs))
  }
  // 同一地址再取一次清单
  console.log('  同址重取清单 ->', await code(u))
  break
}
