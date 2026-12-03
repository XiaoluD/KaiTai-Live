'use strict';
'use strict';

const $ = (id) => document.getElementById(id);

const state = {
  sources: [],
  activeSource: null,        // 当前频道是从哪个源起的播，用于「记得上次频道」
  // 频道视图：跨源聚合 + 分类
  aggregated: [],
  customCats: new Set(),     // 自定义源贡献的分类名，renderGroups 排序时优先
  activeCat: '央视频',        // 进入程序默认打开央视源的央视频组（见 CNY_CAT）
  current: null,
  hls: null,
  timer: null,
  prevVol: 100, // 静音前的音量，供音量图标点击后恢复
  // 清单头元数据（EPG 地址、回看模板）
  playlistMeta: { tvgUrl: '', catchup: '', catchupSource: '' },
  epgUrls: [],      // 所有启用源清单头的 x-tvg-url 去重集合（loadEpg 合并全部）
  epg: null,        // { map: Map<normName, [{start,stop,title}]>, fetchedAt }
  favs: [],         // ['分组::频道名']
  history: []       // [{cat,name,url,ts}] 最近观看，最新在前
};

let aggLoaded = false;

const CATS = ['央视', '卫视', '地方台', '港澳台', '少儿', '体育', '国际', '央视景观', '教育', '文旅', '其他'];

/* ---------- 播放源体系 ----------
 *
 * 内置源写死在 web/sources.json（随包发布、只读）；用户自己加的源另存一份：
 *   App（macOS/Win）→ playlists/sources-local.json
 *     macOS 的 StaticServer 对 playlists/ 走 overlay 目录（见 main.swift），
 *     Windows 的 save 直接写 web/playlists/，两边都能被 fetch('./playlists/…') 读到
 *   网页/PWA → localStorage
 * 启动时两者合并成 state.sources，内置源在前、自定义源在后（仅影响列表展示，
 * 分类排序另有规则，见 renderGroups）。
 */
const LOCAL_SRC_KEY = 'kaitai-sources-local-v1';
const LOCAL_SRC_FILE = 'playlists/sources-local.json';

/* 央视源的分类名。这一组要按台号 1→17 排，不能跟其他分类一样按热度 */
const CNY_CAT = '央视频';

/* 央视台号排序键：CCTV5+ 排在 CCTV5 与 CCTV6 之间，4K/CGTN/付费剧场/CETV 依次靠后。
 * 负向断言必须同时挡数字和字母：CCTV4K超高清 既不能被当成 CCTV4（挡字母），
 * 也不能让 CCTV-1 这类补零写法漏掉（挡数字） */
function cctvRank(name) {
  const n = String(name || '').toUpperCase().replace(/\s/g, '');
  const m = /^CCTV(\d{1,2})(\+)?(?![A-Z0-9])/.exec(n);
  if (m) return parseInt(m[1], 10) * 10 + (m[2] ? 5 : 0);
  const k = /^CCTV(\d{1,2})K/.exec(n);          // CCTV4K超高清 / CCTV8K超高清
  if (k) return 900 + parseInt(k[1], 10);
  if (/^CGTN/.test(n)) return 1000;
  if (/^CCTV/.test(n)) return 1100;             // 风云剧场 / 第一剧场 / 怀旧剧场 等付费频道
  if (/^CETV/.test(n)) return 1200;
  return 1300;                                   // 国学频道等
}

/* 频道视图的分类规则：优先用清单自带的 group-title（内置央视源已按「央视频/卫视」分好，
 * 自定义源自带分组），名称规则只做兜底（其他源/无分组时按名判断）。
 * 「电影频道」分类已按需求移除：CCTV-6 归入央视，电影/影院/CHC 等落入其他 */
function classifyChannel(name, group) {
  const g = String(group || '').trim();
  if (CATS.includes(g)) return g;
  const n = String(name || '').toUpperCase();
  if (/港澳|台湾|香港|澳门|凤凰|TVB|翡翠|明珠|本港|国际台|TVBS|三立|民视|中天|中视|华视|台视|东森|八大|RTHK|HOY|澳视|莲花|ASTRO|八大|纬来|龙华|靖天|龙祥|寰宇|AXN|HBO ASIA/.test(n)) return '港澳台';
  if (/卫视/.test(n)) return '卫视';
  if (/CCTV|CGTN|央视|中央教育|CETV/.test(n)) return '央视';
  if (/少儿|卡通|动画|炫动|亲子|幼儿/.test(n)) return '少儿';
  if (/体育|赛事|垂钓|足球|篮球|网球/.test(n)) return '体育';
  if (/教育|科教/.test(n)) return '教育';
  if (/纪实|纪录|戏曲|风景|文旅|慢直播|景观/.test(n)) return '文旅';
  return '其他';
}

