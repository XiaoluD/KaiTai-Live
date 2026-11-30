#!/usr/bin/env node
/**
 * 央视频「换票中继」可行性 spike —— v2（分片代理版，2026-11-30）
 *
 * v1 只换票、分片直连 CDN，实测暴露两个问题：
 *   a) 播放器拿着旧清单里的分片地址去拉，换票后目录变了 → 403
 *   b) 取票频率被打到 22 张/分钟，超官方 20 张/分钟预算
 *
 * v2 改成「清单 + 分片全代理」：
 *   - 对播放器暴露的分片地址是 `/seg/<channel>/<sid>.ts`（**跨换票稳定**，sid 就是官方分片号）
 *   - sid → 真实 CDN 地址的映射由中继维护，票根目录换了也不影响播放器已排队的请求
 *   - 清单只在「上一个分片的播放窗口吃完」时才换票，把票压到 ~12 张/分钟
 *
 * 实测结论（写进 README）：
 *   - 分片**不绑票**：旧目录 + 新 sid、新目录 + 旧 sid 都能 200（前提是该片已就绪）
 *   - 分片 403 只有两种：① 该片还没写完（清单里的最后一片常是预公告）② IP 被 CDN 反爬封了
 *   - CDN 有 IP 级反爬：短时间高频请求 → 整站 403（x-client-ip + "Error Times" 页面），
 *     要等冷却。所以**不能**用"反复重取"来换稳定性。
 *
 * 依赖：extractors/yangshipin 的 ckey.js / api.js / channels.js（GPL-3.0-only，
 * 仅本地验证，不进发布物；真做进 App 要用 Swift 重写并遵守 GPL）。
 *
 * 用法：
 *   node relay.mjs --channel cctv1 --port 39001
 *   curl -sI http://127.0.0.1:39001/ysp/cctv1.m3u8
 *   ffmpeg -i http://127.0.0.1:39001/ysp/cctv1.m3u8 -c copy -f null -
 */
import dns from 'node:dns'
dns.setDefaultResultOrder('ipv4first')          // CDN 的 IPv6 边缘会掐连接
import http from 'node:http'
import { requestPlayUrls, UPSTREAM_HEADERS } from './api.js'
import { CHANNELS } from './channels.js'

const args = process.argv.slice(2)
const arg = (n, d) => {
  const i = args.indexOf('--' + n)
  return i >= 0 && args[i + 1] ? args[i + 1] : d
}
const PORT = Number(arg('port', 39001))
/** 两次换票的最小间隔。官方清单一个窗口 3 片、每片约 5s，所以 4.5s 足够新。 */
const MIN_TICKET_GAP_MS = Number(arg('gap', 4500))
/** 换票连续失败时，最多拿多久以内的旧清单顶着 */
const STALE_MS = Number(arg('stale', 30000))
/** 分片 403（未就绪）时的重试次数与间隔 */
const SEG_RETRY = Number(arg('segretry', 3))
const SEG_RETRY_GAP_MS = Number(arg('seggap', 700))

const byId = new Map(CHANNELS.map((c) => [c.id, c]))

/** 每个频道的中继状态 */
const state = new Map()
function slot(id) {
  if (!state.has(id)) {
    state.set(id, {
      manifest: '',
      manifestAt: 0,
      dir: '',             // 票根目录（分片就挂在这下面）
      streamId: '',        // 分片文件名前缀，如 2024078203
      sidMap: new Map(),   // sid -> { url, at }  给 /seg 解析用
      via: '',             // 上一份清单是从哪个入口拿到的（host）
      prefer: '',          // 最近一次分片成功的主机名 —— 下一片优先走它
      inflight: null,
      pre: null,           // 换票时预取的最新一片 { sid, buf }，播放器来要就直接命中
      preHit: 0, preMiss: 0,
      tickets: 0, ok: 0, fail: 0, lastErr: '',
      segHits: 0, segMiss: 0, segOk: 0, seg403: 0, segTries: 0, lastCode: 0, reticket: 0,
      reqTimes: []         // 最近 60s 的 CDN 请求时间戳，用来盯预算
    })
  }
  return state.get(id)
}

const now = () => Date.now()
const ts = () => new Date().toISOString().slice(11, 23)

