import dns from 'node:dns'; dns.setDefaultResultOrder('ipv4first')
import { requestPlayUrls, UPSTREAM_HEADERS } from './api.js'
import { CHANNELS } from './channels.js'
const ch = CHANNELS.find(c => c.id === (process.argv[2] || 'cctv1'))
const { urls } = await requestPlayUrls(ch)
console.log('票面入口数 =', urls.length)
for (const u of urls) {
  const host = new URL(u).host
  let r
  try { r = await fetch(u, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(9000) }) }
  catch (e) { console.log(`${host.padEnd(34)} 清单 ERR ${e.message.slice(0,30)}`); continue }
  const txt = await r.text()
  const node = r.headers.get('x-via') || r.headers.get('server') || ''
  if (!txt.trimStart().startsWith('#EXTM3U')) {
    console.log(`${host.padEnd(34)} 清单 ${r.status} 非HLS ${node}`); continue
  }
  const realHost = new URL(r.url).host
  const segs = txt.split('\n').map(s=>s.trim()).filter(s=>s && !s.startsWith('#'))
  const s0 = new URL(segs[0], r.url).href
  let sr, code = 'ERR'
  try { sr = await fetch(s0, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(9000) }); code = sr.status + ' ' + (sr.headers.get('content-length')||'?') + 'B'; await sr.arrayBuffer().catch(()=>{}) } catch (e) { code = 'ERR ' + e.message.slice(0,20) }
  console.log(`${host.padEnd(34)} 清单 ${r.status} → 落地 ${realHost.padEnd(30)} 首片 ${code}  ${node}`)
}