/* 从频道名里提取清晰度标记（720p / 4K / 高清…），用于源切换按钮和明细行的区分文案 */
function qualTag(name) {
  const m = /(\d{3,4}p|4k|8k|fhd|uhd|超清|高清|标清|蓝光)/i.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

/* 频道名归一化：同一台在不同源里写法略有差异（CCTV-1 / CCTV1(720p) / CCTV1高清） */
function normName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[\s_]/g, '')
    .replace(/[（(【\[][^）)】\]]*[）)】\]]/g, '') // 去括号内容（清晰度等），CCTV-1（720p）并进 CCTV-1
    .replace(/[-_·]/g, '')
    .replace(/(超清|高清|标清|蓝光|fhd|uhd|hd|4k|8k|50fps|60fps)$/i, '');
}

/* 参与聚合的源：enabled !== false。停用的源保留配置但完全不读文件 */
function enabledSources() {
  return state.sources.filter((s) => s && s.file && s.enabled !== false);
}

/* 聚合顺序 ≠ 列表展示顺序：自定义源排前面，让用户自己定义的分类优先出现 */
function sourcesForAgg() {
  return enabledSources().slice()
    .sort((a, b) => (a.builtin ? 1 : 0) - (b.builtin ? 1 : 0));
}

/* 读自定义源：App 优先读盘（macOS 走 overlay 目录、Win 读 web/playlists/），
   读不到再退回 localStorage；网页/PWA 只有 localStorage。
   返回 { list, builtinEnabled }——后者是内置源的启用开关覆盖值。 */
async function loadLocalSources() {
  let raw = '';
  if (nativeBridge) {
    try {
      const r = await fetch('./' + LOCAL_SRC_FILE, { cache: 'no-store' });
      if (r.ok) raw = (await r.text()).trim();
    } catch (e) { /* 首次运行文件还不存在，正常 */ }
  }
  if (!raw) {
    try { raw = localStorage.getItem(LOCAL_SRC_KEY) || ''; } catch (e) {}
  }
  if (!raw) return { list: [], builtinEnabled: {} };
  let cfg = null;
  try { cfg = JSON.parse(raw); } catch (e) { return { list: [], builtinEnabled: {} }; }
  const list = (Array.isArray(cfg && cfg.sources) ? cfg.sources : [])
    .filter((s) => s && !s.removed && s.file)
    .map((s) => Object.assign({}, s, { type: 'custom', builtin: false, enabled: s.enabled !== false }));
  const be = (cfg && cfg.builtinEnabled && typeof cfg.builtinEnabled === 'object') ? cfg.builtinEnabled : {};
  return { list, builtinEnabled: be };
}

/* 写自定义源：App 落盘 + localStorage 双写（localStorage 兼作读盘失败时的缓存）。
   清单内容不在这里，另存 playlists/custom-<id>.m3u。 */
async function saveLocalSources(list) {
  const payload = {
    updated: new Date().toISOString().slice(0, 10),
    note: '用户自定义播放源。清单文件是同目录的 custom-<id>.m3u。删源只移除这里的条目，清单文件保留（同名重加可复用）。builtinEnabled 存内置源（sources.json 里的源）的启用开关覆盖值。',
    builtinEnabled: builtinEnabled,
    sources: list.map((s) => ({
      id: s.id, name: s.name, type: 'custom', file: s.file,
      url: s.url, enabled: s.enabled !== false, addedAt: s.addedAt
    }))
  };
  const json = JSON.stringify(payload, null, 2);
  try { localStorage.setItem(LOCAL_SRC_KEY, json); } catch (e) {}
  if (nativeBridge) {
    await nativeBridge.postMessage({ action: 'save', file: LOCAL_SRC_FILE, content: json });
  }
}

