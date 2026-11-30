import { requestPlayUrls, UPSTREAM_HEADERS } from './api.js'
import { CHANNELS } from './channels.js'
const ch = CHANNELS.find(c => c.id === (process.argv[2] || 'cctv1'))
const { urls } = await requestPlayUrls(ch)
console.log('票面入口数:', urls.length)
urls.forEach(u => console.log('---', u))
const r = await fetch(urls[0], { headers: UPSTREAM_HEADERS })
console.log('HTTP', r.status, 'finalURL:', r.url)
const txt = await r.text()
console.log('清单长度', txt.length)
console.log('=====清单正文=====')
console.log(txt)