/** 记一笔对 CDN 的请求，返回最近 60 秒的请求数 */
function budget(st) {
  const t = now()
  st.reqTimes.push(t)
  while (st.reqTimes.length && t - st.reqTimes[0] > 60000) st.reqTimes.shift()
  return st.reqTimes.length
}

/**
 * 清单里的分片是相对路径（2024078203-1786869480.ts?from=player&…），
 * 统一改写成中继自己的稳定地址 /seg/<channel>/<sid>.ts。
 * 同时把 sid → 真实绝对地址记进 sidMap，票根目录换了也不影响已排队的请求。
 */
function rewrite(text, base, id, st) {
  const lines = text.split(/\r?\n/)
  const out = []
  for (const line of lines) {
    const t = line.trim()
    if (!t) { out.push(line); continue }
    if (!t.startsWith('#')) {
      const m = /-(\d+)\.ts/.exec(t)
      if (!m) { out.push(line); continue }
      const sid = m[1]
      let abs = t
      try { abs = new URL(t, base).href } catch { /* 保留原样 */ }
      st.sidMap.set(sid, { url: abs, at: now() })
      out.push(`/seg/${id}/${sid}.ts`)
      continue
    }
    out.push(line)
  }
  // sidMap 只留最近 200 个，防止长时间播放无限涨
  if (st.sidMap.size > 200) {
    const keys = [...st.sidMap.keys()].slice(0, st.sidMap.size - 200)
    keys.forEach((k) => st.sidMap.delete(k))
  }
  return out.join('\n')
}

async function refresh(id, reason) {
  const ch = byId.get(id)
  const st = slot(id)
  st.tickets++
  const t0 = now()
  let lastErr = ''
  try {
    const { urls } = await requestPlayUrls(ch)
    for (const u of urls) {
      try {
        budget(st)
        const r = await fetch(u, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(6000) })
        if (!r.ok) { lastErr = 'HTTP ' + r.status; continue }
        const txt = await r.text()
        if (!txt.trimStart().startsWith('#EXTM3U')) { lastErr = '非 HLS'; continue }
        const base = r.url || u
        st.dir = base.split('/').slice(0, -1).join('/')
        try { st.via = new URL(base).hostname } catch { st.via = '' }
        const firstSeg = txt.split('\n').map((s) => s.trim()).find((s) => s && !s.startsWith('#'))
        const sm = firstSeg && /^(\d+)-\d+\.ts/.exec(firstSeg)
        if (sm) st.streamId = sm[1]
        let manifest = rewrite(txt, base, id, st)

        // 替播放器先试一次「最新一片」。取不到就把它从清单里删掉 ——
        // 播放器不会等未就绪的片，它只会拿到 403 然后卡一下，我们重试多少次都没用。
        const lastSid = [...manifest.matchAll(/\/seg\/[a-z0-9]+\/(\d+)\.ts/g)].pop()?.[1]
        if (lastSid) {
          const buf = await fetchSeg(id, lastSid, 2)
          if (buf) { st.pre = { sid: lastSid, buf }; st.preHit++ }
          else {
            manifest = trimLastSegment(manifest)
            st.preMiss++
            console.log(`[${ts()}] ${id} 最新片 ${lastSid} 未就绪 → 已从清单剔除（票#${st.tickets}）`)
          }
        }

        st.manifest = manifest
        st.manifestAt = now()
        st.ok++
        console.log(`[${ts()}] 换票成功 ${id} ${reason} 上游=${r.status} ${now() - t0}ms ` +
                    `票#${st.tickets} 请求=${budget(st)}/min 预取=${st.preHit}/${st.preHit + st.preMiss}`)
        return true
      } catch (e) { lastErr = e.message }
    }
    throw new Error(lastErr || '无可用入口')
  } catch (e) {
    st.fail++
    st.lastErr = e.message
    console.log(`[${ts()}] 换票失败 ${id} ${reason} ${e.message} 票#${st.tickets}`)
    return false
  }
}

/**
 * 把清单最后一片（+ 它配套的 #EXT-* 标签块）切掉。
 *
 * 官方清单里最后一片经常是**预公告**：地址已经在清单里，但 CDN 上还没写完，谁来取都 403。
 * 播放器不会等，它一看到就立刻要 → 我们重试 12 次也救不回来（2026-11-30 实测）。
 * 所以换票时先替它试一次，取不到就直接从清单里删掉，让它老老实实播前两片、下一轮再来。
 */