/* 把所有源的 m3u 一次性拉下来聚合成频道列表（频道视图数据底座） */
async function loadAllSources() {
  if (aggLoaded) return;
  $('count').textContent = '聚合所有源…';
  const results = await Promise.all(sourcesForAgg().map(async (s) => {
    const meta = { tvgUrl: '', catchup: '', catchupSource: '' };
    try {
      // 网页/PWA 的「更新源」结果存本地：优先用本机最新实测列表，覆盖服务器文件
      const override = readPlaylistOverrides()[s.id];
      if (override) return { src: s, channels: parseM3U(override, meta), meta };
      const res = await fetch('./' + s.file, { cache: 'no-store' });
      if (!res.ok) return { src: s, channels: [], meta };
      return { src: s, channels: parseM3U(await res.text(), meta), meta };
    } catch (e) {
      return { src: s, channels: [], meta };
    }
  }));

  // 清单头元数据（EPG 地址、回看模板）取第一个有内容的源
  state.playlistMeta = { tvgUrl: '', catchup: '', catchupSource: '' };
  for (const r of results) {
    if (r.meta && (r.meta.tvgUrl || r.meta.catchupSource)) { state.playlistMeta = r.meta; break; }
  }
  // EPG 地址收集：所有启用源清单头的 x-tvg-url 去重。清单头惯例允许一个
  // x-tvg-url 里空格分隔多个地址（XMLTV 多源），这里统一拆开。
  // 单源 EPG 只覆盖自家频道池，只拉第一个源的 EPG 会导致其他分类大面积"没节目单"
  // ——loadEpg 会合并全部源（2026-12-02 实测：fanmingming 26 频道今天 0 条 + CCTV1
  // 4h 空档；老张 EPG 全覆盖且 CCTV1 连续；112114 527 频道，三源互补）
  state.epgUrls = [...new Set(results
    .flatMap((r) => (r.meta && r.meta.tvgUrl ? r.meta.tvgUrl.split(/\s+/) : []))
    .map((u) => u.trim())
    .filter(Boolean))];

  // 按频道名去重聚合（2026-12-01 用户明确要求）：同一条频道名只出**一行**，
  // 不同源/不同地址的线路全部挂进该行的 items —— 播放页「换线路」和失败自动
  // 换线（按 normName 跨 entry 收集候选）对合并后的结构完全兼容。
  // 注意：这会改变 11-24 的「一比一逐行对应」决策——那是为与 Excel 核对源清
  // 单服务的临时形态，用户现在要的是干净的按名去重视图。
  const totalLines = results.reduce((n, r) => n + r.channels.length, 0);
  const byName = new Map();
  for (const { src, channels } of results) {
    src.channelCount = channels.length;   // 源管理面板显示源内行数，与去重无关
    for (const ch of channels) {
      const k = normName(ch.name);
      if (!k) continue;
      let a = byName.get(k);
      if (!a) {
        a = {
          name: ch.name, logo: ch.logo || '', fallbackLogo: '',
          cat: (ch.group || '').trim() || classifyChannel(ch.name, ch.group),
          items: [],
        };
        byName.set(k, a);
      }
      a.items.push({ src, ch });
    }
  }
  state.aggregated = [...byName.values()];
  console.info('[聚合] 按频道名去重：' + totalLines + ' 行 → ' + state.aggregated.length + ' 个频道');

  // CCTV 系列统一换成高清台标（fanmingming/live 图床，640×360 透明底）；失败回退源 logo
  for (const a of state.aggregated) {
    const hi = premiumLogo(a.name);
    if (hi) {
      a.fallbackLogo = a.logo;
      a.logo = hi;
    }
  }

  // 自定义源产出的分类单独记一份：分类行排序时它们优先（避免每次渲染都重扫 items）
  state.customCats = new Set();
  for (const { src, channels } of results) {
    if (src.builtin) continue;
    for (const ch of channels) {
      const c = (ch.group || '').trim() || classifyChannel(ch.name, ch.group);
      if (c) state.customCats.add(c);
    }
  }

  // 排序：按清单原生分组出现顺序（自定义源在前、内置源在后，见 sourcesForAgg），
  // 组内保持源 m3u 原生条序。央视频这一组例外，紧随其后按台号重排。
  const groupOrder = [...new Set(state.aggregated.map((a) => a.cat))];
  state.aggregated.sort((a, b) => groupOrder.indexOf(a.cat) - groupOrder.indexOf(b.cat));

  // 央视频组内按台号 1→17 排：清单里的顺序跟随上游，不保证是台号序
  const idx = [];
  state.aggregated.forEach((a, i) => { if (a.cat === CNY_CAT) idx.push(i); });
  if (idx.length > 1) {
    const block = idx.map((i) => state.aggregated[i])
      .sort((x, y) => cctvRank(x.name) - cctvRank(y.name));
    idx.forEach((i, k) => { state.aggregated[i] = block[k]; });
  }

  aggLoaded = true;
}

/* 高清台标映射：CCTV-1..17 / CCTV5+ / CGTN 系列（fanmingming/live 仓库，
 * 经 fastly.jsdelivr 镜像出图；live.fanmingming.com 主站当前网络不可达） */
