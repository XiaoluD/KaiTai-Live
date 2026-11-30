import dns from 'node:dns'; dns.setDefaultResultOrder('ipv4first')
import { requestPlayUrls, UPSTREAM_HEADERS } from './api.js'
import { CHANNELS } from './channels.js'
const ch = CHANNELS.find(c => c.id === 'cctv1')
const ts = () => new Date().toISOString().slice(11, 19)
const ROUNDS = Number(process.argv[2] || 10)
for (let i = 1; i <= ROUNDS; i++) {
  let line = `[${ts()}] 第${i}轮 `
  try {
    const { urls } = await requestPlayUrls(ch)
    const r = await fetch(urls[0], { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(9000) })
    const txt = await r.text()
    line += `清单=${r.status}`
    if (txt.trimStart().startsWith('#EXTM3U')) {
      const base = r.url
      const segs = txt.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'))
      // 取窗口最老一片（肯定已就绪）
      const s0 = new URL(segs[0], base).href
      const sr = await fetch(s0, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(9000) })
      line += ` 分片=${sr.status} (${sr.headers.get('content-length') || '?'}B) 窗口=${segs.length}片`
      await sr.arrayBuffer().catch(() => {})
    } else {
      line += ` 正文=${txt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 60)}`
    }
  } catch (e) { line += 'ERR ' + e.message.slice(0, 40) }
  console.log(line)
  if (i < ROUNDS) await new Promise(r => setTimeout(r, 60000))
}
