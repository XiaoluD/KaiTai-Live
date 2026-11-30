import { requestPlayUrls, UPSTREAM_HEADERS } from './api.js'
import { CHANNELS } from './channels.js'
const ch = CHANNELS.find(c => c.id === 'cctv1')
const get = async (u) => {
  try {
    const r = await fetch(u, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(8000) })
    return r.status
  } catch (e) { return 'ERR:' + e.message }
}
const grab = async () => {
  const { urls } = await requestPlayUrls(ch)
  const r = await fetch(urls[0], { headers: UPSTREAM_HEADERS })
  const txt = await r.text()
  const base = r.url
  const segs = txt.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'))
  return { base, segs: segs.map(s => ({ rel: s, abs: new URL(s, base).href })) }
}

const A = await grab()
const dirA = A.base.split('/').slice(0, -1).join('/')
console.log('票A目录尾部:', dirA.slice(-40))
console.log('票A分片:', A.segs.map(s => s.rel).join(', '))
const a0 = A.segs[A.segs.length - 1]   // 最新一片
console.log('① 立刻取 A 最新片 ->', await get(a0.abs))

await new Promise(r => setTimeout(r, 1500))
const B = await grab()
const dirB = B.base.split('/').slice(0, -1).join('/')
console.log('\n票B目录尾部:', dirB.slice(-40), '| 与票A目录相同?', dirA === dirB)
console.log('票B分片:', B.segs.map(s => s.rel).join(', '))
console.log('② 用票A地址再取同一片 ->', await get(a0.abs))
const same = B.segs.find(s => s.rel === a0.rel)
console.log('③ 该片是否仍在票B窗口内?', !!same)
const rebuilt = dirB + '/' + a0.rel
console.log('④ 旧片名 + 票B目录 ->', await get(rebuilt))

console.log('\n等 20 秒...')
await new Promise(r => setTimeout(r, 20000))
console.log('⑤ 20秒后票A地址 ->', await get(a0.abs))
console.log('⑥ 20秒后票B目录+旧片名 ->', await get(rebuilt))