const PREMIUM_LOGO_BASE = 'https://fastly.jsdelivr.net/gh/fanmingming/live@master/tv/';
function premiumLogo(name) {
  const n = String(name || '').toUpperCase().replace(/[\s-]/g, '');
  const m = /^CCTV(\d{1,2})(\+?)(?![A-Za-z0-9])/.exec(n);   // 负向断言：CCTV4K超高清 不误配 CCTV4 台标
  if (m) return PREMIUM_LOGO_BASE + 'CCTV' + m[1] + encodeURIComponent(m[2]) + '.png';
  if (/^CGTN/.test(n)) {
    if (/^CGTNDOC/.test(n)) return PREMIUM_LOGO_BASE + 'CGTNDOC.png';
    return PREMIUM_LOGO_BASE + 'CGTN.png';
  }
  return '';
}

/* 聚合频道默认线路：优先「默认」源（sources.json 里 default:true 的那条，现在是央视源），
   其次按 sources.json 顺序取第一个。
   浏览器/PWA 没有播放内核，<video> 解不了 FLV 直播流——默认线路优先挑 HLS/MP4 */
function pickDefaultItem(agg) {
  const enabled = agg.items.filter((it) => it.src.enabled !== false);
  const pool = enabled.length ? enabled : agg.items;
  const def = pool.find((it) => it.src.default || it.src.name === '默认' || it.src.id === 'self-iptv-api');
  if (def) return def;
  if (!hasEmbeddedPlayer) {
    const playable = pool.find((it) => /\.(m3u8|mp4)(\?|$)/i.test(it.ch.url));
    if (playable) return playable;
  }
  return pool[0];
}

/* ---------- 央视频本地中继（仅 App 内生效） ----------
 *
 * 官方清单的分片地址绑着票，票一换目录就变，播放器拿旧地址去拉直接 403——
 * 表现是每隔十几秒掉一次画。App 内置了一个本地中继（mac-app/YspRelay.swift），
 * 把分片改写成 /seg/<台>/<sid>.ts 这类跨换票稳定的地址，并负责换票、换 CDN 边、
 * 预取与剔除未就绪片。
 *
 * 这里只做一件事：把清单里央视频形状（…/ysp-<台号>.m3u8）的线路地址，
 * 在本机改走内置中继。
 * 网页/PWA 没有 window.__yspRelay（由 WKUserScript 注入），原样不动。
 * 中继支持哪些台不在这里抄名单——启动时问一次 /ysp/index.json，两边永远对得上。
 */
let yspIds = null;

async function loadYspChannels() {
  if (!window.__yspRelay) return;
  try {
    const res = await fetch('/ysp/index.json', { cache: 'no-store' });
    if (res.ok) yspIds = new Set(await res.json());
  } catch (e) { /* 中继没起来就当作不支持，播放仍走原地址 */ }
}

/* …/ysp-cctv1.m3u8 → http://127.0.0.1:<端口>/ysp/cctv1.m3u8
 * 按「ysp-<台号>.m3u8」结尾的形状匹配，不挑主机（历史自定义源里可能有旧写法）；
 * 内置清单用的是相对地址 /ysp/<台号>.m3u8，静态服务原生路由，这里只负责补全成
 * 绝对地址（mpv loadfile 不认相对路径）。两种形态都只接管 yspIds 里的台，
 * 会员台（ysp-vip-*）中继不做，改了反而播不了 */
function resolvePlayUrl(url) {
  const path = String(url || '').split('?')[0];
  if (!window.__yspRelay) {
    /* 网页/PWA 没有本机中继：相对 /ysp/<台>.m3u8 会在站点域名下拿到 HTML 404，
     * 播放器报「这个源播不了」（2026-12-03 网页跟随房主实锤）。
     * 改走用户自建的远程 akira 中继（ECS）——实测清单与分片都带
     * Access-Control-Allow-Origin: *，hls.js 可直接播放。
     * 会员台（ysp-vip-*，带横线）不匹配 [a-z0-9]+，维持原样。 */
    let wm = /^\/ysp\/([a-z0-9]+)\.m3u8$/.exec(path);
    if (!wm) wm = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/ysp\/([a-z0-9]+)\.m3u8$/.exec(path);
    return wm ? 'https://iptv.wusi321.top/akira/relay/ysp-' + wm[1] + '.m3u8' : url;
  }
  if (!yspIds) return url;
  let m = /^\/ysp\/([a-z0-9]+)\.m3u8$/.exec(path);
  if (m && yspIds.has(m[1])) return location.origin + path;
  m = /ysp-([a-z0-9]+)\.m3u8$/.exec(path);
  if (!m || !yspIds.has(m[1])) return url;
  return location.origin + '/ysp/' + m[1] + '.m3u8';
}

