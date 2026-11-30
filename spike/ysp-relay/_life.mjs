import dns from 'node:dns'
dns.setDefaultResultOrder('ipv4first')
import { requestPlayUrls, UPSTREAM_HEADERS } from './api.js'
import { CHANNELS } from './channels.js'
const ch = CHANNELS.find(c => c.id === (process.argv[2] || 'cctv1'))
const get = async (u) => {
  for (let i = 0; i < 2; i++) {
    try { const r = await fetch(u, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(8000) }); return r.status } catch (e) { if (i) return 'E' }
  }
}
const ticket = async () => {
  for (let i = 0; i < 3; i++) {
    try {
      const { urls } = await requestPlayUrls(ch)
      const r = await fetch(urls[0], { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(8000) })
      const txt = await r.text()
      if (!txt.trimStart().startsWith('#EXTM3U')) continue
      const dir = r.url.split('/').slice(0, -1).join('/')
      const ids = txt.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'))
        .map(s => (s.match(/-(\d+)\.ts/) || [])[1]).filter(Boolean)
      return { dir, ids }
    } catch (e) { await new Promise(r => setTimeout(r, 800)) }
  }
  return null
}
const A = await ticket()
if (!A) { console.log('取票失败'); process.exit(1) }
const dirA = A.dir, firstSid = A.ids[0]
console.log('固定 dirA + 老 sid', firstSid, '\n')
for (let i = 0; i <= 8; i++) {
  const s1 = await get(`${dirA}/2024078203-${firstSid}.ts`)
  const T = await ticket()
  if (!T) { console.log(`${i*15}s: 取票失败`); await new Promise(r=>setTimeout(r,15000)); continue }
  const freshSid = T.ids[0]
  const s2 = await get(`${dirA}/2024078203-${freshSid}.ts`)
  const s3 = await get(`${T.dir}/2024078203-${firstSid}.ts`)
  console.log(`${String(i*15).padStart(3)}s | 老sid@dirA=${s1}  新sid@dirA=${s2}  老sid@新dir=${s3}`)
  if (i < 8) await new Promise(r => setTimeout(r, 15000))
}
