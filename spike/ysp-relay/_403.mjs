import dns from 'node:dns'; dns.setDefaultResultOrder('ipv4first')
import { requestPlayUrls, UPSTREAM_HEADERS } from './api.js'
import { CHANNELS } from './channels.js'
const ch = CHANNELS.find(c => c.id === 'cctv1')
const { urls } = await requestPlayUrls(ch)
const r = await fetch(urls[0], { headers: UPSTREAM_HEADERS })
const txt = await r.text()
const base = r.url
const seg = txt.split('\n').map(s=>s.trim()).filter(s=>s && !s.startsWith('#'))[0]
const abs = new URL(seg, base).href
const s = await fetch(abs, { headers: UPSTREAM_HEADERS })
console.log('分片 HTTP', s.status)
console.log('--- 响应头 ---')
for (const [k, v] of s.headers) console.log(k + ':', v)
console.log('--- 正文 ---')
console.log((await s.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 600))