/* 播放地址是否已经指向央视频本地中继（resolvePlayUrl 改写后的形态）。
 * 只认地址路径里的 /ysp/<台>.m3u8——会员台（ysp-vip-*）不经中继，
 * 原样返回的官方地址是 …/ysp-<台>.m3u8 形状，不会被误认。
 * 用途：中继线路失败时的自动重连与原因透传（10-mpv-pip.js __mpv fail）。 */
function isYspRelayUrl(url) {
  const path = String(url || '').split('?')[0];
  return /\/ysp\/[a-z0-9]+\.m3u8$/.test(path);
}

/* 聚合条目的可播地址：聚合结构本身没有 url，地址在 items[].ch 里。
   手动添加规则/预约曾直接 resolvePlayUrl(ch.url) 拿到 undefined，
   导致规则 url 为空、到点永远「该频道地址不支持录制」（2026-12-01 实锤）。 */
function chanPlayUrl(a) {
  if (!a) return '';
  if (a.url) return resolvePlayUrl(a.url);
  for (const it of a.items || []) {
    if (it.ch && it.ch.url) return resolvePlayUrl(it.ch.url);
  }
  return '';
}

/* ---------- 外部播放器（macOS app 有原生桥；Windows app 走 WebView2 桥） ---------- */

// Windows 版（WebView2）桥：postMessage 无返回值，用 __winId + message 事件实现 promise
const WIN_BRIDGE = window.chrome && window.chrome.webview && window.chrome.webview.postMessage
  ? window.chrome.webview : null;
let winBridgeSeq = 0;
const winBridgePending = new Map();

function winPost(msg) {
  return new Promise((resolve) => {
    if (!WIN_BRIDGE) return resolve(null);
    const id = ++winBridgeSeq;
    winBridgePending.set(id, resolve);
    WIN_BRIDGE.postMessage(Object.assign({}, msg, { __winId: id }));
    // 15 秒兜底超时，防止原生侧漏回
    setTimeout(() => {
      if (winBridgePending.has(id)) { winBridgePending.delete(id); resolve(null); }
    }, 15000);
  });
}

if (WIN_BRIDGE) {
  WIN_BRIDGE.addEventListener('message', (e) => {
    const d = e.data || {};
    if (d.__winId && winBridgePending.has(d.__winId)) {
      const resolve = winBridgePending.get(d.__winId);
      winBridgePending.delete(d.__winId);
      resolve(d.result);
    }
  });
}

// 浏览器版本（部署在 ECS 上访问）没有这个桥，按钮自动隐藏
const nativeBridge =
  (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.iptv) ||
  (WIN_BRIDGE ? { postMessage: winPost } : null);

let externalPlayers = [];
// 内嵌版（VARIANT=embedded）原生桥会回 embedded:true，表示本机自带 libmpv 内核，
// 不需要装任何第三方播放器也能播 FLV / 组播。
let hasEmbeddedPlayer = false;

/* ---------- 平台检测：iOS / iPadOS PWA 与 macOS App 的差异化处理 ---------- */
const IS_TOUCH = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
// iPadOS 13+ UA 伪装成 Mac（'Macintosh' + 多点触摸）——用触摸点数识别
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.maxTouchPoints > 1 && /Macintosh/i.test(navigator.userAgent));
const IS_MAC = /Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints === 0;
if (IS_MAC) document.body.classList.add('mac');
if (IS_TOUCH) document.body.classList.add('touch');
if (IS_IOS) document.body.classList.add('ios');

async function probeNative() {
  if (!nativeBridge) { window.__diag = 'no-bridge'; return { players: [], embedded: false }; }
  try {
    window.__diag = 'probe-sent';
    const r = await nativeBridge.postMessage({ action: 'probe' });
    window.__diag = 'probe-replied:' + JSON.stringify(r).slice(0, 100);
    return { players: (r && r.players) || [], embedded: !!(r && r.embedded) };
  } catch (e) {
    window.__diag = 'probe-error:' + e;
    return { players: [], embedded: false };
  }
}

async function probePlayers() {
  const r = await probeNative();
  hasEmbeddedPlayer = r.embedded;
  const pb = $('pipBtn');
  if (pb) pb.hidden = !hasEmbeddedPlayer;   // 画中画是原生悬浮窗，网页/PWA 没有这个能力
  if (r.version) window.__appVersion = r.version;
  return r.players;
}

async function openInExternal(url) {
  if (!nativeBridge || !url) return null;
  try {
    const r = await nativeBridge.postMessage({ action: 'open', url });
    return (r && r.player) || null;
  } catch (e) {
    return null;
  }
}