function trimLastSegment(text) {
  const lines = text.split('\n')
  let i = lines.length - 1
  while (i >= 0 && !lines[i].trim()) i--
  if (i < 0) return text
  lines.splice(i, 1)                                   // 删分片行
  let j = lines.length - 1
  while (j >= 0 && lines[j].trim().startsWith('#')) { lines.splice(j, 1); j-- }  // 删配套标签
  return lines.join('\n')
}
/**
 * 双 CDN 互备：官方票面给的主/备两个入口只有主机名前缀差一个 `bk`
 * （live-dtocnc-cdn ↔ bklive-dtocnc-cdn），路径完全一样。
 * 2026-11-30 实测：同一时刻主入口分片 200、备入口落地上海节点 PS-SHE 直接 403 ——
 * 403 是**节点级**的，不是 IP 封禁，所以分片失败时换一侧往往立刻好。
 */
function flipHost(u) {
  try {
    const url = new URL(u)
    url.hostname = url.hostname.startsWith('bk')
      ? url.hostname.slice(2)
      : 'bk' + url.hostname
    return url.href
  } catch { return '' }
}

/**
 * 候选分片地址，按「上一片成功过的主机」排序。
 *
 * 2026-11-30 实测（180 秒连播）：主/备两侧 CDN 会逐片抖动 —— 上一片 A 侧 200、这一片 A 侧 403、
 * B 侧 200。所以每片都可能要换边。原来的写法「每个候选重试 3 次」在抖动时会打 4~7 次上游才成一片，
 * 等于自己把自己打成高频。现改成：每候选只打 1 次、轮次之间停一下，稳态每片 1 次请求。
 */
function segCandidates(id, sid) {
  const st = slot(id)
  const list = []
  const hit = st.sidMap.get(sid)
  if (hit) { st.segHits++; list.push(hit.url) } else { st.segMiss++ }
  if (st.dir && st.streamId) list.push(`${st.dir}/${st.streamId}-${sid}.ts`)
  for (const u of [...list]) {
    const alt = flipHost(u)
    if (alt && !list.includes(alt)) list.push(alt)
  }
  const uniq = [...new Set(list)].slice(0, 4)
  const hostOf = (u) => { try { return new URL(u).hostname } catch { return '' } }
  if (st.prefer) uniq.sort((a, b) => (hostOf(b) === st.prefer ? 1 : 0) - (hostOf(a) === st.prefer ? 1 : 0))
  return uniq
}

/**
 * 取一片分片，成功返回 Buffer，失败返回 null。
 *
 * 轮次间隔递增：第 1 轮靠换边解决节点抖动；第 2、3 轮靠等时间解决「还没写完」。
 * 实测 2 轮会在 180 秒里漏 3 片（丢 5% 帧，播放上就是每分钟卡一下）。
 * 换票时对最新一片调用它（rounds=2），取不到就把它剔出清单。
 */
async function fetchSeg(id, sid, rounds = 3) {
  const st = slot(id)
  if (st.pre && st.pre.sid === sid) return st.pre.buf      // 预取命中，直接用
  const urls = segCandidates(id, sid)
  if (!urls.length) return null
  let lastCode = 0
  for (let r = 0; r < rounds; r++) {
    if (r) await new Promise((ok) => setTimeout(ok, SEG_RETRY_GAP_MS * r))
    for (const url of urls) {
      try {
        budget(st)
        st.segTries++
        const resp = await fetch(url, { headers: UPSTREAM_HEADERS, signal: AbortSignal.timeout(12000) })
        if (resp.ok) {
          const buf = Buffer.from(await resp.arrayBuffer())
          // 上游偶尔给「200 + 半截 body」，比 content-length 短就换（否则播放器拿到截断 TS）
          const len = Number(resp.headers.get('content-length') || 0)
          if (len && buf.length !== len) { lastCode = -2; continue }
          st.prefer = new URL(url).hostname
          return buf
        }
        lastCode = resp.status
        await resp.arrayBuffer().catch(() => {})
        if (resp.status !== 403 && resp.status !== 404) return null
      } catch (e) { lastCode = -1 }
    }
  }
  st.lastCode = lastCode
  return null
}

async function pipeSeg(req, res, id, sid) {
  const st = slot(id)
  const before = st.segTries
  let buf = await fetchSeg(id, sid, 2)
  if (!buf) {
    // 两轮全灭：说明这张票所在的 CDN 家族这一侧都不给这片。
    // 换一张票会落到另一家 CDN（实测票面会在 live-dtocnc / hlsliveali 之间换），
    // 目录 hash 也跟着变 —— 这是唯一能拿到「另一家那份拷贝」的办法。
    // （2026-11-30 实测：同一分片 A 侧 403、A-bk 侧 200、另一家族 200）
    st.reticket++
    await refresh(id, '(补票)')
    buf = await fetchSeg(id, sid, 2)
  }
  if (buf) {
    st.segOk++
    res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': buf.length })
    res.end(buf)
    const tries = st.segTries - before
    if (tries > 1) console.log(`[${ts()}] 分片 ${id}/${sid} 第${tries}次请求成功`)
    return
  }
  if (st.lastCode === 403) st.seg403++
  console.log(`[${ts()}] 分片 ${id}/${sid} 失败 code=${st.lastCode} 试过${st.segTries - before}次 (403累计${st.seg403})`)
  res.writeHead(st.lastCode === 403 ? 403 : 502)
  res.end('upstream ' + st.lastCode)
}

const server = http.createServer(async (req, res) => {
  const path = req.url.split('?')[0]

  const ms = /^\/seg\/([a-z0-9]+)\/(\d+)\.ts$/.exec(path)
  if (ms) { await pipeSeg(req, res, ms[1], ms[2]); return }

  const m = /^\/ysp\/([a-z0-9]+)\.m3u8$/.exec(path)
  if (!m) { res.writeHead(404); res.end('not found'); return }
  const id = m[1]
  if (!byId.has(id)) { res.writeHead(404); res.end('unknown channel'); return }

  const st = slot(id)
  const age = now() - st.manifestAt
  const t0 = now()
  let refreshed = false
  const send = (name) => {
    res.writeHead(200, {
      'content-type': 'application/vnd.apple.mpegurl',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*'
    })
    res.end(st.manifest)
    console.log(`[${ts()}] 清单 ${id} ${name} age=${now() - st.manifestAt}ms ${now() - t0}ms`)
  }

  // 距上次换票还不到 gap：直接吐手上这份（播放器常在一秒内连打两三次清单）
  if (st.manifest && age < MIN_TICKET_GAP_MS) { send('命中缓存'); return }

  if (!st.inflight) {
    st.inflight = refresh(id, age > 60000 ? '(冷启动)' : '(换票)').finally(() => { st.inflight = null })
    refreshed = true
  }
  await st.inflight

  if (st.manifest && now() - st.manifestAt < STALE_MS) { send(refreshed ? '新清单' : '并发合流'); return }

  res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
  res.end('上游不可用：' + (st.lastErr || '未知'))
  console.log(`[${ts()}] 清单 ${id} 502 ${st.lastErr}`)
})

// 每 30 秒打一行体检，方便盯预算
setInterval(() => {
  for (const [id, st] of state) {
    if (!st.tickets) continue
    console.log(`[${ts()}] 体检 ${id} 票=${st.tickets} 成功=${st.ok} 失败=${st.fail} ` +
                `分片 ok=${st.segOk} 403=${st.seg403} 请求${st.segTries}次 ` +
                `预取命中${st.preHit}/剔除${st.preMiss} 补票${st.reticket} ` +
                `60s内CDN请求=${budget(st)} 清单入口=${st.via.split('.')[0] || '?'} 偏好=${st.prefer.split('.')[0] || '?'}`)
  }
}, 30000).unref()

// ffmpeg / mpv 会复用长连接，而 Node 默认 keepAliveTimeout 只有 5 秒；
// 播放器大约每 6 秒来取一次清单，正好落在「连接刚被关掉」的窗口里 → 报
// "Error reading HTTP response: End of file"（实测 180 秒里 18 次）。这里关掉超时。
server.keepAliveTimeout = 0
server.headersTimeout = 65000

server.listen(PORT, '127.0.0.1', () => {
  console.log(`中继 v2 已启动 http://127.0.0.1:${PORT}/ysp/<channel>.m3u8`)
  console.log(`参数：换票间隔≥${MIN_TICKET_GAP_MS}ms 兜底${STALE_MS}ms 分片重试${SEG_RETRY}次 频道数${CHANNELS.length}`)
})
