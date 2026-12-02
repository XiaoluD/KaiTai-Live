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
  if (!window.__yspRelay || !yspIds) return url;
  const path = String(url || '').split('?')[0];
  let m = /^\/ysp\/([a-z0-9]+)\.m3u8$/.exec(path);
  if (m && yspIds.has(m[1])) return location.origin + path;
  m = /ysp-([a-z0-9]+)\.m3u8$/.exec(path);
  if (!m || !yspIds.has(m[1])) return url;
  return location.origin + '/ysp/' + m[1] + '.m3u8';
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

/* ---------- 内嵌播放内核（libmpv，仅内嵌版有） ----------
 *
 * 分工：原生拿一块视图盖在 #screen 上，mpv 负责解码和渲染；
 * 网页只做三件事——告诉它播什么、告诉它视图该在哪、以及接管失败提示。
 * 视图位置走 getBoundingClientRect：WKWebView 的可视区就是它的 frame，
 * 所以在网页里量到的坐标可以一比一还原成原生坐标。
 */

let mpvOn = false;
let mpvRectTimer = null;
let mpvObserver = null;
let mpvLastRect = '';   // 上次同步的 rect 缓存（变化才跨桥，见 syncMpvRect）
let pipOn = false;      // 画中画中：画面在原生悬浮面板，主窗口不跟进 rect

/* ---------- 画中画（⇧⌘P / 菜单「播放 → 画中画」，仅内嵌版） ----------
 * 原生侧把 mpv 视图搬进悬浮面板；网页这边只管开关与状态提示。
 * 返回主窗口时清 rect 缓存，让下一次 syncMpvRect 立刻把视图放回 #screen。 */
async function togglePip() {
  if (!hasEmbeddedPlayer) { toast('画中画仅内嵌版（App）支持'); return; }
  if (!mpvOn && !pipOn) { toast('还没有在播的频道'); return; }
  pipOn = !pipOn;
  const pb = $('pipBtn');
  if (pb) pb.classList.toggle('on', pipOn);
  await mpvCall('pip', { on: pipOn });
  if (!pipOn) {
    mpvLastRect = '';      // 强制重发主窗口 rect，播放视图回到 #screen
    syncMpvRect();
    toast('已返回主窗口');
  } else {
    toast('已进入画中画 · ⇧⌘P 或双击顶条返回');
  }
}

function mpvCall(op, extra) {
  if (!nativeBridge) return Promise.resolve(null);
  return nativeBridge
    .postMessage(Object.assign({ action: 'mpv', op }, extra || {}))
    .catch(() => null);
}

function syncMpvRect() {
  if (!mpvOn) return;
  if (pipOn) return;   // 画中画时画面在悬浮面板里，主窗口 rect 不再驱动位置
  const el = $('screen');
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (r.width < 8 || r.height < 8) return;
  // rect 没变就不跨桥：500ms 轮询兜底场景 99% 是静止的，原实现每 500ms 白发一次
  // postMessage + JSON 序列化（实测优化点，2026-12-02）
  const key = Math.round(r.x) + ',' + Math.round(r.y) + ',' + Math.round(r.width) + ',' + Math.round(r.height);
  if (key === mpvLastRect) return;
  mpvLastRect = key;
  mpvCall('rect', { x: r.x, y: r.y, w: r.width, h: r.height });
}

function startMpvRectWatch() {
  stopMpvRectWatch();
  mpvObserver = new ResizeObserver(syncMpvRect);
  mpvObserver.observe($('screen'));
  window.addEventListener('resize', syncMpvRect);
  window.addEventListener('scroll', syncMpvRect, true);
  // 滚动 / 布局变化基本都会触发上面几个事件，这里再兜一层，代价可以忽略
  mpvRectTimer = setInterval(syncMpvRect, 500);
}

function stopMpvRectWatch() {
  if (mpvObserver) {
    try { mpvObserver.disconnect(); } catch (e) {}
    mpvObserver = null;
  }
  window.removeEventListener('resize', syncMpvRect);
  window.removeEventListener('scroll', syncMpvRect, true);
  if (mpvRectTimer) {
    clearInterval(mpvRectTimer);
    mpvRectTimer = null;
  }
}

async function mpvPlay(url) {
  mpvOn = true;
  mpvPaused = false;
  syncMpvRect();
  startMpvRectWatch();
  await mpvCall('play', { url });
  await mpvCall('setopt', { key: 'hwdec', value: settings.hwdec ? 'videotoolbox' : 'no' });
  applyVideoQuality();   // 每个新频道都重设一次（mpv 换流后部分属性会回落）
  await mpvCall('overlay', { hidden: false }); // 确保画面层可见（暂停时会被隐藏）
  // mpv 内核的音量跟随全局设置（新内核默认 100，得推一次）
  applyVolume(curVol(), false);
}

async function mpvStop() {
  mpvOn = false;
  mpvPaused = false;
  stopMpvRectWatch();
  await mpvCall('stop');
}

// 原生菜单栏 → 网页 的入口（main.swift 用 evaluateJavaScript 调它）
//
// ⚠️ 新增/改名动作必须两边同时改：
//    ① 这里加一个 case
//    ② main.swift 的 buildMenu 里加 menuItem(action: "同名")
//    漏掉任何一边的症状都是「菜单能点、但什么都不发生」，而且 sendAction 返回 true、
//    evaluateJavaScript 也不报错 —— 2026-11-30 就是在这上面栽了半天（另一边传的还不是字符串）。
//    改动后建议跑 IPTV_MENU_ACT=1 做端到端自检，判定标准是网页状态真的变了。
window.__kaitaiMenu = function (action) {
  // 容错：原生侧历史版本传的是数组 ["fav"]，这里统一拆成字符串，
  // 免得两边签名对不上时「什么都不发生」又没有任何报错（2026-11-30 踩过）
  if (Array.isArray(action)) action = action[0];
  switch (action) {
    case 'pause': $('pause').click(); break;
    case 'retry': $('retry').click(); break;
    case 'pip': togglePip(); break;
    case 'copy':
      if (state.current) navigator.clipboard.writeText(absChannelUrl(state.current.url));
      break;
    case 'settings': $('settingsBtn').click(); break;
    // 源管理（2026-12-02 菜单「频道 → 源管理…」，原侧边栏按钮已移除）
    case 'sources': openSourcePanel(); break;
    // 录制任务 / AI 节目管家 / 预约节目（菜单「高级」，⇧⌘T / ⇧⌘A / ⇧⌘B；仅 App 内可用）
    case 'rec': if (typeof openRecDrawer === 'function') openRecDrawer(); break;
    case 'ai': if (typeof openAiDrawer === 'function') openAiDrawer(); break;
    case 'book': if (typeof openBookDrawer === 'function') openBookDrawer(); break;
    case 'watch': openWatchDrawer(); break;
    case 'checkupd': { const b = $('checkupd'); if (!b.hidden) b.click(); break; }
    case 'update': { const b = $('update'); if (!b.hidden) b.click(); break; }
    // 画质三档（菜单「播放 → 画质增强」）
    case 'hq-off': saveSettings({ hq: 'off' }); break;
    case 'hq-std': saveSettings({ hq: 'std' }); break;
    case 'hq-sharp': saveSettings({ hq: 'sharp' }); break;
    // 频道
    case 'fav': favCurrent(); break;
    case 'prev': stepChannel(-1); break;
    case 'next': stepChannel(1); break;
    case 'search': focusSearch(); break;
    // 音量（菜单「播放 → 音量 ±」，与 ←→ 同样的步长 5）
    case 'volup': applyVolume(Math.min(100, curVol() + 5), true); break;
    case 'voldown': applyVolume(Math.max(0, curVol() - 5), true); break;
    // 睡眠定时（菜单「播放 → 睡眠定时」）
    case 'sleep-off': setSleep(0); break;
    case 'sleep-30': setSleep(30); break;
    case 'sleep-60': setSleep(60); break;
    case 'sleep-90': setSleep(90); break;
    // 设置项也接到菜单上（2026-11-30）：面板保留为完整入口，常用项在菜单里直接勾选。
    // 改完 applySettings 会把状态回推给原生，菜单里的勾/单选跟着变。
    case 'theme-light': saveSettings({ theme: 'light' }); break;
    case 'theme-dark': saveSettings({ theme: 'dark' }); break;
    case 'theme-system': saveSettings({ theme: 'system' }); break;
    case 'density-normal': saveSettings({ density: 'normal' }); break;
    case 'density-compact': saveSettings({ density: 'compact' }); break;
    case 'favonly': saveSettings({ favOnly: !settings.favOnly }); break;
    case 'resume': saveSettings({ resume: !settings.resume }); break;
    case 'hwdec': saveSettings({ hwdec: !settings.hwdec }); break;
  }
};

// 原生「在浏览器打开」先取当前直链，再交给 NSWorkspace
window.__kaitaiCurrentURL = function () {
  return state.current ? absChannelUrl(state.current.url) : '';
};

/* 相对地址（内置清单的 /ysp/…）补全为绝对地址：复制直链 / 浏览器打开都用它，
 * 否则剪贴板里是一条没有主机的半截链接 */
function absChannelUrl(url) {
  const u = String(url || '');
  return /^\/[^/]/.test(u) ? location.origin + u : u;
}

// 原生 → 网页 的回调入口（main.swift 用 evaluateJavaScript 调它）
window.__mpv = function (kind, text) {
  if (kind === 'firstframe') {
    setOverlay(null);
    return;
  }
  if (kind === 'fail') {
    mpvOn = false;
    stopMpvRectWatch();
    $('pause').disabled = true;
    failPlayback('内嵌播放器解码失败：' + (text || '未知原因') + '。');
    return;
  }
  if (kind === 'ended') {
    mpvOn = false;
    stopMpvRectWatch();
    $('pause').disabled = true;
    setOverlay('播放已结束', '这个台没有新数据了，换一个试试。', false);
  }
};

/* ---------- 暂停 / 音量（两条播放路径共用） ---------- */

let mpvPaused = false;
const VOL_KEY = 'kaitai-vol';

function curVol() {
  let v = 100;
  try { v = parseInt(localStorage.getItem(VOL_KEY) ?? '100', 10); } catch (e) {}
  return Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 100;
}

/* 平面风格的音量图标（线性 SVG，跟随文字色，替代 emoji） */
const VOL_ON =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
const VOL_OFF =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';

function applyVolume(v, persist) {
  if (persist) {
    try { localStorage.setItem(VOL_KEY, String(v)); } catch (e) {}
  }
  const muted = v === 0;
  // 记住最后一次非零音量：无论是图标静音还是拖到 0，点图标都能回到原来的音量
  if (!muted) state.prevVol = v;
  $('vol').value = v;
  $('volico').innerHTML = muted ? VOL_OFF : VOL_ON;
  $('volico').title = muted ? '取消静音（M）' : '静音（M）';
  $('volico').setAttribute('aria-label', muted ? '取消静音' : '静音');
  $('volwrap').classList.toggle('muted', muted);
  if (mpvOn) mpvCall('volume', { value: v });
  const video = $('video');
  video.muted = muted;
  video.volume = v / 100;
}

/* 暂停/播放状态图标：暂停时常驻，恢复播放后短暂显示再淡出 */
const STATE_PAUSE =
  '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4.5" height="16" rx="1.5"/><rect x="13.5" y="4" width="4.5" height="16" rx="1.5"/></svg>';
const STATE_PLAY =
  '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.8c0-1.2 1.3-1.9 2.3-1.3l11 6.9c1 .6 1 2 0 2.6l-11 6.9c-1 .6-2.3-.1-2.3-1.3V4.8z"/></svg>';

let playStateTimer = null;

function showPlayState(paused) {
  const el = $('playState');
  // 连接中/失败等覆盖层显示时不抢镜
  if (!$('overlay').classList.contains('hide')) {
    el.classList.remove('show');
    return;
  }
  $('playStateBadge').innerHTML = paused ? STATE_PAUSE : STATE_PLAY;
  el.classList.add('show');
  clearTimeout(playStateTimer);
  if (!paused) {
    playStateTimer = setTimeout(() => el.classList.remove('show'), 700);
  }
}

function setPauseUI(paused) {
  $('pause').textContent = paused ? '▶ 播放' : '⏸ 暂停';
  showPlayState(paused);
}

function enablePause(on) {
  $('pause').disabled = !on;
  setPauseUI(mpvPaused);
}

/* ---------- iPhone/iPad（PWA）：抽屉与锁屏控制 ---------- */

function openRail() {
  document.body.classList.add('rail-open');
  const s = $('railScrim');
  s.hidden = false;
  requestAnimationFrame(() => s.classList.add('show'));
}

function closeRail() {
  document.body.classList.remove('rail-open');
  const s = $('railScrim');
  s.classList.remove('show');
  setTimeout(() => { if (!document.body.classList.contains('rail-open')) s.hidden = true; }, 260);
}

function isNarrow() { return window.matchMedia('(max-width: 640px)').matches; }

function closeRailOnNarrow() { if (isNarrow()) closeRail(); }

function setupMobileUI() {
  if (!IS_TOUCH) return;
  $('railToggle').addEventListener('click', () => {
    document.body.classList.contains('rail-open') ? closeRail() : openRail();
  });
  $('railScrim').addEventListener('click', closeRail);
  // 旋转/调窗口时从窄屏转宽屏，抽屉态复位
  window.addEventListener('resize', () => { if (!isNarrow()) closeRail(); });

  // iOS 外部播放器（VLC/Infuse，App Store 免签全格式内核）：
  // Safari 的 <video> 对 IPTV 混合流天花板低，专业播放器 App 走 URL Scheme 直连播放
  if (IS_IOS) {
    $('openVlc').addEventListener('click', () => openExternalStream('vlc'));
    $('openInfuse').addEventListener('click', () => openExternalStream('infuse'));
  }
}

/* 用 VLC / Infuse 打开当前频道（URL Scheme，x-callback-url 标准） */
function openExternalStream(kind) {
  const url = state.current && state.current.url;
  if (!url) return;
  const enc = encodeURIComponent(url);
  const target =
    kind === 'vlc'
      ? 'vlc://x-callback-url/stream?url=' + enc
      : 'infuse://x-callback-url/play?url=' + enc;
  window.location.href = target;
}

/* iOS 锁屏/灵动岛：显示正在播的频道，提供播放/暂停控制 */
function updateNowPlaying(ch) {
  if (!IS_IOS || !('mediaSession' in navigator)) return;
  try {
    const logo = premiumLogo(ch.name);
    navigator.mediaSession.metadata = new window.MediaMetadata({
      title: ch.name,
      artist: ch.group || 'IPTV 直播',
      artwork: logo ? [{ src: logo, sizes: '512x512', type: 'image/png' }] : [],
    });
    navigator.mediaSession.setActionHandler('play', () => { $('pause').click(); });
    navigator.mediaSession.setActionHandler('pause', () => { $('pause').click(); });
  } catch (e) { /* MediaSession 失败不影响播放 */ }
}

/* ---------- 访问密码门（网页/PWA）：App 端免密 ---------- */

// 密码 8800，base64 轻混淆（JS 源码可见，防君子不防小人——真正的门在「别人不知道这个地址」）
const AUTH_PASS_B64 = 'ODgwMA==';
const AUTH_KEY = 'kaitai-auth-ok';

// 双存储：localStorage 会被 Safari 无痕/隐私设置拒写（静默失败导致「输了密码进不去」），
// cookie 作会话级备份；两处任一通过即放行
function authPassed() {
  if (nativeBridge) return true;   // macOS App 本机使用，免密
  if (document.cookie.indexOf(AUTH_KEY + '=ok') !== -1) return true;
  try { return localStorage.getItem(AUTH_KEY) === 'ok'; }
  catch (e) { return false; }
}

function saveAuthMark() {
  try { localStorage.setItem(AUTH_KEY, 'ok'); } catch (e) { /* 无痕/禁存储：忽略 */ }
  document.cookie = AUTH_KEY + '=ok; path=/; max-age=31536000; SameSite=Lax';
}

// 全角数字转半角（iOS 第三方键盘可能敲出 ８８００）
function normalizeDigits(s) {
  return s.trim().replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
}

function showAuthGate() {
  const gate = $('authGate');
  gate.hidden = false;
  const input = $('authInput');
  const err = $('authErr');
  let entering = false;   // 防连点/回车+点击双触发导致 initApp 重复执行
  const tryAuth = () => {
    if (entering) return;
    if (btoa(normalizeDigits(input.value)) === AUTH_PASS_B64) {
      entering = true;
      saveAuthMark();
      gate.hidden = true;   // 软进入：不整页 reload——存储被禁时 reload 会死循环回密码框
      initApp();
      return;
    }
    err.textContent = '密码不对，再试试';
    input.value = '';
    gate.classList.add('shake');
    setTimeout(() => gate.classList.remove('shake'), 420);
    input.focus();
  };
  $('authBtn').addEventListener('click', tryAuth);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') tryAuth(); });
  setTimeout(() => input.focus(), 60);
}

/* ---------- 启动 ---------- */

function boot() {
  initApp();
  if (!authPassed()) {
    // 密码门挡在最前：页面其余逻辑不初始化（列表/播放都不加载）
    $('count').textContent = '未解锁';
    showAuthGate();
    return;
  }
  initApp();
}

let appInited = false;   // 幂等锁：日志实锤连点「进入」会重复跑 initApp（sources.json 3 秒 7 次），界面卡死
async function initApp() {
  if (appInited) return;
  appInited = true;
  try {
    const res = await fetch('./sources.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('sources.json ' + res.status);
    const cfg = await res.json();
    // 留档条目（removed:true）和没有 file 的半成品都不渲染
    const builtin = (Array.isArray(cfg.sources) ? cfg.sources : [])
      .filter((s) => s && !s.removed && s.file)
      .map((s) => Object.assign({}, s, { builtin: true }));
    // 内置源在前、自定义源在后：这个顺序只影响「设置 → 播放源」列表和更新顺序，
    // 聚合与分类排序另有规则（见 sourcesForAgg / renderGroups）
    const local = await loadLocalSources();
    builtinEnabled = local.builtinEnabled || {};
    // sources.json 是只读的，用户在面板里改的启用开关存在本地，合并时盖回去
    builtin.forEach((s) => { if (s.id in builtinEnabled) s.enabled = builtinEnabled[s.id]; });
    state.sources = builtin.concat(local.list);
  } catch (err) {
    $('count').textContent = '配置读取失败';
    setOverlay('缺少 sources.json', '请确认 web/sources.json 已随站点一起部署。', true);
    return;
  }

  setupMobileUI();
  loadPrefs();          // 收藏 / 最近观看
  setupEpgPanel();      // 节目单面板开关（默认收合，状态记忆）
  await loadYspChannels();   // App 内置央视频中继支持的频道表（网页版是空操作）
  // 先探一次原生能力，后面的播放分支要靠 hasEmbeddedPlayer
  await setupExternalButton();
  setupUpdateButton();
  setupAppUpdate();
  setupRecording();   // 录制任务入口/徽标/「每天」规则（仅内嵌版生效）
  setupAI();          // AI 节目管家抽屉（仅内嵌版生效）
  setupBooking();     // 预约节目：到点自动切台播放（2026-12-01）

  // 「检查更新」只在 App 内出现（网页版没有原生桥）
  // 设置面板绑定与原生桥解耦：桥没识别到（或网页/PWA）时设置也必须能打开
  // （原先只包在 if (nativeBridge) 里，桥检测失败 → 点齿轮毫无反应）
  bindSettingsUI();
  applySettings();

  if (nativeBridge) {
    $('checkupd').hidden = false;
    if (settings.autoCheck) {
      setTimeout(() => { const b=$('checkupd'); if (b._check) b._check({ silent: true }); }, 8000);
    }
  }

  renderView();
  const restored = await restoreLastChannel();

  // 收藏 / 最近观看以磁盘副本为权威（App 更新不覆盖 playlists/）；延迟读回，失败静默
  if (nativeBridge) setTimeout(() => { syncPrefsFromDisk().catch(() => {}); }, 200);

  // 启动后用空闲时间静默同步服务端精选源（延迟 300ms 不拖慢首屏；失败静默）
  if (nativeBridge) setTimeout(() => { syncTrustedSources().catch(() => {}); }, 300);
}

/* 渲染侧边栏。播放源视图已移除，固定走频道视图（跨源聚合） */
function renderView() {
  $('catTitle').textContent = '分类';
  // 聚合完成后顺便把源列表也刷一遍：设置面板在 initApp 里就先绑定了，
  // 那时 channelCount 还没算出来，面板上会显示「待加载」
  loadAllSources().then(() => { renderGroups(); renderList(); renderSourceList(); });
}

/* 源管理入口：打开设置面板并滚到「播放源」区块高亮。
 * 原侧边栏底部按钮已按用户要求移除（2026-12-02），
 * 现在唯一的入口是菜单「频道 → 源管理…」 */
function openSourcePanel() {
  const section = $('setSrcSection');
  if (!section) return;
  setSettingsOpen(true);
  requestAnimationFrame(() => {
    section.scrollIntoView({ block: 'start', behavior: 'smooth' });
    section.classList.add('flash');
    setTimeout(() => section.classList.remove('flash'), 1400);
  });
}

/* 应用自更新：检查 GitHub Releases → 可升级时按钮变成「升级到 vX.Y.Z」 */
function setupAppUpdate() {
  const btn = $('checkupd');
  if (!nativeBridge) return;
  let pending = null;

  const reset = (text) => {
    btn.textContent = text;
    setTimeout(() => {
      btn.textContent = pending ? '升级到 ' + pending.tag : '检查更新';
      if (!pending) btn.disabled = false;
    }, 2500);
  };

  /** silent=true：启动静默检查，命中后按设置自动安装或只标亮按钮 */
  btn._check = async function ({ silent } = {}) {
    try {
      const r = await nativeBridge.postMessage({ action: 'appupdate', op: 'check' });
      if (r && r.current && $('aboutVersionDetail').textContent === '—') {
        $('aboutVersionDetail').textContent = 'v' + r.current + ' · 与 GitHub Releases 同步';
      }
      if (!r || !r.hasUpdate || !r.zipURL) {
        if (!silent) reset('已是最新');
        return null;
      }
      pending = r;
      btn.textContent = '升级到 ' + r.tag;
      btn.classList.add('ok');
      btn.disabled = false;
      if (settings.autoInstall) {
        btn.disabled = true;
        btn.textContent = '自动更新中，即将重启…';
        await nativeBridge.postMessage({
          action: 'appupdate', op: 'install', tag: r.tag, url: r.zipURL,
        });
      }
      return r;
    } catch (e) {
      if (!silent) reset('检查失败');
      return null;
    }
  };

  btn.addEventListener('click', async () => {
    if (pending) {
      btn.disabled = true;
      btn.textContent = '更新中，即将重启…';
      await nativeBridge.postMessage({
        action: 'appupdate', op: 'install', tag: pending.tag, url: pending.zipURL,
      });
      return; // App 会自行退出并换包重启
    }
    btn.disabled = true;
    btn.textContent = '检查中…';
    btn._check();
  });
}

/* ---------- 设置（localStorage 持久化） ---------- */

const SET_KEY = 'kaitai-settings';
let savedSettings = {};
try { savedSettings = JSON.parse(localStorage.getItem(SET_KEY) || '{}') || {}; } catch (e) {}
const settings = Object.assign(
  { theme: 'light', density: 'normal', resume: true, hwdec: true, hq: 'off',
    hotkeys: true, autoCheck: true, autoInstall: true, favOnly: false },
  savedSettings
);
// hq 早期是布尔开关（true=标准、false=关），归一成三档的字符串，兼容已存的旧值
if (settings.hq === true) settings.hq = 'std';
if (settings.hq === false || settings.hq == null) settings.hq = 'off';
if (['off', 'std', 'sharp'].indexOf(settings.hq) < 0) settings.hq = 'off';

function saveSettings(patch) {
  Object.assign(settings, patch);
  try { localStorage.setItem(SET_KEY, JSON.stringify(settings)); } catch (e) {}
  applySettings();
}

/* ---------- 画质增强（mpv 渲染参数，三档） ----------
 * off   ：全部还原 mpv 默认值
 * std   ：高质量缩放 + 去色带，不加锐化。画面干净，副作用最小
 * sharp ：在 std 基础上加边缘锐化。低码率源观感更利落，但块效应和暗部噪点会被一起放大
 * 三档都不开 interpolation：会增加 1 帧以上延迟，直播不能接受。
 * 全部走 setopt 桥（Swift 侧是 mpv_set_property_string），播放中即时生效。
 */
const HQ_BASE = {
  scale: 'ewa_lanczossharp',      // 上采样最锐，1080p → Retina 全屏收益最大
  cscale: 'ewa_lanczossoft',      // 色度单独用软一点的，减少彩边
  dscale: 'mitchell',
  'sigmoid-upscaling': 'yes',     // 抑制振铃
  'correct-downscaling': 'yes',   // 缩小画面时不丢细节
  deband: 'yes',                  // 去色带：低码率直播最直观的一项
  'deband-iterations': '4',
  'deband-threshold': '64',
  'deband-grain': '24'            // 保留少量颗粒，避免「涂抹感」
};
// 还原 mpv 默认：scale=lanczos、cscale=bilinear、deband=no、sharpen=0
const HQ_OFF = {
  scale: 'lanczos',
  cscale: 'bilinear',
  dscale: 'mitchell',
  'sigmoid-upscaling': 'no',
  'correct-downscaling': 'no',
  deband: 'no',
  sharpen: '0'
};

const HQ_LEVELS = ['off', 'std', 'sharp'];

function hqLevel() {
  const v = settings.hq;
  if (v === true) return 'std';
  if (!v || v === false) return 'off';
  return HQ_LEVELS.indexOf(v) >= 0 ? v : 'off';
}

function applyVideoQuality() {
  if (!mpvOn) return;   // 网页版没有内嵌内核，跳过
  const lv = hqLevel();
  let map;
  if (lv === 'off') {
    map = HQ_OFF;
  } else {
    map = Object.assign({}, HQ_BASE);
    // 锐化 0.35：低于这个值几乎看不出；再高会明显放大块效应
    map.sharpen = lv === 'sharp' ? '0.35' : '0';
  }
  Object.keys(map).forEach((k) => mpvCall('setopt', { key: k, value: map[k] }));
}

/* 控制条按钮跟随档位：关闭时显示「画质」，标准「标准」，锐化「锐化」 */
function syncHqButton() {
  const b = $('hqBtn');
  if (!b) return;
  const lv = hqLevel();
  b.classList.toggle('on', lv !== 'off');
  b.classList.toggle('hq-sharp', lv === 'sharp');
  const lb = $('hqLabel');
  if (lb) lb.textContent = lv === 'off' ? '画质' : (lv === 'std' ? '标准' : '锐化');
  b.title = lv === 'off' ? '画质增强：当前关闭（点击开启标准档）'
    : lv === 'std' ? '画质增强：标准档（点击切到锐化档）'
    : '画质增强：锐化档（点击关闭）';
}

const sysDark = window.matchMedia('(prefers-color-scheme: dark)');
// 「只看收藏」上一次生效值：用于判断这次是否真的变了，只在变化时重渲染列表
let favOnlyApplied = null;
function applySettings() {
  const t = settings.theme === 'system'
    ? (sysDark.matches ? 'dark' : 'light')
    : settings.theme;
  document.documentElement.dataset.theme = t;
  document.body.classList.toggle('compact', settings.density === 'compact');
  // 控制条上的画质按钮：无论从设置面板还是按钮自身切换，状态都跟着走
  syncHqButton();
  // 「只看收藏」切换后列表要立即重算（首次调用只记基线，避免启动时空渲染）
  const favOnlyNow = !!settings.favOnly;
  if (favOnlyApplied !== null && favOnlyApplied !== favOnlyNow
      && state.aggregated && state.aggregated.length) {
    renderGroups();   // 分类行上的条数也要跟着过滤口径重算
    renderList();
  }
  favOnlyApplied = favOnlyNow;
  if (mpvOn) {
    mpvCall('setopt', { key: 'hwdec', value: settings.hwdec ? 'videotoolbox' : 'no' });
    applyVideoQuality();
  }
  pushUiState();
}

/* 把「菜单上要打勾/选中的设置项」推给原生菜单（macOS）。
 * 菜单开合时原生没法同步等网页回话，所以由网页在设置变化时主动推过去，
 * 原生存一份，画勾时直接用它。Windows / 纯网页没有原生菜单，直接跳过。 */
function pushUiState() {
  if (typeof nativeBridge === 'undefined' || !nativeBridge) return;
  try {
    nativeBridge.postMessage({
      action: 'uistate',
      theme: settings.theme,
      density: settings.density,
      favOnly: !!settings.favOnly,
      resume: !!settings.resume,
      hwdec: !!settings.hwdec
    }).catch(() => {});
  } catch (e) {}
}

sysDark.addEventListener('change', () => { if (settings.theme === 'system') applySettings(); });

/* 睡眠/息屏期间系统可能已经切了深浅色，唤醒后 matchMedia 的 change 事件不保证补发，
 * 表现为「晚上打开还是浅色，非要重启才变」。这里在重新可见/获得焦点时补判一次。 */
function syncSystemTheme() {
  if (settings.theme !== 'system') return;
  const want = sysDark.matches ? 'dark' : 'light';
  if (document.documentElement.dataset.theme !== want) applySettings();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncSystemTheme(); });
window.addEventListener('focus', syncSystemTheme);
setInterval(syncSystemTheme, 60 * 1000);

/* 设置面板开关的唯一入口。
 * macOS App 里播放画面是原生 libmpv 图层，盖在 WKWebView 之上 —— 弹窗打开时
 * 必须让原生层暂时隐藏，否则面板被视频压住，表现为「设置弹不出来」。 */
function setSettingsOpen(open) {
  const sc = $('settingsScrim');
  if (!sc) return;
  if (sc.hidden === !open) return;   // 状态没变就不重复发指令（多监听器会重复触发）
  sc.hidden = !open;
  // 菜单里也能改设置，面板每次打开都按最新 settings 重刷一次控件状态，
  // 否则会出现「菜单里切了深色，打开面板还显示浅色高亮」
  if (open && typeof syncSettingsUI === 'function') syncSettingsUI();
  try { mpvCall('overlay', { hidden: open ? true : mpvPaused }); } catch (e) { /* 网页版无 mpv */ }
}

function bindSettingsUI() {
  window.__bindDone = true; // 自检标记：绑定流程是否跑过
  $('settingsBtn').addEventListener('click', () => setSettingsOpen(true));
  $('settingsClose').addEventListener('click', () => setSettingsOpen(false));
  $('settingsScrim').addEventListener('click', (e) => {
    if (e.target === $('settingsScrim')) setSettingsOpen(false);
  });

  // 兜底：捕获阶段再挂一次——即使上面某个处理器抛错或别处 stopPropagation，
  // 点齿轮、点关闭、点遮罩依然有效（避免「设置弹不出来」再次发生）
  if (!window.__settingsFallback) {
    window.__settingsFallback = true;
    document.addEventListener('click', (e) => {
      const t = e.target && e.target.closest ? e.target.closest('#settingsBtn, #settingsClose') : null;
      const sc = $('settingsScrim');
      if (!sc) return;
      if (t) { setSettingsOpen(t.id === 'settingsBtn'); return; }
      if (e.target === sc) setSettingsOpen(false);
    }, true);
  }

  // 以下是设置项绑定：任何一项缺元素都不该拖垮面板本身
  try {
    // 每个控件把「按当前 settings 刷新自身显示」的闭包登记进来，
    // 面板打开时统一跑一遍 —— 菜单里改了设置，面板打开也要显示对
    const syncers = (window.__settingsSyncers = window.__settingsSyncers || []);
    const seg = (id, key) => {
    const box = $(id);
    if (!box) return;
    const sync = () => box.querySelectorAll('button').forEach((b) =>
      b.classList.toggle('on', b.dataset.v === settings[key]));
    box.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      saveSettings({ [key]: b.dataset.v });
      sync();
    });
    sync();
    syncers.push(sync);
  };
  seg('setTheme', 'theme');
  seg('setDensity', 'density');

  const sw = (id, key) => {
    const el = $(id);
    if (!el) return;
    const sync = () => el.setAttribute('aria-checked', String(!!settings[key]));
    el.addEventListener('click', () => {
      saveSettings({ [key]: !settings[key] });
      sync();
    });
    sync();
    syncers.push(sync);
  };
  sw('setResume', 'resume');
  sw('setHwdec', 'hwdec');
  seg('setHq', 'hq');

  // 控制条上的「画质」按钮：三档循环 关 → 标准 → 锐化 → 关
  // 与设置面板同一个 settings.hq，走 saveSettings → applySettings → applyVideoQuality
  const hqBtn = $('hqBtn');
  if (hqBtn) {
    hqBtn.addEventListener('click', () => {
      const lv = hqLevel();
      const next = lv === 'off' ? 'std' : (lv === 'std' ? 'sharp' : 'off');
      saveSettings({ hq: next });
    });
  }
  sw('setFavOnly', 'favOnly');
  sw('setNameSort', 'nameSort');
  sw('setHotkeys', 'hotkeys');
  sw('setAutoCheck', 'autoCheck');
  sw('setAutoInstall', 'autoInstall');

  // 「播放源」区块：列表 + 添加表单（内置源只能启用/停用，自定义源可增删）
  bindSourceManager(syncers);

  // 设置面板里的「更新播放源」：关面板后在侧边栏底部状态区看进度
  $('setUpdateSources').addEventListener('click', () => {
    const b = $('update');
    setSettingsOpen(false);
    if (!b.hidden) b.click();
  });

  // 关于里的「检查更新」：不关面板，直接把结果写进版本详情
  $('setCheckUpdate').addEventListener('click', () => { $('checkupd').click(); });

  // 当前版本详情（原生桥启动时注入 window.__appVersion）
  if (window.__appVersion) {
    $('aboutVersionDetail').textContent = 'v' + window.__appVersion + ' · 与 GitHub Releases 同步';
  }

  // 无内嵌内核时隐藏播放设置与控制条上的画质开关（网页版不涉及 mpv）
  if (!hasEmbeddedPlayer) {
    $('setPlaySection').hidden = true;
    const hqb2 = $('hqBtn');
    if (hqb2) hqb2.hidden = true;
  }
  } catch (e) { console.warn('设置项绑定部分失败：', e); }
}

/* 按最新 settings 刷新面板控件（菜单里改了设置后，打开面板要看到正确状态） */
function syncSettingsUI() {
  const list = window.__settingsSyncers || [];
  for (const fn of list) { try { fn(); } catch (e) {} }
}

/* ---------- 播放源管理（设置 → 播放源） ----------
 *
 * 内置源来自 sources.json，只能启用/停用（文件随包发布、装完就是只读）；
 * 自定义源可增删，元数据存 playlists/sources-local.json，清单内容存 playlists/custom-<id>.m3u。
 *
 * 注意：这里不能用 confirm()。macOS 侧没有实现 WKUIDelegate 的 runJavaScriptConfirmPanel，
 * 未实现的 JS 弹窗在 WKWebView 里直接静默返回 false——删源按钮会「点了没反应」。
 * 所以删除做成两次点击确认（第一次变成「确认删除」，3 秒后自己收回）。
 */

// 内置源的启用开关覆盖值。sources.json 不能改，用户的改动只能存本地
let builtinEnabled = {};

function makeSourceId() {
  return 'c-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/* 统一取清单文本：App 走原生桥（ATS 放行、无跨域限制），网页/PWA 只能 fetch */
async function fetchPlaylistText(url) {
  if (nativeBridge) {
    const dl = await nativeBridge.postMessage({ action: 'download', urls: [url] });
    const t = dl && dl.texts && dl.texts[url];
    if (t) return t;
    const err = (dl && dl.errors && dl.errors[url]) || '没有返回内容';
    throw new Error(err);
  }
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return await res.text();
}

/* 源变更后统一走这里：聚合缓存作废 → 重算 → 分类行/频道列表/源列表一起重画 */
function refreshAfterSourceChange() {
  aggLoaded = false;
  return loadAllSources().then(() => {
    renderGroups();
    renderList();
    renderSourceList();
  });
}

async function toggleSource(s) {
  s.enabled = s.enabled === false;   // 取反
  if (s.builtin) builtinEnabled[s.id] = s.enabled;   // 内置源只能记覆盖值（sources.json 只读）
  await saveLocalSources(state.sources.filter((x) => !x.builtin));
  await refreshAfterSourceChange();
}

/* 下载并落盘一个源的清单，返回频道数。添加和编辑共用这一条路径 */
async function writePlaylist(source, url) {
  const raw = await fetchPlaylistText(url);
  const channels = parseM3U(raw);
  if (!channels.length) throw new Error('这个链接解析不出频道，确认给的是 m3u / m3u8 清单');

  // 添加/编辑时不逐个实测：一个源几十上百条，<video> 试播要几分钟。
  // 原文先落盘，用户想筛掉死链可以点「设置 → 更新播放源」，那条链路会做实测。
  if (nativeBridge) {
    await nativeBridge.postMessage({ action: 'save', file: source.file, content: raw });
  } else {
    const ov = readPlaylistOverrides();
    ov[source.id] = raw;
    try { localStorage.setItem(PLAYLIST_OVERRIDES_KEY, JSON.stringify(ov)); } catch (e) {}
  }
  return channels.length;
}

async function addCustomSource(name, url) {
  const id = makeSourceId();
  const source = {
    id, name, type: 'custom', builtin: false, enabled: true,
    file: 'playlists/custom-' + id + '.m3u', url, addedAt: Date.now()
  };
  const count = await writePlaylist(source, url);
  source.channelCount = count;
  state.sources.push(source);
  await saveLocalSources(state.sources.filter((x) => !x.builtin));
  await refreshAfterSourceChange();
  return count;
}

/* 编辑自定义源：改名、换链接。链接变了就重新下载清单，没变只改元数据 */
async function updateCustomSource(source, name, url) {
  const urlChanged = url !== source.url;
  let count = source.channelCount;
  if (urlChanged) {
    count = await writePlaylist(source, url);
    // 网页版的旧覆盖快照按 id 存，直接覆盖即可；App 侧是同一个文件名，覆盖写
  }
  source.name = name;
  source.url = url;
  source.channelCount = count;
  await saveLocalSources(state.sources.filter((x) => !x.builtin));
  await refreshAfterSourceChange();
  return { count, urlChanged };
}

async function removeCustomSource(s) {
  state.sources = state.sources.filter((x) => x.id !== s.id);
  const ov = readPlaylistOverrides();
  if (ov[s.id]) { delete ov[s.id]; try { localStorage.setItem(PLAYLIST_OVERRIDES_KEY, JSON.stringify(ov)); } catch (e) {} }
  await saveLocalSources(state.sources.filter((x) => !x.builtin));
  await refreshAfterSourceChange();
  // 清单文件不删：App 侧没有 delete 通道，playlists/custom-*.m3u 留着也占不了多少空间，
  // 而且同名重加还能直接复用
  toast('已删除源「' + s.name + '」');
}

/* 画「设置 → 播放源」的源列表 */
function renderSourceList() {
  const box = $('srcList');
  if (!box) return;
  box.innerHTML = '';

  if (!state.sources.length) {
    const empty = document.createElement('div');
    empty.className = 'src-empty';
    empty.textContent = '还没有任何源。点下面添加一个自定义源，或在 sources.json 里补内置源。';
    box.appendChild(empty);
    return;
  }

  state.sources.forEach((s) => {
    const row = document.createElement('div');
    row.className = 'src-item' + (s.enabled === false ? ' off' : '');

    const main = document.createElement('div');
    main.className = 'src-main';

    const nm = document.createElement('div');
    nm.className = 'src-name';
    nm.appendChild(document.createTextNode(s.name || s.id));
    const tag = document.createElement('span');
    tag.className = 'src-tag' + (s.builtin ? '' : ' custom');
    tag.textContent = s.builtin ? '内置' : '自定义';
    nm.appendChild(tag);
    if (s.default) {
      const d = document.createElement('span');
      d.className = 'src-tag def';
      d.textContent = '默认线路';
      nm.appendChild(d);
    }

    const meta = document.createElement('div');
    meta.className = 'src-meta';
    if (s.enabled === false) {
      meta.textContent = '已停用 · 重新打开后参与聚合';
    } else {
      const n = s.channelCount ? s.channelCount + ' 个频道' : '待加载';
      meta.textContent = n + (s.url ? ' · 支持一键更新' : ' · 仅本地文件');
    }
    main.append(nm, meta);

    const ops = document.createElement('div');
    ops.className = 'src-ops';

    const sw = document.createElement('button');
    sw.className = 'switch';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', String(s.enabled !== false));
    sw.title = s.enabled === false ? '启用这个源' : '停用这个源';
    sw.appendChild(document.createElement('span'));
    sw.addEventListener('click', () => {
      sw.disabled = true;
      toggleSource(s).catch(() => { sw.disabled = false; });
    });
    ops.appendChild(sw);

    if (!s.builtin) {
      const ops2 = document.createElement('div');
      ops2.className = 'src-ops';

      // 编辑：改名 / 换链接。走同一个表单，回填当前值
      const edit = document.createElement('button');
      edit.className = 'src-edit';
      edit.type = 'button';
      edit.textContent = '编辑';
      edit.title = '编辑「' + s.name + '」的名称或链接';
      edit.addEventListener('click', () => {
        if (typeof window.__editSource === 'function') window.__editSource(s);
      });
      ops2.appendChild(edit);

      const del = document.createElement('button');
      del.className = 'src-del';
      del.type = 'button';
      const label = () => { del.textContent = '✕'; del.classList.remove('armed'); del.title = '删除这个源'; };
      label();
      del.addEventListener('click', () => {
        if (!del.classList.contains('armed')) {
          // 第一次点：进入待确认态，3 秒内再点一次才真删
          del.classList.add('armed');
          del.textContent = '确认删除';
          del.title = '再点一次删除「' + s.name + '」';
          clearTimeout(del._t);
          del._t = setTimeout(label, 3000);
          return;
        }
        clearTimeout(del._t);
        del.disabled = true;
        removeCustomSource(s).catch(() => { del.disabled = false; label(); });
      });
      ops2.appendChild(del);
      ops.appendChild(ops2);
    }

    row.append(main, ops);
    box.appendChild(row);
  });
}

function bindSourceManager(syncers) {
  const form = $('srcForm');
  const msg = $('srcMsg');
  const nameEl = $('srcName');
  const urlEl = $('srcUrl');
  const submit = $('srcSubmit');
  const toggle = $('srcAddToggle');
  if (!form || !toggle || !submit) return;

  // 编辑态：正在改哪个源。null = 新增模式
  let editing = null;

  const setFormOpen = (open, source) => {
    form.hidden = !open;
    editing = open ? (source || null) : null;
    toggle.textContent = open ? '收起' : '＋ 添加自定义源';
    if (open) {
      msg.textContent = '';
      nameEl.value = source ? source.name : '';
      urlEl.value = source ? source.url : '';
      submit.textContent = source ? '保存' : '添加';
      nameEl.focus();
    } else {
      nameEl.value = '';
      urlEl.value = '';
      submit.textContent = '添加';
    }
  };
  toggle.addEventListener('click', () => setFormOpen(form.hidden));
  $('srcCancel').addEventListener('click', () => setFormOpen(false));
  // 行内的 ✎ 也走这个表单；渲染层通过 window.__editSource 触发
  window.__editSource = (source) => setFormOpen(true, source);

  submit.addEventListener('click', async () => {
    const name = nameEl.value.trim();
    const url = urlEl.value.trim();
    if (!name) { msg.textContent = '先给这个源起个名字'; nameEl.focus(); return; }
    if (!/^https?:\/\//i.test(url)) { msg.textContent = '链接要以 http:// 或 https:// 开头'; urlEl.focus(); return; }
    // 查重时排除自己：编辑不改链接是合法操作
    if (state.sources.some((s) => s !== editing && s.url === url)) {
      msg.textContent = '这个链接已经加过了';
      return;
    }

    submit.disabled = true;
    msg.textContent = editing && url !== editing.url ? '重新下载清单…' : '下载清单…';
    try {
      if (editing) {
        const { count, urlChanged } = await updateCustomSource(editing, name, url);
        setFormOpen(false);
        toast(urlChanged
          ? '已更新源「' + name + '」：' + count + ' 个频道'
          : '已改名「' + name + '」');
      } else {
        const n = await addCustomSource(name, url);
        setFormOpen(false);
        toast('已添加源「' + name + '」：' + n + ' 个频道');
      }
    } catch (e) {
      // 网页/PWA 最常见的失败是跨域（源站不给 Access-Control-Allow-Origin），
      // 这里把话说清楚，免得以为是链接写错了
      const text = String((e && e.message) || e);
      msg.textContent = (editing ? '保存失败：' : '添加失败：') + text +
        (/Failed to fetch|NetworkError|跨域/i.test(text) ? '（源站不允许跨域，App 内添加不受此限制）' : '');
    }
    submit.disabled = false;
  });

  renderSourceList();
  if (syncers) syncers.push(renderSourceList);
}


/* 恢复上次频道：记住 源 + 频道URL，启动后静默重放 */
function rememberChannel() {
  if (!state.current || !state.activeSource) return;
  try {
    localStorage.setItem('kaitai-last', JSON.stringify({
      src: state.activeSource.id, url: state.current.url,
    }));
  } catch (e) {}
}

async function restoreLastChannel() {
  if (!settings.resume) return false;
  let last = null;
  try { last = JSON.parse(localStorage.getItem('kaitai-last') || 'null'); } catch (e) {}
  if (!last || !last.url) return false;

  // 频道视图：直接在聚合表里找这条直链，播放
  // 在聚合表里按直链找回上次播放的频道
  if (!aggLoaded) await loadAllSources();
  for (const a of state.aggregated) {
    const it = a.items.find((x) => x.ch.url === last.url);
    if (it) {
      playChannel(it.ch, it.src);
      return true;
    }
  }
  return false;
}

/* 一键更新源：只有 app 内、且至少一个源带远程地址时才出现
 *
 * 分工：原生负责下载列表 + 写文件；探活放在这里用 <video> 实测。
 * 原因：App 自己发的 http:// 请求会被 ATS 拦（-1022），而 WebKit 加载 http 媒体流是放行的；
 * 且 video 反映的是真实解码能力，比 HTTP 探活准（FLV 能返回 200 但播不了）。
 */
function setupUpdateButton() {
  const st = $('updStatus');
  // 自建源现在也带 url（服务端精选清单），一并纳入更新范围——原先按 local 排除，
  // 导致「服务端补了 CCTV-5/6，App 里永远看不到」，这是 11-24 那次事故的根因
  // 停用的源不参与：用户点「更新源」是刷新正在用的清单，没必要把 667 条的全量源也拉一遍
  const remote = enabledSources().filter((s) => s.url);

  const run = async (ev) => {
    const btnEl = ev && ev.currentTarget;
    if (btnEl) btnEl.disabled = true;
    if (!remote.length) { st.textContent = '没有可更新的远程源'; if (btnEl) btnEl.disabled = false; return; }
    const started = Date.now();
    try {
      await (nativeBridge ? runUpdate(remote, st) : runUpdateWeb(remote, st));
      st.textContent += ' · 用时 ' + Math.round((Date.now() - started) / 1000) + ' 秒';
      // 清单文件被覆盖了，聚合结果整份作废——原先走 selectSource 只重读当前源，
      // 而列表早就不看 state.channels 了，结果是「更新成功但界面还是旧频道」
      await refreshAfterSourceChange();
    } catch (e) {
      st.textContent = '更新失败：' + ((e && e.message) || e);
    }
    if (btnEl) btnEl.disabled = false;
  };

  // macOS App：设置面板触发用的隐藏按钮（原生桥 download/save 链路）
  const btn = $('update');
  if (nativeBridge && remote.length) btn.addEventListener('click', run);

  // 三端可见按钮（侧边栏底部，齿轮旁）：App 走原生桥，网页/PWA 走前端管线
  $('updSourcesBtn').addEventListener('click', run);
}

/* 内置源远程更新失败时的回落计数（2026-12-01）：
 * 读随包清单（App 内即包内文件，经本地静态服务下发），解析出频道数；
 * 非内置源或清单不可读返回 0，调用方继续走失败文案 */
async function builtinFallbackCount(src) {
  if (!src || !src.builtin || !src.file) return 0;
  try {
    const res = await fetch('./' + src.file, { cache: 'no-store' });
    if (!res.ok) return 0;
    return parseM3U(await res.text()).length;
  } catch (e) { return 0; }
}

async function runUpdate(remote, st) {
  st.textContent = '下载列表…';
  const dl = await nativeBridge.postMessage({
    action: 'download',
    urls: remote.map((s) => s.url)
  });
  const texts = (dl && dl.texts) || {};
  const errs = (dl && dl.errors) || {};

  const parts = [];
  for (const src of remote) {
    const raw = texts[src.url];
    if (!raw) {
      // 内置源兜底（2026-12-01）：远程清单还没上线/下载失败时回落随包清单，
      // 不落盘（内容与包内一致，写了也是白写），别让按钮报吓人的 404
      const n = await builtinFallbackCount(src);
      if (n) { parts.push(src.name + ' ' + n + ' 条（随包清单，远程暂未上线）'); continue; }
      parts.push(src.name + ' 失败：' + (errs[src.url] || '没有内容'));
      continue;
    }
    const channels = parseM3U(raw);
    if (!channels.length) {
      parts.push(src.name + ' 失败：解析不出频道');
      continue;
    }

    // trusted 源（服务端已逐条抓帧验过）直接采用原文，跳过客户端实测：
    // 组播 http 源在 WebKit 里首帧慢，7 秒超时会误杀好链路
    let m3u = raw;
    if (!src.trusted) {
      const kept = await probeChannels(channels, (done, total) => {
        st.textContent =
          '正在实测 ' + src.name + '：' + done + '/' + total + '（点开就能播的才留下）';
      });
      m3u = buildM3U(kept, src.name);
      parts.push(src.name + ' ' + channels.length + ' → ' + kept.length + ' 条');
    } else {
      parts.push(src.name + ' ' + channels.length + ' 条（服务端已验，跳过实测）');
    }

    await nativeBridge.postMessage({ action: 'save', file: src.file, content: m3u });
  }
  st.textContent = parts.join('｜');
}

/* ---------- 启动静默同步：服务端精选源（self）----------
 *
 * 背景（2026-11-24）：服务端补了 CCTV-5/5+/6，但 App 内置清单是打包快照，
 * 用户在 App 里点「更新源」也拉不到自建源（当时没有 url、被 local 过滤掉），
 * 结果「源更新了，界面看不到」。现在自建源带 url + sync，启动时静默比对
 * 服务端清单，内容不一致就落盘重绘，不再依赖重新打包。
 */
async function syncTrustedSources() {
  if (!nativeBridge) return false;
  const targets = enabledSources().filter((s) => s.sync && s.url && s.trusted);
  if (!targets.length) return false;

  let changed = 0;
  let lastCount = 0;
  let lastName = '';
  for (const src of targets) {
    try {
      const cur = await fetch('./' + src.file, { cache: 'no-store' })
        .then((r) => (r.ok ? r.text() : ''))
        .catch(() => '');
      const dl = await nativeBridge.postMessage({ action: 'download', urls: [src.url] });
      const raw = dl && dl.texts && dl.texts[src.url];
      if (!raw) continue;
      if (samePlaylist(cur, raw)) continue;
      await nativeBridge.postMessage({ action: 'save', file: src.file, content: raw });
      changed += 1;
      lastCount = parseM3U(raw).length;
      lastName = src.name;
    } catch (e) {
      /* 静默失败：没网/服务端异常都不能影响启动 */
    }
  }
  if (!changed) return false;

  toast(lastName + '源已同步最新清单：' + lastCount + ' 条');
  aggLoaded = false;
  await loadAllSources();
  renderGroups();
  renderList();
  return true;
}

/* 两份 m3u 的「频道集合」是否一致（忽略注释行、顺序、时间戳） */
function samePlaylist(a, b) {
  const key = (text) =>
    parseM3U(text)
      .map((c) => c.name + '|' + c.url)
      .sort()
      .join('\n');
  return key(a) === key(b);
}

/* 轻提示：右下角浮出，4 秒淡出 */
function toast(text) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('on'), 4000);
}

/* ---------- 网页/PWA 的更新源：无原生桥，fetch + <video> 实测 + 存 localStorage ---------- */
/* 保存的列表按设备隔离（本机浏览器专用），加载时覆盖服务器上的 playlists 文件 */

/* v2：换源后旧覆盖快照不再复用，强制以部署清单为准（旧 key 数据留作回滚存档） */
const PLAYLIST_OVERRIDES_KEY = 'kaitai-playlist-overrides-v2';

function readPlaylistOverrides() {
  try { return JSON.parse(localStorage.getItem(PLAYLIST_OVERRIDES_KEY) || '{}'); }
  catch (e) { return {}; }
}

async function runUpdateWeb(remote, st) {
  const overrides = readPlaylistOverrides();
  const parts = [];
  for (const src of remote) {
    st.textContent = '下载 ' + src.name + '…';
    let raw = '';
    let errMsg = '';
    try {
      const res = await fetch(src.url, { cache: 'no-store' });
      raw = res.ok ? await res.text() : '';
      if (!raw) errMsg = 'HTTP ' + res.status;
    } catch (e) {
      errMsg = '下载被拒（跨域/网络）';
    }
    // 内置源兜底（2026-12-01）：远程未上线时回落随包清单，不写 override
    if (!raw && errMsg) {
      const n = await builtinFallbackCount(src);
      if (n) { parts.push(src.name + ' ' + n + ' 条（随包清单，远程暂未上线）'); continue; }
    }
    if (!raw) { parts.push(src.name + ' 失败：' + errMsg); continue; }

    const channels = parseM3U(raw);
    if (!channels.length) {
      parts.push(src.name + ' 失败：解析不出频道');
      continue;
    }

    if (src.trusted) {
      overrides[src.id] = raw;
      parts.push(src.name + ' ' + channels.length + ' 条（服务端已验，跳过实测）');
    } else {
      const kept = await probeChannels(channels, (done, total) => {
        st.textContent =
          '正在实测 ' + src.name + '：' + done + '/' + total + '（点开就能播的才留下）';
      });
      overrides[src.id] = buildM3U(kept, src.name);
      parts.push(src.name + ' ' + channels.length + ' → ' + kept.length + ' 条');
    }
    try {
      localStorage.setItem(PLAYLIST_OVERRIDES_KEY, JSON.stringify(overrides));
    } catch (e) {
      throw new Error('本地存储空间不足，无法保存更新结果');
    }
  }
  st.textContent = parts.join('｜');
}

/* 在真实播放器里逐个试播，返回能出画面的频道 */
function probeChannels(channels, onProgress) {
  const CONC = 8;
  const TMO = 7000;
  return new Promise((resolve) => {
    const kept = [];
    let next = 0;
    let live = 0;
    let done = 0;

    const pump = () => {
      while (live < CONC && next < channels.length) {
        const ch = channels[next++];
        live += 1;
        probeOne(ch, TMO).then((ok) => {
          if (ok) kept.push(ch);
          live -= 1;
          done += 1;
          if (onProgress) onProgress(done, channels.length);
          if (done === channels.length) resolve(kept);
          else pump();
        });
      }
    };
    pump();
  });
}

function probeOne(ch, timeout) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    let fin = false;
    const finish = (ok) => {
      if (fin) return;
      fin = true;
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
      } catch (e) {}
      resolve(ok);
    };
    v.addEventListener('playing', () => finish(v.videoWidth > 0));
    v.addEventListener('loadeddata', () => {
      if (v.videoWidth > 0) finish(true);
    });
    v.addEventListener('error', () => finish(false));
    setTimeout(() => finish(v.videoWidth > 0), timeout);
    v.src = ch.url;
    v.load();
    v.play().catch(() => {});
  });
}

/* 把频道数组还原成 m3u，保留台标和分组 */
function buildM3U(channels, sourceName) {
  const seen = new Set();
  const lines = ['#EXTM3U'];
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  lines.push('# updated ' + stamp + ' · ' + sourceName + ' · 实测可播 ' + channels.length + ' 条');
  for (const c of channels) {
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    const attrs = ['tvg-name="' + (c.name || '') + '"'];
    if (c.logo) attrs.push('tvg-logo="' + c.logo + '"');
    if (c.group) attrs.push('group-title="' + c.group + '"');
    lines.push('#EXTINF:-1 ' + attrs.join(' ') + ',' + (c.name || ''));
    lines.push(c.url);
  }
  return lines.join('\n') + '\n';
}

/* 探测本机装了哪个外部播放器，有才显示按钮，并把名字写进文案 */
async function setupExternalButton() {
  const btn = $('player');
  externalPlayers = await probePlayers();
  if (!externalPlayers.length) {
    btn.hidden = true;
    return;
  }
  btn.hidden = false;
  btn.disabled = true;
  btn.textContent = '用 ' + externalPlayers[0] + ' 打开';
  btn.title =
    '检测到：' + externalPlayers.join(' / ') + '。点一下把这个直链交给它播放，流量走你本机。';

  btn.addEventListener('click', async () => {
    const ch = state.current;
    if (!ch) return;
    btn.disabled = true;
    const used = await openInExternal(ch.url);
    btn.disabled = false;
    if (used) {
      setOverlay('已交给 ' + used, '播放器已在新窗口起播，本窗口可以留着或关掉。', false);
    } else {
      setOverlay(
        '没有可用的外部播放器',
        '装一个 IINA 或 VLC（brew install --cask iina），装好后重开本 app 即可。',
        true
      );
    }
  });
}


/* ---------- 载入播放列表 ---------- */
/* 原先这里有一个 selectSource(src)：按源单独读清单、单独渲染分组。
 * 2026-11-30 播放源视图移除后，侧边栏只走跨源聚合（loadAllSources + renderGroups），
 * 这个函数的产物 state.channels / state.groups 已经没人读了 —— 保留它只会让
 * 「更新源之后界面不刷新」这类 bug 反复出现，故删除。 */

/* 分类行顺序（2026-12-01 需求）：
 *   ① 自定义源贡献的分类，按源顺序/出现顺序原样靠前 —— 用户自己定的分类优先
 *   ② 央视频：固定在自定义分类之后，组内频道按 CCTV 台号 1→17
 *   ③ 其余分类按「热度」＝该分类下的频道条数降序（条数相同保持出现顺序）
 *   「全部频道」由 renderGroups 固定放最末。
 * 注意 cat 名可能同时被自定义源和内置源产出（比如两边都有「卫视」），
 * 只要有一个自定义源用了它，就按自定义分类处理。 */
function categoryOrder() {
  const cats = [];
  const count = new Map();
  state.aggregated.forEach((a) => {
    if (cats.indexOf(a.cat) < 0) cats.push(a.cat);
    count.set(a.cat, (count.get(a.cat) || 0) + 1);
  });
  const custom = cats.filter((c) => state.customCats.has(c));
  const rest = cats.filter((c) => !state.customCats.has(c) && c !== CNY_CAT);
  rest.sort((a, b) => (count.get(b) || 0) - (count.get(a) || 0));
  const out = custom.slice();
  if (cats.indexOf(CNY_CAT) >= 0 && !state.customCats.has(CNY_CAT)) out.push(CNY_CAT);
  return out.concat(rest);
}

/* 侧边栏第二区：分类行（收藏 / 最近观看 / 上游分组 / 全部） */
function renderGroups() {
  const box = $('groups');
  box.innerHTML = '';

  const mk = (label, val, n) => {
    const b = document.createElement('button');
    b.className = 'gitem' + (state.activeCat === val ? ' on' : '');
    b.innerHTML =
      '<span class="gname">' + escapeHtml(label) + '</span>' +
      '<span class="gn">' + n + '</span>';
    b.addEventListener('click', () => {
      state.activeCat = val;
      box.querySelectorAll('.gitem').forEach((x) => x.classList.toggle('on', x === b));
      renderList();
    });
    box.appendChild(b);
  };

  mk(FAV_CAT, FAV_CAT, state.favs.length);
  // 「只看收藏」开着时，分类行数字要跟着过滤 —— 否则出现「写着最近观看 13、
  // 点进去只有 3 条」的矛盾（2026-11-30 用户反馈的正是这个）
  const favOnly = !!settings.favOnly;
  const nOf = (list) => list.filter((a) => !favOnly || isFav(a.cat, a.name)).length;
  mk(HIS_CAT, HIS_CAT, nOf(historyRows()));

  const order = categoryOrder();
  // 一次算出所有分类的「按当前过滤口径可见的条数」，选中态兜底和画行都用这一份
  const counts = new Map();
  order.forEach((c) => counts.set(c, nOf(state.aggregated.filter((a) => a.cat === c))));

  // 当前分类不可见就跳到第一个还有内容的分类。两种情况会踩到：
  // ① 源被删/停用，分类整个没了；②「只看收藏」开着，把这分类过滤成 0 条。
  // 不跳的话界面会出现「分类行里找不到选中项、列表又是空的」，用户看不出为什么。
  const isRealCat = state.activeCat && state.activeCat !== FAV_CAT && state.activeCat !== HIS_CAT;
  if (isRealCat && !(counts.get(state.activeCat) > 0)) {
    state.activeCat = order.find((c) => counts.get(c) > 0) || '';
  }

  order.forEach((c) => {
    const n = counts.get(c) || 0;
    if (n > 0) mk(c, c, n);
  });
  mk('全部频道', '', nOf(state.aggregated));
}

/* 列表渲染统一入口：播放源视图已移除（2026-11-30），只走跨源聚合的频道列表 */
function renderList() {
  return renderChannelList();
}

/* 频道视图：跨源聚合列表。点行直接播（默认源优先），换源走信息条上的线路按钮 */
/* 最近观看 → 当前聚合条目的映射（列表渲染与分类计数共用，口径必须一致）。
 * 历史里存的是「当时那个台的 cat + name + url」，清单更新后分组可能改名、频道可能下架，
 * 严格按 cat+name 匹配会大面积落空（表现为点进「最近观看」空空荡荡）。三级匹配，
 * 最后兜底用历史自身造一行 —— 保证「看过的一定还看得见」。（2026-11-30 修） */
function historyRows() {
  const seen = new Set();
  const out = [];
  state.history.forEach((h) => {
    let a = state.aggregated.find((x) => x.cat === h.cat && x.name === h.name);
    if (!a) a = state.aggregated.find((x) => normName(x.name) === normName(h.name));
    if (!a) a = state.aggregated.find((x) => x.items.some((it) => it.ch.url === h.url));
    if (a) {
      const k = a.cat + '|' + a.name;
      if (seen.has(k)) return;
      seen.add(k);
      out.push(a);
      return;
    }
    const k = 'h|' + h.cat + '|' + h.name;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({
      name: h.name, cat: h.cat || '', logo: '', fallbackLogo: '', fromHistory: true,
      items: [{ src: { id: 'history', name: '历史' },
                ch: { name: h.name, url: h.url, group: h.cat || '', logo: '' } }]
    });
  });
  return out;
}

function renderChannelList() {
  const q = $('q').value.trim().toLowerCase();
  const cat = state.activeCat;
  let rows;
  if (cat === HIS_CAT) {
    rows = historyRows();
    if (q) rows = rows.filter((a) => a.name.toLowerCase().includes(q));
  } else {
    rows = state.aggregated.filter((a) => {
      if (cat === FAV_CAT ? !isFav(a.cat, a.name) : (cat && a.cat !== cat)) return false;
      if (q && !a.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  // 「只看收藏」：在分类/搜索的基础结果上再收敛一层（收藏分组本身已是收藏，不用再过滤）
  if (settings.favOnly && cat !== FAV_CAT) {
    rows = rows.filter((a) => isFav(a.cat, a.name));
  }

  // 「频道按名称排序」（设置开关，2026-12-01）：默认保持清单原始顺序
  if (settings.nameSort) {
    rows = [...rows].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  }

  // 节目搜索（2026-12-01）：频道名没命中的频道，再按节目单搜节目名。
  // 口径：正在播 + 之后开播的节目（stop > now），取每个频道最近一条命中；
  // 频道名命中的排前面，节目命中的追加在后，meta 行显示「HH:MM 节目名」。
  let progHits = [];
  if (q && state.epg) {
    const nameHit = new Set(rows.map((a) => a.cat + '|' + a.name));
    const pool = state.aggregated.filter((a) => {
      if (cat === FAV_CAT ? !isFav(a.cat, a.name) : (cat && a.cat !== cat)) return false;
      if (settings.favOnly && cat !== FAV_CAT && !isFav(a.cat, a.name)) return false;
      return !nameHit.has(a.cat + '|' + a.name);
    });
    const nowTs = Date.now();
    for (const a of pool) {
      const pick = pickDefaultItem(a);
      const key = epgKey(pick.ch.tvgId, pick.ch.name || a.name);
      const plist = state.epg.map.get(key) || state.epg.map.get(normName(a.name)) || [];
      const hit = plist.find((p) => p.stop > nowTs && p.title.toLowerCase().includes(q));
      if (hit) progHits.push({ a, hit });
      if (progHits.length >= 50) break;   // 上限：防止全网同名节目刷屏
    }
  }

  const box = $('list');
  const frag = document.createDocumentFragment();
  state.visibleRows = [];

  // 行构建：频道名命中与节目命中共用（metaOverride = 节目搜索时显示命中的节目信息）
  const buildRow = (a, metaOverride) => {
    const pick = pickDefaultItem(a);
    state.visibleRows.push({ ch: pick.ch, src: pick.src });
    const playing = state.current && a.items.some((it) => it.ch.url === state.current.url);

    const btn = document.createElement('button');
    btn.className = 'chan' + (playing ? ' on' : '');

    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.style.visibility = 'hidden';
    img.addEventListener('load', () => { img.style.visibility = 'visible'; });
    // 高清台标加载失败时回退到源里带的 logo
    img.addEventListener('error', () => {
      if (a.fallbackLogo && img.dataset.stage !== 'fb') {
        img.dataset.stage = 'fb';
        img.src = a.fallbackLogo;
      } else {
        img.style.visibility = 'hidden';
      }
    });
    if (a.logo) img.src = a.logo;

    const col = document.createElement('div');
    col.className = 'col';
    const nm = document.createElement('div');
    nm.className = 'nm';
    nm.textContent = a.name;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = metaOverride || a.cat;   // 默认显示分类；节目命中显示「HH:MM 节目名」
    col.append(nm, meta);

    // 收藏星标
    const fav = isFav(a.cat, a.name);
    const star = document.createElement('span');
    star.className = 'fav' + (fav ? ' on' : '');
    star.textContent = fav ? '★' : '☆';
    star.title = fav ? '取消收藏' : '收藏';
    star.addEventListener('click', (ev) => {
      ev.stopPropagation();
      toggleFav(a.cat, a.name);
    });

    btn.append(img, col, star);
    btn.addEventListener('click', () => playChannel(pick.ch, pick.src));
    frag.appendChild(btn);
  };

  rows.forEach((a) => buildRow(a, ''));
  // 节目命中的频道追加在频道名命中之后（同频道不重复：nameHit 已排除）
  for (const { a, hit } of progHits) {
    const on = hit.start <= Date.now();
    buildRow(a, (on ? '正在播 ' : '即将播 ') + hm(hit.start) + ' ' + hit.title);
  }

  box.innerHTML = '';
  box.appendChild(frag);

  // 一条都没有时把原因说清楚。最常见的是「只看收藏」开着、当前分类里一个收藏的台都没有，
  // 光看「显示 0 / 667」完全猜不到为什么（2026-11-30 用户就是这么被卡住的）
  if (!rows.length && settings.favOnly && cat !== FAV_CAT) {
    $('count').textContent = '只看收藏已开，当前分类没有收藏的台 · 共 ' + state.aggregated.length + ' 个频道';
  } else if (!rows.length && q && !progHits.length) {
    $('count').textContent = '没有匹配「' + $('q').value.trim() + '」的频道或节目';
  } else if (q && progHits.length) {
    $('count').textContent = '频道 ' + rows.length + ' · 节目匹配 ' + progHits.length + '（正在播/即将播）';
  } else {
    $('count').textContent =
      '显示 ' + rows.length + ' / ' + state.aggregated.length + ' 个频道';
  }

  const cur = box.querySelector('.chan.on');
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}

/* ============================================================
   收藏 / 最近观看
   键用「分组+频道名」而不是 tvg-id —— 订阅刷新后 tvg-id 可能变，名称稳定得多
   ============================================================ */
const FAV_KEY = 'kaitai-favs-v1';
const HIS_KEY = 'kaitai-history-v1';
const FAV_CAT = '★ 收藏';
const HIS_CAT = '↺ 最近观看';

/* 收藏 / 最近观看的持久化（2026-11-30 改造）
 *
 * 原来只存 localStorage：WKWebView 的 data store 不在 App 包内，重装 / 换
 * bundle id / 清缓存都会丢，用户反馈「更新应用就没了」。
 * 现在改为**磁盘文件为权威副本**：
 *   ~/Library/Application Support/IPTVWeb/playlists/user-prefs.json
 * 这个目录是 App 明确声明的「用户数据」区（contentRoot 走包内前端，只有
 * playlists/ 作为 overlay 可写），版本更新替换的是包内前端，不会碰它。
 * localStorage 降级为缓存：读盘失败（网页版没有原生桥）时仍可正常工作。
 */
const PREFS_FILE = 'user-prefs.json';

function loadPrefs() {
  try { state.favs = JSON.parse(localStorage.getItem(FAV_KEY) || '[]') || []; } catch (e) { state.favs = []; }
  try { state.history = JSON.parse(localStorage.getItem(HIS_KEY) || '[]') || []; } catch (e) { state.history = []; }
}

/* 落盘：切台会连续触发 recordHistory，用 400ms 节流合并写入 */
let prefsFlushTimer = null;
function flushPrefsToDisk() {
  if (!nativeBridge) return;   // 网页版没有原生桥，保持 localStorage 单轨
  const payload = JSON.stringify({
    v: 1,
    favs: state.favs,
    history: state.history,
    updatedAt: Date.now()
  }, null, 2);
  nativeBridge.postMessage({ action: 'save', file: PREFS_FILE, content: payload }).catch(() => {});
}

function savePrefs() {
  try {
    localStorage.setItem(FAV_KEY, JSON.stringify(state.favs));
    localStorage.setItem(HIS_KEY, JSON.stringify(state.history));
  } catch (e) { /* 隐私模式下忽略 */ }
  clearTimeout(prefsFlushTimer);
  prefsFlushTimer = setTimeout(flushPrefsToDisk, 400);
}

/* 启动时把磁盘副本读回来。
 * - 文件不存在（首次运行新版本）→ 把 localStorage 现有内容写过去，完成迁移
 * - 文件存在 → 以文件为准
 * - 文件里某个数组为空、本地非空 → 认定为异常（被清空），保留本地并回写，避免误删收藏
 */
async function syncPrefsFromDisk() {
  if (!nativeBridge) return false;
  let disk = null;
  try {
    const res = await fetch('./playlists/' + PREFS_FILE, { cache: 'no-store' });
    if (res.ok) disk = await res.json();
  } catch (e) { /* 读不到按不存在处理 */ }

  if (!disk) {
    if (state.favs.length || state.history.length) flushPrefsToDisk();
    return false;
  }

  const diskFavs = Array.isArray(disk.favs) ? disk.favs : [];
  const diskHist = Array.isArray(disk.history) ? disk.history : [];
  let changed = false;
  let needWriteBack = false;

  if (diskFavs.length || !state.favs.length) {
    if (JSON.stringify(diskFavs) !== JSON.stringify(state.favs)) {
      state.favs = diskFavs;
      changed = true;
    }
  } else {
    needWriteBack = true;
  }
  if (diskHist.length || !state.history.length) {
    if (JSON.stringify(diskHist) !== JSON.stringify(state.history)) {
      state.history = diskHist;
      changed = true;
    }
  } else {
    needWriteBack = true;
  }

  if (needWriteBack) flushPrefsToDisk();

  if (changed) {
    try {
      localStorage.setItem(FAV_KEY, JSON.stringify(state.favs));
      localStorage.setItem(HIS_KEY, JSON.stringify(state.history));
    } catch (e) {}
    renderGroups();
    renderList();
  }
  return changed;
}
const favKeyOf = (cat, name) => cat + '::' + name;
const isFav = (cat, name) => state.favs.includes(favKeyOf(cat, name));

function toggleFav(cat, name) {
  const k = favKeyOf(cat, name);
  const i = state.favs.indexOf(k);
  if (i >= 0) state.favs.splice(i, 1); else state.favs.push(k);
  savePrefs();
  renderGroups();
  renderList();
}

function recordHistory(cat, name, url) {
  state.history = state.history.filter((h) => !(h.cat === cat && h.name === name));
  state.history.unshift({ cat, name, url, ts: Date.now() });
  if (state.history.length > 30) state.history.length = 30;
  savePrefs();
}

/* ============================================================
   节目单（EPG）：清单头 x-tvg-url 指向的 XMLTV，30 分钟内存缓存
   ============================================================ */
const EPG_TTL = 30 * 60 * 1000;

function epgAddress() {
  return (state.playlistMeta && state.playlistMeta.tvgUrl) ||
    'https://fastly.jsdelivr.net/gh/fanmingming/live@master/e.xml';
}

/* XMLTV 时间：20261124001500 +0800 → 本地时间戳 */
function epgTime(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(String(s || ''));
  if (!m) return 0;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

async function loadEpg(force) {
  if (!force && state.epg && Date.now() - state.epg.fetchedAt < EPG_TTL) return state.epg;
  const res = await fetch(epgAddress(), { cache: 'no-store' });
  if (!res.ok) throw new Error('EPG HTTP ' + res.status);
  const doc = new DOMParser().parseFromString(await res.text(), 'text/xml');
  const map = new Map();
  doc.querySelectorAll('programme').forEach((node) => {
    const ch = node.getAttribute('channel');
    const start = epgTime(node.getAttribute('start'));
    const stop = epgTime(node.getAttribute('stop'));
    if (!ch || !start || !stop) return;
    const tn = node.querySelector('title');
    const k = normName(ch);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push({ start, stop, title: tn ? tn.textContent.trim() : '' });
  });
  // 内存裁剪：XMLTV 全量约 7 天 × 116 频道，数万条节目对象常驻 JS 堆。
  // 节目单面板（整档渲染 + 已播回看）最多用到现在往前 12 小时，
  // 预约/录制对齐用的也是近几天 → 过滤到 [now-12h, now+6d]，堆减一半以上。
  const keepFrom = Date.now() - 12 * 3600 * 1000;
  const keepTo = Date.now() + 6 * 24 * 3600 * 1000;
  map.forEach((list, key) => {
    list.sort((a, b) => a.start - b.start);
    map.set(key, list.filter((p) => p.stop > keepFrom && p.start < keepTo));
  });
  state.epg = { map, fetchedAt: Date.now() };
  return state.epg;
}

const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
const hm = (ts) => { const d = new Date(ts); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };

/* EPG 匹配键（全站统一，之前 8 处各写一遍）：先 tvg-id（清单已对齐 fanmingming
   e.xml 的 id，如 CCTV1综合→CCTV1），再退频道显示名（卫视类两者本就一致；
   4K 后缀会被 normName 归一化掉） */
const epgKey = (tvgId, name) => normName(tvgId) || normName(name);

function catchupTemplate() {
  const t = state.playlistMeta && state.playlistMeta.catchupSource;
  return t || '?playbackbegin=${(b)yyyyMMddHHmmss}&playbackend=${(e)yyyyMMddHHmmss}';
}
function stamp(ts) {
  const d = new Date(ts);
  return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
    pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}
function catchupUrl(ch, start, stop) {
  return ch.url + catchupTemplate()
    .replace(/\$\{\(b\)[^}]*\}/g, stamp(start))
    .replace(/\$\{\(e\)[^}]*\}/g, stamp(stop));
}
/* 频道级 catchup="none" 优先；否则看清单头是否声明了 append 回看 */
function channelSupportsCatchup(ch) {
  if (ch && ch.catchup) return ch.catchup !== 'none';
  return (state.playlistMeta && state.playlistMeta.catchup) === 'append';
}

/* 回看能力探测：清单头声明 append 不代表回放端真支持。
 * 实测 akira relay 会忽略 playbackbegin/playseek，直接回直播清单 —— 用一次请求验证：
 * 返回清单首片时间贴近请求起点（±3 分钟）才算真回看，结果缓存 24 小时 */
const CATCHUP_PROBE_KEY = 'kaitai-catchup-probe-v1';
let catchupProbe = null;

async function probeCatchup(ch) {
  try {
    const c = JSON.parse(localStorage.getItem(CATCHUP_PROBE_KEY) || 'null');
    if (c && typeof c.ok === 'boolean' && Date.now() - c.at < 24 * 3600 * 1000) return c.ok;
  } catch (e) { /* 忽略 */ }
  const start = Date.now() - 10 * 60 * 1000;
  const stop = start + 5 * 60 * 1000;
  let ok = false;
  try {
    const res = await fetch(catchupUrl(ch, start, stop), { cache: 'no-store' });
    if (res.ok) {
      const txt = await res.text();
      const m = /#EXT-X-PROGRAM-DATE-TIME:(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(txt);
      if (m) {
        const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
        ok = Math.abs(t - start) < 3 * 60 * 1000;
      }
    }
  } catch (e) { ok = false; }
  try { localStorage.setItem(CATCHUP_PROBE_KEY, JSON.stringify({ ok, at: Date.now() })); } catch (e) {}
  return ok;
}

async function catchupSupported(ch) {
  if (!channelSupportsCatchup(ch)) return false;
  if (catchupProbe !== null) return catchupProbe;
  catchupProbe = await probeCatchup(ch);
  return catchupProbe;
}

function epgRowHtml(p, cls, canReplay, now) {
  let bar = '';
  if (cls === 'now') {
    const pct = Math.max(0, Math.min(100, ((now - p.start) / (p.stop - p.start)) * 100));
    bar = '<span class="epg-bar"><i style="width:' + pct.toFixed(1) + '%"></i></span>';
  }
  const clickable = cls === 'past' && canReplay;
  const attr = clickable ? ' data-start="' + p.start + '" data-stop="' + p.stop + '"' : '';
  const tag = cls === 'now' ? '<span class="epg-tag live">直播中</span>'
    : (clickable ? '<span class="epg-tag re">回看</span>' : '');
  // 录制按钮（App 内）：当前/未来节目可「录一次」或「每天自动录」（2026-12-02）
  const recBtns = (REC_SUPPORT && cls !== 'past')
    ? '<span class="epg-rec">' +
      '<button class="epg-rec-btn" data-rec="once" data-s="' + p.start + '" data-e="' + p.stop + '"' +
      ' data-t="' + escapeHtml(p.title || '') + '" title="录制这一档节目">录</button>' +
      '<button class="epg-rec-btn day" data-rec="daily" data-s="' + p.start + '" data-e="' + p.stop + '"' +
      ' data-t="' + escapeHtml(p.title || '') + '" title="每天到点自动录这一档（按节目标题对齐）">每天</button>' +
      '</span>'
    : '';
  return '<div class="epg-row ' + cls + '"' + attr + '>' +
    '<time>' + hm(p.start) + '</time>' +
    '<span class="epg-t">' + escapeHtml(p.title || '—') + '</span>' + bar + tag + recBtns + '</div>';
}

let epgSeq = 0;
async function renderEpg() {
  const box = $('epg');
  if (!box || box.hidden) return;
  const cur = state.current;
  if (!cur) { box.innerHTML = '<div class="epg-empty">选择频道后显示节目单</div>'; return; }
  const seq = ++epgSeq;
  box.innerHTML = '<div class="epg-head"><span>节目单 · ' + escapeHtml(cur.name) +
    '</span><span class="epg-sub">加载中…</span></div>';
  let epg;
  try {
    epg = await loadEpg();
  } catch (e) {
    if (seq === epgSeq) {
      box.innerHTML = '<div class="epg-head"><span>节目单</span><span class="epg-sub">加载失败 ' +
        escapeHtml(String(e.message || e)) + '</span></div>';
    }
    return;
  }
  if (seq !== epgSeq) return;
  // 匹配键两级：先 tvg-id（清单里已对齐 fanmingming e.xml 的 id，如 CCTV1综合→CCTV1），
  // 再退频道显示名（卫视类两者本就一致；4K 后缀会被 normName 归一化掉）
  const list = epg.map.get(epgKey(cur.tvgId, cur.name)) || [];
  if (!list.length) {
    box.innerHTML = '<div class="epg-head"><span>节目单 · ' + escapeHtml(cur.name) +
      '</span><span class="epg-sub">暂无数据</span></div>';
    return;
  }
  const now = Date.now();
  const curIdx = list.findIndex((p) => p.start <= now && p.stop > now);
  const canReplay = await catchupSupported(cur);
  const declared = channelSupportsCatchup(cur);
  // 整档节目全部渲染（通常一整天），面板自身滚动；绝对时间轴上的空档照实呈现
  const rows = list.map((p) => {
    const cls = p.stop <= now ? 'past' : (p.start <= now ? 'now' : 'next');
    return epgRowHtml(p, cls, cls === 'past' ? canReplay : false, now);
  });

  const hint = canReplay ? '· 点历史节目回看'
    : (declared ? '· 该源未实现回看' : '· 该频道不支持回看');
  box.innerHTML = '<div class="epg-head"><span>节目单 · ' + escapeHtml(cur.name) + '</span>' +
    '<span class="epg-sub">' + new Date().toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) +
    ' ' + hint + '</span></div>' +
    '<div class="epg-list">' + rows.join('') + '</div>';

  const ch = cur;
  box.querySelectorAll('.epg-row[data-start]').forEach((el) => {
    el.addEventListener('click', () => {
      const start = +el.dataset.start, stop = +el.dataset.stop;
      const u = catchupUrl(ch, start, stop);
      playChannel(Object.assign({}, ch, { url: u }), state.activeSource, true);
      setOverlay('回看中', hm(start) + '–' + hm(stop) + ' · ' + ch.name, false);
    });
  });

  // EPG 行内录制按钮（App 内）：录一次 / 每天自动录
  if (REC_SUPPORT) {
    box.querySelectorAll('.epg-rec-btn').forEach((el) => {
      el.addEventListener('click', async (e) => {
        e.stopPropagation();
        const mode = el.dataset.rec;
        const start = +el.dataset.s, stop = +el.dataset.e, title = el.dataset.t || ch.name;
        // 缓冲 ±2 分钟：EPG 秒表常有偏差，掐头去尾更保险
        const url = resolvePlayUrl(ch.url);
        if (mode === 'once') {
          const [, err] = await recCreate(url, ch.name, title, start - 120000, (stop - start) / 1000 + 240);
          toast(err ? '创建失败：' + err : '已创建录制：' + title);
        } else {
          recAddRule({ channel: ch.name, url, tvgId: ch.tvgId || '', title,
            timeHM: hm(start), durMin: Math.max(5, Math.round((stop - start) / 60000)),
            days: 'all' });   // 按钮文案就是「每天」，显式传 all（recAddRule 默认已改为仅一次）
          toast('已加每天自动录制：' + title + '（' + hm(start) + '）· 可在录制抽屉改为仅一次/仅工作日/仅周末');
        }
      });
    });
  }

  // 整档节目一次铺开，打开时把「正在播」滚到面板上部 1/4 处（既不遮住当前，
  // 又留出后面几小时可翻）；没有当前节目就停在第一条
  const nowRow = box.querySelector('.epg-row.now');
  box.scrollTop = Math.max(0, (nowRow ? nowRow.offsetTop : 0) - box.clientHeight / 4);
}

/* 节目单面板开关：默认收合，展开状态记在本机 */
const EPG_OPEN_KEY = 'kaitai-epg-open';
function setupEpgPanel() {
  const box = $('epg'), btn = $('epgBtn');
  if (!box || !btn) return;
  const apply = (open) => {
    box.hidden = !open;
    btn.classList.toggle('on', open);
    try { localStorage.setItem(EPG_OPEN_KEY, open ? '1' : '0'); } catch (e) {}
    if (open) renderEpg();
  };
  btn.addEventListener('click', () => apply(box.hidden));
  let open = false;
  try { open = localStorage.getItem(EPG_OPEN_KEY) === '1'; } catch (e) {}
  apply(open);
}

/* ---------- 播放 ---------- */

/* 播放信息条上的源切换：当前频道有多个源时显示，点一下换源接着播 */
function renderSrcSwitch() {
  const box = $('srcSwitch');
  box.innerHTML = '';
  if (!state.current) return;
  // 一比一聚合后同名线路分散在多个 entry：按 normName 跨 entry 收集同频道线路
  const routes = state.aggregated
    .filter((a) => normName(a.name) === normName(state.current.name))
    .flatMap((a) => a.items);
  if (routes.length < 2) return;

  const labelCount = {};
  routes.forEach((it) => {
    let label = it.src.name;
    const q = qualTag(it.ch.name);
    if (q) label += ' · ' + q;
    if (labelCount[label]) {
      labelCount[label] += 1;
      label += ' ' + labelCount[label];
    } else {
      labelCount[label] = 1;
    }

    const b = document.createElement('button');
    b.className = 'ss-btn' + (state.current.url === it.ch.url ? ' on' : '');
    b.textContent = label;
    b.title = '切换到 ' + it.src.name + ' 的线路：' + it.ch.url;
    b.addEventListener('click', () => playChannel(it.ch, it.src));
    box.appendChild(b);
  });
}

function playChannel(ch, src, auto) {
  if (!auto) state.failedUrls = null;   // 主动点击清空失败线路记录；自动换线保留
  // 频道视图播放时带上了所属源：同步高亮 + 修复「上次频道」记录
  if (src) {
    state.activeSource = src;
    document.querySelectorAll('.src').forEach((b) => {
      b.classList.toggle('on', b.dataset.id === src.id);
    });
  }
  state.current = ch;
  watchBroadcastSwitch(ch.name);   // 一起看：房主切台全员跟随（未加入/非房主时内部直接 return）
  rememberChannel();
  // 记录观看历史（分组取聚合条目的 cat，保证与收藏/列表的键一致）
  const aggEntry = state.aggregated.find((a) => a.items.some((it) => it.ch.url === ch.url));
  recordHistory(aggEntry ? aggEntry.cat : (ch.group || ''), ch.name, ch.url);
  if (state.activeCat === HIS_CAT) { renderGroups(); renderList(); }
  document.querySelectorAll('.chan').forEach((el) => {
    el.classList.toggle('on', el.dataset.url === ch.url);
  });

  $('now').textContent = ch.name + (ch.group ? ' · ' + ch.group : '');
  renderSrcSwitch();
  renderEpg();                // 节目单跟随当前频道刷新（面板关闭时内部直接 return）
  updateNowPlaying(ch);       // iPhone/iPad 锁屏与灵动岛显示正在播的频道
  closeRailOnNarrow();        // 手机窄屏：选完频道自动收起抽屉
  // iOS 外部播放器按钮：选了频道才出现
  if (IS_IOS) {
    $('openVlc').hidden = !ch.url;
    $('openInfuse').hidden = !ch.url;
  }
  const pb = $('player');
  if (pb && !pb.hidden) pb.disabled = false;
  setOverlay('正在连接…', ch.url, false);

  resetPlayer();

  // 换台时解除暂停态，暂停/音量控件立即可用
  mpvPaused = false;
  enablePause(true);
  applyVolume(curVol(), false);

  // 内嵌版优先：libmpv 能吃 FLV / 组播转单播 / HEVC，可播率比 <video> 高一截
  // 播放地址走 resolvePlayUrl：App 内把央视频地址改到本地中继，网页版原样返回。
  // state.current 仍记原始地址，收藏/历史/换线路都按原地址对得上。
  const playUrl = resolvePlayUrl(ch.url);
  if (hasEmbeddedPlayer) {
    mpvPlay(playUrl);
  } else {
    startBrowserPlay(playUrl);
  }
}

/* hls.js（541KB）按需加载：只有「浏览器播放 + 非 HLS 原生（Chrome 系）+ m3u8 源」
 * 才真正需要。App 内嵌走 mpv、Safari/iOS 走原生 HLS、网页版非 m3u8 走 video——
 * 这三类场景占绝大多数，此前无条件 <script> 让 App 每次启动都白解析 541KB JS。
 * 首次需要时动态注入，成功后走原 MSE 逻辑（2026-12-02）。 */
let hlsScriptPromise = null;
function ensureHlsLib() {
  if (window.Hls) return Promise.resolve();
  if (!hlsScriptPromise) {
    hlsScriptPromise = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = './hls.min.js';
      s.onload = res;
      s.onerror = () => { hlsScriptPromise = null; rej(new Error('hls.js 加载失败')); };
      document.head.appendChild(s);
    });
  }
  return hlsScriptPromise;
}

function startBrowserPlay(url) {
  const video = $('video');
  const isHls = /m3u8/i.test(url);
  // Safari / WKWebView 原生支持 HLS，且媒体元素请求不受 CORS 约束——
  // 这种情况下优先用原生，可播率远高于 MSE；Chrome 走 hls.js。
  const nativeHls =
    document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== '';

  if (isHls && !nativeHls) {
    ensureHlsLib().then(() => {
      const hls = new window.Hls({
        manifestLoadingMaxRetry: 1,
        levelLoadingMaxRetry: 1,
        fragLoadingMaxRetry: 1,
        manifestLoadingTimeOut: 8000
      });
      state.hls = hls;
      let done = false;

      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        if (done) return;
        setOverlay(null);
        video.play().catch(() => {});
      });

      hls.on(window.Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal || done) return;
        done = true;
        destroyHls();
        nativeFallback(url, data.details || data.type);
      });

      hls.on(window.Hls.Events.FRAG_LOADED, () => {
        if (done) return;
        setOverlay(null);
      });

      hls.loadSource(url);
      hls.attachMedia(video);
      armTimeout();
    }).catch((e) => {
      // hls.js 拉不下来（断网/文件缺失）：直接走原生兜底路径
      nativeFallback(url, e.message);
    });
    return;
  }

  nativeFallback(url);
}

// 用 no-cors + Range 的探测区分「服务器有应答但内容不对」和「根本连不上服务器」。
// 只声明取 2 字节、拿到响应头就 abort，几乎不耗流量。
async function classifySrc(url) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 6000);
  try {
    await fetch(url, {
      mode: 'no-cors',
      cache: 'no-store',
      headers: { Range: 'bytes=0-1' },
      signal: ac.signal
    });
    return '服务器有应答，但返回的格式 Safari 解不了——最常见的是 FLV 直播流；也可能是 404/502 错误页或地址已换。';
  } catch (e) {
    return '连不上这个服务器（' + ((e && e.name) || '失败') + '），域名可能已失效。';
  } finally {
    clearTimeout(t);
    ac.abort();
  }
}

function nativeFallback(url, hlsDetail) {
  const video = $('video');
  destroyHls();
  video.src = url;

  const onErr = async () => {
    video.removeEventListener('error', onErr);
    const e = video.error;
    const code = e ? e.code : 0;
    let detail = MEDIA_ERR[code] || ('未知错误 code=' + code);
    // 只有「网络失败 / 内容不是流」这两种才值得再探一次，其余是解码问题
    if ((code === 2 || code === 4) && !urlHint(url)) {
      detail += ' ' + (await classifySrc(url));
    }
    if (hlsDetail) detail += ' MSE 阶段报错：' + hlsDetail + '。';
    failPlayback(detail);
  };
  video.addEventListener('error', onErr);

  video.load();
  video.play().then(() => setOverlay(null)).catch(() => {});
  armTimeout();
}

function armTimeout() {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    const video = $('video');
    if (video.readyState < 2) {
      const e = video.error;
      const code = e ? e.code : 0;
      failPlayback(
        '等了 9 秒还没出画面（readyState=' + video.readyState + '，error.code=' + code + '）。' +
          '源站可能已下线、限速，或是运营商内网专网源。'
      );
    }
  }, 9000);
}

// HTMLMediaElement.error.code 的标准含义
const MEDIA_ERR = {
  1: '播放被中断（MEDIA_ERR_ABORTED）',
  2: '网络层失败，连不上源站（MEDIA_ERR_NETWORK）',
  3: '解码失败，编码格式不支持（MEDIA_ERR_DECODE）',
  4: '地址不是可播放的 HLS 流，或已失效、被源站限制访问（MEDIA_ERR_SRC_NOT_SUPPORTED）'
};

/* 先天的「地址级」限制：这类源在任何浏览器里都注定播不了，和 CORS 无关 */
function urlHint(url) {
  const u = String(url || '');
  const m = /^(rtp|rtsp|udp|igmp):\/\//i.exec(u);
  if (m) {
    return (
      '这是 ' + m[1].toLowerCase() + ':// 组播/专网地址，浏览器没法直连，' +
      '必须先用 udpxy / msd_lite 转成 http 单播。'
    );
  }
  if (/\.flv(\?|$)/i.test(u)) {
    return '这是 FLV 直连流，Safari 内核不支持 FLV 封装（换 Chrome 或 PotPlayer / FongMi 可以播）。';
  }
  let host = '';
  try { host = new URL(u).hostname; } catch (e) {}
  if (
    /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
    /\.local$/i.test(host) ||
    /^(localhost)$/i.test(host)
  ) {
    return '这个地址指向内网（' + host + '），只有当地运营商的宽带用户能访问，你这里连不进去。';
  }
  return '';
}

/* 浏览器端播放失败时自动换下一条线路（FLV/HLS 混合聚合的兜底体验） */
function tryNextItemOnFail() {
  if (!state.current) return false;
  const failed = state.current.url;
  state.failedUrls = state.failedUrls || new Set();
  state.failedUrls.add(failed);   // 记住失败过的线路，试遍为止不循环
  // 一比一聚合后同名线路分散在多个 entry，按 normName 跨 entry 收集候选
  const cands = state.aggregated
    .filter((a) => normName(a.name) === normName(state.current.name))
    .flatMap((a) => a.items)
    .filter(
      (it) => !state.failedUrls.has(it.ch.url) && /\.(m3u8|mp4)(\?|$)/i.test(it.ch.url)
    );
  if (!cands.length) return false;
  const it = cands[0];
  setOverlay(
    '这条线路不行，自动换线…',
    '换到「' + it.src.name + '」线路，还剩 ' + (cands.length - 1) + ' 条可试',
    false
  );
  setTimeout(() => playChannel(it.ch, it.src, true), 1500);
  return true;
}

function failPlayback(detail) {
  clearTimeout(state.timer);
  // 浏览器端自动换线路：同频道聚合了多条线路（如 FLV 失败切 HLS），试遍为止
  if (!hasEmbeddedPlayer && tryNextItemOnFail()) return;
  const hint = state.current ? urlHint(state.current.url) : '';
  // https 页面下浏览器拦截明文流（mixed content）：清单里 1141 条 http 源会被整体拦截，
  // 给出可操作的切换指引而不是让用户对着「域名可能已失效」发懵
  if (location.protocol === 'https:' && state.current && /^http:\/\//i.test(state.current.url)) {
    setOverlay(
      'https 页面播不了明文源',
      '这个频道是 http:// 开头的流，浏览器会拦截 https 页面里的明文媒体（mixed content）。' +
      '点下面按钮切到 http 版即可播放全部频道，建议重新「添加到主屏幕」收藏 http 地址。',
      true,
      { href: 'http://' + location.host + location.pathname, text: '→ 切换到 http 版（可播全部频道）' }
    );
    return;
  }
  const body = [hint, detail || '未知原因'].filter(Boolean).join(' ');
  const tail = externalPlayers.length
    ? '点上方「用 ' + externalPlayers[0] + ' 打开」交给原生播放器，或复制直链用别的播放器。'
    : '可点「复制直链」换一个播放器再试。';
  setOverlay('这个源播不了', body + ' ' + tail, true);
}

function resetPlayer() {
  clearTimeout(state.timer);
  destroyHls();
  const video = $('video');
  video.pause();
  video.removeAttribute('src');
  video.load();
  if (mpvOn) mpvStop();
  mpvPaused = false;
  $('pause').disabled = true;
}

function destroyHls() {
  if (state.hls) {
    try { state.hls.destroy(); } catch (e) {}
    state.hls = null;
  }
}

/* ---------- 覆盖层 ---------- */

function setOverlay(title, sub, bad, link) {
  const ov = $('overlay');
  if (!title) {
    ov.classList.add('hide');
    return;
  }
  ov.classList.remove('hide');
  ov.classList.toggle('bad', !!bad);
  ov.innerHTML = '';

  const t = document.createElement('div');
  t.className = 'ov-title';
  t.textContent = title;

  const s = document.createElement('div');
  s.className = 'ov-sub';
  s.textContent = sub || '';

  ov.append(t, s);
  if (link) {
    const a = document.createElement('a');
    a.href = link.href;
    a.textContent = link.text;
    a.className = 'ov-link';
    ov.append(a);
  }
}

/* ---------- m3u 解析 ---------- */

function parseM3U(text, meta) {
  const out = [];
  const lines = text.split(/\r?\n/);
  let pending = null;

  // 同频道同地址的重复行只留第一条（2026-12-02）：
  // 上游清单常把同一条线路写进两个分组（如 广东体育 体育组 + 广东组，URL 完全一致），
  // 按频道名聚合后会变成两个「换线路」按钮，点哪个都是同一条流。
  // 去重键 = normName(name) + url —— 只用 url 会误删「不同频道共用一路流」的条目，
  // 只用频道名会误删真实的多上游线路（浙江/江苏/深圳卫视各 3 条），两者都不能单用。
  // 只做读取时过滤，落盘原文不动：上游清单可回溯，更新源后同样生效。
  const seen = new Set();

  // 清单头元数据：#EXTM3U x-tvg-url="…" catchup="append" catchup-source="…"
  if (meta) {
    const head = lines.find((l) => l.trim().startsWith('#EXTM3U'));
    if (head) {
      const tv = /x-tvg-url="([^"]*)"/i.exec(head);
      if (tv) meta.tvgUrl = tv[1];
      const cs = /catchup-source="([^"]*)"/i.exec(head);
      if (cs) meta.catchupSource = cs[1];
      const cu = /catchup="([^"]*)"/i.exec(head);
      if (cu) meta.catchup = cu[1];
    }
  }

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF')) {
      pending = parseInfo(line);
      continue;
    }
    if (line.startsWith('#EXTGRP')) {
      if (pending) {
        const g = line.slice(line.indexOf(':') + 1).trim();
        if (g) pending.group = g;
      }
      continue;
    }
    if (line.startsWith('#')) continue;

    // 接受两种地址：绝对 URL（scheme://…）与站内相对路径（/ysp/…，App 内置中继的
    // 内置清单写法；web 版同样能解析，只是播放需要 /ysp/* 网关）。其余行视为坏行丢弃
    if (pending && (/^[a-z][a-z0-9+.-]*:\/\//i.test(line) || /^\/[^/]/.test(line))) {
      const dupKey = normName(pending.name) + '|' + line;
      if (seen.has(dupKey)) { pending = null; continue; }   // 同频道同地址的重复行，丢弃
      seen.add(dupKey);
      pending.url = line;
      out.push(pending);
      pending = null;
    }
  }
  return out;
}

function parseInfo(line) {
  const info = { name: '', logo: '', group: '', url: '', tvgId: '', catchup: '' };

  const logo = /tvg-logo="([^"]*)"/i.exec(line);
  if (logo) info.logo = logo[1];

  const grp = /group-title="([^"]*)"/i.exec(line);
  if (grp) info.group = grp[1];

  const nm = /tvg-name="([^"]*)"/i.exec(line);
  if (nm) info.name = nm[1];

  // 节目单匹配键（akira 的 tvg-id 就是频道名）与频道级回看开关（"none" 表示不回看）
  const id = /tvg-id="([^"]*)"/i.exec(line);
  if (id) info.tvgId = id[1];
  const cu = /catchup="([^"]*)"/i.exec(line);
  if (cu) info.catchup = cu[1];

  const comma = line.lastIndexOf(',');
  if (comma > -1) {
    const disp = line.slice(comma + 1).trim();
    if (disp) info.name = disp;
  }

  if (!info.group) info.group = '未分组';
  if (!info.name) info.name = '未命名频道';
  return info;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

/* ---------- 交互绑定 ---------- */

/* 搜索输入节流：频道列表 600+ 行 innerHTML 全量重建（含节目搜索扫 EPG），
 * 连续按键时每键都重画既卡手又浪费；120ms 合并足够跟手（2026-12-02） */
let qDebounce = null;
$('q').addEventListener('input', () => {
  clearTimeout(qDebounce);
  qDebounce = setTimeout(() => {
    renderList();
    // 节目搜索依赖节目单（EPG，30 分钟内存缓存）：首次搜索时异步拉取，到位后重画一次。
    // 拉取失败记 epgFail，避免每个按键都重试打爆源站。
    if ($('q').value.trim() && !state.epg && !state.epgFail) {
      loadEpg().then(() => { if ($('q').value.trim()) renderList(); }).catch(() => { state.epgFail = true; });
    }
  }, 120);
});

/* ---------- 键盘快捷键（播放器相关） ---------- */

// 在当前可见频道列表里向上/向下换台
function stepChannel(dir) {
  const rows = state.visibleRows || [];
  if (!rows.length) return;
  let idx = rows.findIndex((r) => r.ch.url === state.current?.url);
  idx = idx < 0 ? 0 : (idx + dir + rows.length) % rows.length;
  playChannel(rows[idx].ch, rows[idx].src);
}

/* 数字键 1–9：直接播当前列表的第 n 个（顺序与侧边栏所见一致） */
function playNth(n) {
  const rows = state.visibleRows || [];
  const r = rows[n - 1];
  if (!r) return;
  playChannel(r.ch, r.src);
}

/* ---------- 数字键切台：台号缓冲（2026-12-02） ----------
 * 输入数字累积成台号（如 5 → CCTV5、13 → CCTV13、5+ → CCTV5+），
 * 1.2 秒无后续输入即解析；优先按台号精确匹配当前可见列表里的频道名，
 * 匹配不到回退旧的「第 N 个台」语义。Esc/退格清空缓冲。 */
let chanBuf = '';
let chanBufTimer = null;

function chanBufPush(key) {
  if (key === '+') {
    if (chanBuf && !chanBuf.includes('+')) chanBuf += '+';
  } else {
    if (chanBuf.includes('+') || chanBuf.length >= 2) chanBuf = '';  // 新一轮输入
    chanBuf += key;
  }
  if (chanBuf === '0') { chanBufClear(); return; }
  chanOsdShow(chanBuf);
  clearTimeout(chanBufTimer);
  chanBufTimer = setTimeout(chanBufResolve, 1200);
}

function chanBufClear() {
  chanBuf = '';
  clearTimeout(chanBufTimer);
  chanBufTimer = null;
  chanOsdHide();
}

function chanOsdShow(text) {
  let osd = $('chanOsd');
  if (!osd) {
    osd = document.createElement('div');
    osd.id = 'chanOsd';
    $('screen').appendChild(osd);
  }
  osd.textContent = text;
  osd.classList.add('show');
}

function chanOsdHide() {
  const osd = $('chanOsd');
  if (osd) osd.classList.remove('show');
}

function chanBufResolve() {
  const buf = chanBuf;
  chanBufClear();
  if (!buf) return;
  const rows = state.visibleRows || [];
  const m = buf.match(/^(\d+)(\+?)$/);
  if (m) {
    // 台号语义：CCTV5 / CCTV13 / CCTV5+（从频道名前缀提取台号比对，兼容「CCTV5体育赛事」等带后缀名）
    const num = m[1].replace(/^0+/, '') || '0';
    const wantPlus = !!m[2];
    const hit = rows.find((r) => {
      const mm = (r.ch.name || '').match(/^cctv[- ]?(\d{1,2})(\+?)/i);
      return mm && mm[1] === num && (mm[2] === '+') === wantPlus;
    });
    if (hit) { playChannel(hit.ch, hit.src); return; }
    // 没有对应台号（或非 CCTV 频道）时回退「第 N 个台」
    const n = parseInt(num, 10);
    if (!wantPlus && n >= 1 && n <= rows.length) { playNth(n); return; }
    toast('没有找到台号 ' + buf);
    return;
  }
  // 带加号没匹配上（如 5+ 但列表里没有 CCTV5+）：试第 N 个台
  const n = parseInt(buf, 10);
  if (!isNaN(n) && n >= 1 && n <= rows.length) { playNth(n); return; }
  toast('没有找到台号 ' + buf);
}

/* ⌘F / 菜单「频道 → 搜索频道」：聚焦搜索框并全选，方便直接覆盖输入 */
function focusSearch() {
  const q = $('q');
  if (!q) return;
  q.focus();
  q.select();
}

/* 收藏当前正在播的频道（菜单 ⇧⌘D）。
 * state.current 只有 url/name/group，收藏键要的是聚合条目的 cat，
 * 所以按 url 反查聚合表，保证与列表里点星标落到同一个 key。 */
function favCurrent() {
  if (!state.current) { toast('还没有在播的频道'); return; }
  const ch = state.current;
  const agg = state.aggregated.find((a) => a.items.some((it) => it.ch.url === ch.url));
  const cat = agg ? agg.cat : (ch.group || '');
  toggleFav(cat, ch.name);
  toast(isFav(cat, ch.name) ? '已收藏：' + ch.name : '已取消收藏：' + ch.name);
}

/* 睡眠定时：minutes 为 0 表示取消。到点只暂停播放，
 * 不退出全屏、不关应用 —— 看电视看到睡着是最常见的使用场景。 */
let sleepTimer = null;
let sleepEndAt = 0;
function setSleep(minutes) {
  clearTimeout(sleepTimer);
  sleepTimer = null;
  sleepEndAt = 0;
  if (!minutes) { toast('已取消睡眠定时'); return; }
  const ms = minutes * 60 * 1000;
  sleepEndAt = Date.now() + ms;
  sleepTimer = setTimeout(() => {
    sleepTimer = null;
    sleepEndAt = 0;
    if (!$('pause').disabled && !mpvPaused) $('pause').click();
    toast('睡眠定时到点，已暂停播放');
  }, ms);
  toast('睡眠定时：' + minutes + ' 分钟后自动暂停');
}

function toggleMute() {
  if (curVol() > 0) {
    state.prevVol = curVol();
    applyVolume(0, true);
  } else {
    applyVolume(state.prevVol || 50, true);
  }
}

/* ---------- 播放器全屏：隐藏侧边栏/顶栏，画面铺满整个屏幕 ---------- */
let fsIdleTimer = null;

function isFsMode() { return document.body.classList.contains('fs-mode'); }

function fsWake() {
  document.body.classList.remove('fs-idle');
  clearTimeout(fsIdleTimer);
  fsIdleTimer = setTimeout(() => document.body.classList.add('fs-idle'), 2600);
}

function enterFsMode() {
  document.body.classList.add('fs-mode');
  fsWake();
  if (mpvOn) {
    mpvCall('fullscreen');   // 系统全屏 + UI 隐藏后 #screen 铺满窗口 → 画面真全屏
  } else if (IS_IOS && $('video').webkitEnterFullscreen) {
    // iOS Safari/PWA 只支持 video 元素的原生全屏（自带旋转与系统控制条）
    $('video').webkitEnterFullscreen();
    document.body.classList.remove('fs-mode', 'fs-idle');
  } else {
    $('screen').requestFullscreen?.().catch(() => {});
  }
}

function exitFsMode() {
  document.body.classList.remove('fs-mode', 'fs-idle');
  clearTimeout(fsIdleTimer);
  if (mpvOn) {
    mpvCall('fullscreen');
  } else if (IS_IOS && $('video').webkitExitFullscreen) {
    $('video').webkitExitFullscreen();
  } else if (document.fullscreenElement) {
    document.exitFullscreen();
  }
}

function toggleFullscreen() {
  if (isFsMode()) exitFsMode();
  else enterFsMode();
}

// 全屏按钮：toggle（内嵌版走 mpv 原生全屏 + UI 隐藏，网页版走 Fullscreen API）
$('fullscreen').addEventListener('click', toggleFullscreen);
$('pipBtn').addEventListener('click', togglePip);

// 网页版：浏览器 Esc 退出全屏时同步移除 UI 隐藏态
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && !mpvOn) {
    document.body.classList.remove('fs-mode', 'fs-idle');
    clearTimeout(fsIdleTimer);
  }
});

// 全屏中鼠标动一下 → 控制条浮现，2.6s 无操作自动隐藏
document.addEventListener('mousemove', () => { if (isFsMode()) fsWake(); });

// Esc：任何时候都可退出播放器全屏（不受快捷键开关限制）
document.addEventListener('keydown', (e) => {
  if (normKey(e) === 'Escape' && isFsMode()) exitFsMode();
});

// ⌘F / Ctrl+F：聚焦搜索框（与菜单「频道 → 搜索频道」同效）。
// 单独一条是因为下面那个全局处理器遇到 metaKey 会直接 return。
document.addEventListener('keydown', (e) => {
  if (!settings.hotkeys) return;
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  if (normKey(e) !== 'f') return;
  e.preventDefault();
  focusSearch();
});

/* 告诉原生层「现在是不是在打字」：输入法候选阶段按的字母键
 * 必须放行给输入法，不能被快捷键兜底吞掉。
 * 2026-12-02 从只盯搜索框改为盯所有可编辑元素——源管理表单/设置项里
 * 打「tst」被当成快捷键、URL 里的数字触发切台，都是只豁免搜索框的漏网。 */
(function bindEditingState() {
  if (!nativeBridge) return;
  const send = (on) => nativeBridge.postMessage({ action: 'editing', on: on }).catch(() => {});
  const isEditable = (el) => !!(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable));
  document.addEventListener('focusin', (e) => { if (isEditable(e.target)) send(true); });
  document.addEventListener('focusout', (e) => { if (isEditable(e.target)) send(false); });
})();

/* 键盘归一化（2026-11-30 修「所有快捷键都不生效」）：
 * 中文/日文输入法处于激活状态时，macOS WebKit 会把单键的 e.key 变成
 * "Process"（keyCode 229），switch (e.key) 全部匹配不上 —— 用户感知就是
 * 「一个快捷键都不灵」。物理键位 e.code 不受输入法影响，所以优先用它。
 * 顺便把大小写统一成小写，少写一倍 case。 */
function normKey(e) {
  const code = e.code || '';
  const k = e.key || '';
  const usable = k && k !== 'Process' && k !== 'Unidentified';
  if (usable && k.length === 1) return k.toLowerCase();
  if (usable && k.length > 1) return k;          // ArrowUp / Escape / Enter…
  if (code === 'Space') return ' ';
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Arrow(Up|Down|Left|Right)$/.test(code)) return code;
  if (code === 'Escape') return 'Escape';
  return k;
}

/* 快捷键统一入口：网页 keydown 与原生层兜底（window.__kaitaiKey）都走这里，
 * 业务只在这一处实现，避免两条路径行为不一致。返回是否处理了该键。 */
function handleShortcut(key) {
  if (!settings.hotkeys) return false;
  if (/^[0-9]$/.test(key)) { chanBufPush(key); return true; }
  if (key === '+' || key === '=') { if (chanBuf) { chanBufPush('+'); return true; } }
  if (key === 'Backspace' || key === 'Delete') { chanBufClear(); return true; }
  switch (key) {
    case ' ': $('pause').click(); return true;
    case 'ArrowUp': stepChannel(-1); return true;
    case 'ArrowDown': stepChannel(1); return true;
    case 'ArrowLeft': applyVolume(Math.max(0, curVol() - 5), true); return true;
    case 'ArrowRight': applyVolume(Math.min(100, curVol() + 5), true); return true;
    case 'm': toggleMute(); return true;
    case 'f': toggleFullscreen(); return true;
    case 'r': $('retry').click(); return true;
    case 'e': $('epgBtn').click(); return true;
  }
  return false;
}

/* 原生兜底入口：输入法激活时 WebKit 可能把按键整个吞掉（连 keydown 都不发），
 * 这时只能由 App 层的 NSEvent 监视器把键位传进来。 */
window.__kaitaiKey = function (key) {
  key = String(key || '');
  if (key === 'Escape') {
    if (isFsMode()) { exitFsMode(); return true; }
    return false;
  }
  return handleShortcut(key);
};

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

  const key = normKey(e);

  // 按键留痕：万一还有环境收不到键，可以读 window.__keylog 判断到底是
  // 「事件没到」「被输入法吃了」还是「匹配不上」，比反复猜快得多
  if (!window.__keylog) window.__keylog = [];
  window.__keylog.push(key + '|' + (e.code || '') + '|' + (e.key || '') + '|' + (e.isComposing ? 'C' : ''));
  if (window.__keylog.length > 20) window.__keylog.shift();

  if (handleShortcut(key)) e.preventDefault();
});

$('retry').addEventListener('click', () => {
  if (!state.current) return;
  setOverlay('正在重试…', state.current.url, false);
  resetPlayer();
  enablePause(true);
  if (hasEmbeddedPlayer) mpvPlay(resolvePlayUrl(state.current.url));
  else startBrowserPlay(resolvePlayUrl(state.current.url));
});

/* 暂停：内嵌走 mpv，网页版走 <video>，同一个按钮 */
$('pause').addEventListener('click', () => {
  if ($('pause').disabled) return;
  if (mpvOn) {
    mpvPaused = !mpvPaused;
    mpvCall('pause', { paused: mpvPaused });
    // 暂停时隐藏 mpv 画面层，让网页的暂停图标露出来；恢复播放时再显示画面
    mpvCall('overlay', { hidden: mpvPaused });
    setPauseUI(mpvPaused);
    return;
  }
  const video = $('video');
  if (video.paused) video.play().catch(() => {});
  else video.pause();
});

/* 点画面切换暂停/播放（连接中或出错时不响应） */
$('screen').addEventListener('click', () => {
  if ($('pause').disabled) return;
  if (!$('overlay').classList.contains('hide')) return;
  $('pause').click();
});
$('video').addEventListener('pause', () => setPauseUI(true));
$('video').addEventListener('play', () => setPauseUI(false));

/* 音量：内嵌走 mpv，网页版走 <video>；设置持久化 */
$('vol').addEventListener('input', (e) => applyVolume(+e.target.value || 0, true));
/* 点音量图标 = 静音开关，再点恢复；键盘 Enter/Space 同效。
   必须 stopPropagation：全局 keydown 把空格绑成了暂停，不拦会误触 */
$('volico').addEventListener('click', (e) => { e.stopPropagation(); toggleMute(); });
$('volico').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  e.stopPropagation();
  toggleMute();
});
$('vol').value = curVol();
applyVolume(curVol(), false); // 启动即渲染音量图标与初始状态

/* ---------- 录制任务（仅内嵌版；观看与录制分离，2026-12-02） ----------
 * 原生侧 RecordingManager：每路任务 = 独立 headless mpv + stream-record 字节级
 * 流拷贝（零转码），并发上限 5、磁盘余量 10GB 闸；mp4 录完走 AVFoundation 无损
 * 转封装。网页侧职责：入口按钮/徽标、任务抽屉、EPG「每天」循环规则（存
 * localStorage，60s tick 到点派发 rec-create；规则在网页层，重启 App 也不丢）。 */

const REC_SUPPORT = !!(nativeBridge && window.__recSupport);
const AI_SUPPORT = !!(nativeBridge && window.__aiSupport);
const REC_FORMAT_KEY = 'kaitai-rec-format';
const REC_RULES_KEY = 'kaitai-rec-rules';
/* 一次性迁移（v1.4.5，2026-12-01）：旧版 dispatch 先设 lastDay 后创建任务，创建失败
   规则当天永久卡死。把 lastDay=今天的规则解冻一次，交给新版「成功才记 lastDay」重试。 */
try {
  if (!localStorage.getItem('kaitai-lastday-mig')) {
    const _migRules = loadRecRules();
    const _today = new Date().toISOString().slice(0, 10);
    let _migChanged = false;
    for (const r of _migRules) {
      if (r.lastDay === _today) { r.lastDay = ''; _migChanged = true; }
    }
    if (_migChanged) saveRecRules(_migRules);
    localStorage.setItem('kaitai-lastday-mig', '1');
  }
} catch (e) { /* 迁移失败不阻塞 */ }
const REC_COMPRESS_KEY = 'kaitai-rec-compress';
const AI_CFG_KEY = 'kaitai-ai-cfg';
const AI_CHAT_KEY = 'kaitai-ai-chat';

/* AI 会话持久化（2026-12-01 用户要求）：重启 App 后二次打开抽屉仍能看到历史。
 * 存 localStorage，保留最近 60 条；恢复的「创建录制」按钮仍可用（rec.url 存在消息里）。 */
function saveAiChat() {
  try { localStorage.setItem(AI_CHAT_KEY, JSON.stringify(aiMsgs.slice(-60))); } catch (e) {}
}
function loadAiChat() {
  try {
    const a = JSON.parse(localStorage.getItem(AI_CHAT_KEY) || '[]');
    return Array.isArray(a) ? a : [];
  } catch (e) { return []; }
}

/* 录制后压缩（HEVC 1080p 硬件转码）：默认关；开时 mp4 录完转码体积约减半 */
function recCompress() {
  try { return localStorage.getItem(REC_COMPRESS_KEY) === '1'; } catch (e) { return false; }
}

/* JS 错误回传原生 NSLog（2026-12-01）：WKWebView 里 JS 静默挂掉已坑过多次
 * （设置面板打不开、快捷键失灵都是），界面无反应时统一日志是唯一线索 */
window.addEventListener('error', (e) => {
  try {
    nativeBridge && nativeBridge.postMessage({
      action: 'jslog',
      msg: (e.message || 'error') + ' @ ' + (e.filename || '').split('/').pop() + ':' + e.lineno,
    });
  } catch (err) { /* 忽略 */ }
});
window.addEventListener('unhandledrejection', (e) => {
  try {
    nativeBridge && nativeBridge.postMessage({
      action: 'jslog',
      msg: 'unhandled rejection: ' + String((e.reason && (e.reason.message || e.reason)) || e.reason),
    });
  } catch (err) { /* 忽略 */ }
});

let recBadgeTimer = null;
let recRuleTimer = null;
let ruleEpgRenderer = null;   // setupRecording 里赋值，openRecDrawer 触发节目预览渲染

function recFormat() {
  try { return localStorage.getItem(REC_FORMAT_KEY) === 'ts' ? 'ts' : 'mp4'; }
  catch (e) { return 'mp4'; }
}

/* 桥调用统一包装：原生 reply(nil, err) 会让 Promise reject（WKWebView 语义），
 * 这里不吞掉——包成 {__error} 让调用方能拿到错误文案（如「并发已满」「磁盘空间不足」） */
async function recCall(action, extra) {
  if (!nativeBridge) return null;
  try {
    return await nativeBridge.postMessage(Object.assign({ action }, extra || {}));
  } catch (e) {
    return { __error: (e && e.message) || String(e) };
  }
}

async function recListTasks() {
  const r = await recCall('rec-list');
  return (r && r.tasks) || [];
}

/* 返回 [id, err]：err 为 null 即成功。startAt/stopAfter 毫秒（stopAfter=录多久）。 */
async function recCreate(url, channel, title, startAt, stopAfter) {
  if (!REC_SUPPORT) return [null, '录制仅 App 内可用'];
  if (!url) return [null, '该频道地址不支持录制'];
  const r = await recCall('rec-create', {
    url, channel, title: title || channel,
    format: recFormat(),
    startAt: startAt || Date.now(),
    stopAfter: stopAfter || 0,
    compress: recFormat() === 'mp4' && recCompress(),
  });
  if (!r) return [null, '原生桥无响应'];
  if (r.__error) return [null, r.__error];
  updateRecBadge();
  return [r.id, null];
}

function esc(s) { return escapeHtml(String(s == null ? '' : s)); }

function recStatusText(t) {
  if (t.status === 'recording') return '<span class="rec-dot"></span>录制中';
  if (t.status === 'scheduled') return '定时待录';
  if (t.status === 'queued') return '等待开始';
  if (t.status === 'remuxing') return '转封装中…';
  if (t.status === 'done') return '已完成';
  if (t.status === 'failed') return '<span class="rec-err">失败</span>';
  return esc(t.status || '—');
}

/* 定时规则 → 任务列表伪条目：下次触发时间（已过或星期模式不符则往后找，最多 7 天） */
function nextRuleFire(r) {
  const [h, m] = String(r.timeHM || '00:00').split(':').map(Number);
  const d = new Date();
  d.setHours(h || 0, m || 0, 0, 0);
  for (let i = 0; i < 8 && (d.getTime() <= Date.now() || !ruleDayMatch(r.days, d)); i++) {
    d.setDate(d.getDate() + 1);
    d.setHours(h || 0, m || 0, 0, 0);
  }
  return d.getTime();
}
function rulePseudoTasks(rules, tasks) {
  // 与已排队任务去重：同频道同标题且开播时间接近（±10 分钟）就不再重复显示；
  // 已消费（done）的规则只在 6 小时补录窗口内保留展示（错过的可回看补录）
  const now = Date.now();
  return (rules || []).filter((r) =>
    (!r.done || (r.canCatchup && r.missedStart && now - r.missedStart < 6 * 3600 * 1000)) &&
    !(tasks || []).some((t) => t.status === 'queued' && t.channel === r.channel && t.title === r.title &&
      Math.abs((t.startAt || 0) - nextRuleFire(r)) < 10 * 60000)
  ).map((r) => ({
    id: 'rule:' + r.id, rid: r.id, status: 'scheduled',
    channel: r.channel, title: r.title, days: r.days, timeHM: r.timeHM,
    durMin: r.durMin, startAt: nextRuleFire(r),
    canCatchup: !!r.canCatchup, missedStart: r.missedStart || 0,
  }));
}

const fmtSize = (n) => !n ? '' : (n >= 1 << 30 ? (n / (1 << 30)).toFixed(2) + ' GB' : (n / (1 << 20)).toFixed(1) + ' MB');

function recItemHtml(t) {
  const live = t.status === 'recording';
  const q = t.status === 'queued';
  const done = t.status === 'done';
  const when = t.startAt ? hm(t.startAt) + ' 起' : '';
  const dur = t.stopAfter ? ' · 录 ' + Math.round(t.stopAfter / 60000) + ' 分钟' : '';
  const size = t.size ? ' · ' + fmtSize(t.size) : '';
  const file = done && t.file
    ? '<div class="rec-file" title="' + esc(t.file) + '">' + esc(t.file.split('/').pop()) + '</div>' : '';
  const err = t.error ? '<div class="rec-file rec-err">' + esc(t.error) + '</div>' : '';
  const acts = live
    ? '<button class="rec-act stop" data-op="stop" data-id="' + esc(t.id) + '">停止</button>'
    : (q ? '<button class="rec-act" data-op="cancel" data-id="' + esc(t.id) + '">取消</button>' : '');
  const acts2 = done || t.status === 'failed'
    ? '<button class="rec-act" data-op="reveal" data-id="' + esc(t.id) + '">Finder</button>' +
      '<button class="rec-act" data-op="remove" data-id="' + esc(t.id) + '">删除</button>'
    : '';
  return '<div class="rec-item' + (live ? ' live' : '') + '">' +
    '<div class="rec-top"><span class="rec-title">' + esc(t.title || t.channel) + '</span>' +
    '<span class="rec-state">' + recStatusText(t) + '</span></div>' +
    '<div class="rec-meta">' + esc(t.channel) + ' · ' + esc(t.format || 'mp4') +
    ' · ' + when + dur + size + '</div>' + file + err +
    ((acts || acts2) ? '<div class="rec-acts">' + acts + acts2 + '</div>' : '') +
    '</div>';
}

let editingRuleId = '';   // 任务列表里正在展开编辑的规则 id（''=无）

function recSchedHtml(t) {
  const days = REC_DAYS_LABEL[t.days] || '定时';
  const today = new Date(t.startAt).toDateString() === new Date().toDateString();
  const editing = editingRuleId === t.rid;
  const editForm = editing ? (
    '<div class="rec-edit">' +
    '<select class="src-input re-days">' +
    ['once', 'all', 'weekday', 'weekend'].map((d) =>
      '<option value="' + d + '"' + (t.days === d ? ' selected' : '') + '>' + REC_DAYS_LABEL[d] + '</option>').join('') +
    '</select>' +
    '<input type="time" class="src-input re-time" value="' + esc(t.timeHM || '') + '">' +
    '<input type="number" class="src-input re-dur" min="5" max="600" value="' + Math.round(t.durMin || 30) + '" title="录制时长（分钟）">' +
    '<span class="rec-rule-unit">分钟</span>' +
    '<button class="rec-act stop" data-op="rsave" data-id="' + esc(t.rid) + '">保存</button>' +
    '<button class="rec-act" data-op="rcancel" data-id="' + esc(t.rid) + '">取消</button>' +
    '</div>'
  ) : '';
  const missed = t.canCatchup && t.missedStart;
  return '<div class="rec-item sched">' +
    '<div class="rec-top"><span class="rec-title">' + esc(t.title || t.channel) + '</span>' +
    '<span class="rec-state">' + days + ' ' + esc(t.timeHM || '') + '</span></div>' +
    '<div class="rec-meta">' + esc(t.channel) + ' · 下次 ' + (today ? '今天 ' : '明天 ') +
    hm(t.startAt) + ' 起录 · 录 ' + Math.round(t.durMin || 30) + ' 分钟</div>' +
    (missed ? '<div class="rec-meta rec-err">错过 ' + hm(t.missedStart + 120000) + ' 的录制</div>' : '') +
    '<div class="rec-acts">' +
    '<button class="rec-act" data-op="redit" data-id="' + esc(t.rid) + '">编辑</button>' +
    '<button class="rec-act stop" data-op="rdel" data-id="' + esc(t.rid) + '">删除规则</button>' +
    (missed ? '<button class="rec-act stop" data-op="rcatchup" data-id="' + esc(t.rid) + '">回看补录</button>' : '') +
    '</div>' + editForm + '</div>';
}

async function saveRuleEdit(id, itemEl) {
  const rules = loadRecRules();
  const r = rules.find((x) => x.id === id);
  if (!r || !itemEl) return;
  const days = itemEl.querySelector('.re-days').value;
  const timeHM = itemEl.querySelector('.re-time').value;
  const durMin = Math.max(5, +itemEl.querySelector('.re-dur').value || 30);
  if (!timeHM) { toast('开播时间不能为空'); return; }
  // 标题里的旧时间同步替换（标题格式「节目名（HH:MM 频道）」）
  if (r.title && r.timeHM && r.title.indexOf('（' + r.timeHM) !== -1) {
    r.title = r.title.replace('（' + r.timeHM, '（' + timeHM);
  }
  r.days = days; r.timeHM = timeHM; r.durMin = durMin;
  r.lastDay = ''; r.missedNotified = false;   // 重置防重标记，改完时间当天即可生效
  saveRecRules(rules);
  editingRuleId = '';
  toast('规则已更新：' + (r.title || r.channel) + ' · ' + REC_DAYS_LABEL[days] + ' ' + timeHM);
  refreshRecDrawer();
}

function deleteRuleById(id) {
  const rules = loadRecRules();
  const i = rules.findIndex((x) => x.id === id);
  if (i < 0) return;
  const gone = rules.splice(i, 1)[0];
  saveRecRules(rules);
  toast('已删除定时规则：' + ((gone && (gone.title || gone.channel)) || ''));
  refreshRecDrawer();
}

function renderRecList(taskList) {
  const box = $('recList'), empty = $('recEmpty');
  if (!box) return;
  // 定时规则并入任务列表顶部展示（与已排队任务去重，到点由 60s tick 派发真实任务）
  let tasks = rulePseudoTasks(loadRecRules(), taskList).concat(taskList || []);
  const q = (($('recSearch') && $('recSearch').value) || '').trim().toLowerCase();
  if (q) {
    tasks = tasks.filter((t) =>
      (t.title || '').toLowerCase().includes(q) || (t.channel || '').toLowerCase().includes(q));
  }
  empty.hidden = tasks.length > 0;
  box.hidden = !tasks.length;
  if (!tasks.length) {
    if (q) empty.textContent = '没有匹配「' + q + '」的录制记录';
    else empty.innerHTML = '还没有录制任务。<br>在节目单里点「录」即可创建，点下方立即录制，或添加定时规则（也会显示在这里）。';
    return;
  }
  const order = { recording: 0, remuxing: 1, scheduled: 2, queued: 3, done: 4, failed: 5 };
  tasks.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) ||
    (a.status === 'scheduled' ? (a.startAt || 0) - (b.startAt || 0) : (b.startAt || 0) - (a.startAt || 0)));
  box.innerHTML = tasks.map((t) => t.status === 'scheduled' ? recSchedHtml(t) : recItemHtml(t)).join('');
  box.querySelectorAll('.rec-act').forEach((el) => {
    el.addEventListener('click', async () => {
      const op = el.dataset.op, id = el.dataset.id;
      // 定时规则的操作（编辑/删除/补录）：走 localStorage 规则，不走原生任务桥
      if (op === 'rdel') { deleteRuleById(id); return; }
      if (op === 'rcatchup') { el.disabled = true; await recCatchupMissed(id); return; }
      if (op === 'redit') { editingRuleId = id; refreshRecDrawer(); return; }
      if (op === 'rcancel') { editingRuleId = ''; refreshRecDrawer(); return; }
      if (op === 'rsave') { el.disabled = true; await saveRuleEdit(id, el.closest('.rec-item')); return; }
      el.disabled = true;
      const r = await recCall('rec-' + op, { id, deleteFile: op === 'remove' });
      if (r && r.__error) toast('操作失败：' + r.__error);
      updateRecBadge();
      refreshRecDrawer();
    });
  });
}

async function refreshRecDrawer() {
  if ($('recScrim').hidden) return;
  renderRecList(await recListTasks());
  refreshRecDirLabel();
  refreshNotifBanner();
}

/* ---------- 录制完成提醒自检（2026-12-02） ----------
 * 通知权限被拒时系统静默丢弃横幅，用户只会觉得「录完是哑的」。
 * 抽屉顶部展示授权状态，未授权给出一键测试 + 系统设置指引。 */
async function refreshNotifBanner() {
  const box = $('notifBanner');
  if (!box || !nativeBridge) return;
  const r = await recCall('rec-notif-status');
  const st = r && r.status;
  if (st === 'granted') { box.hidden = true; box.innerHTML = ''; return; }
  const denied = st === 'denied';
  box.hidden = false;
  box.innerHTML = denied
    ? '⚠️ 系统通知已被关闭——录制完成不会有任何提醒。请到 <b>系统设置 → 通知 → 开台直播</b> 打开「允许通知」。<button class="btn" id="notifTest" style="margin-left:8px">发测试通知验证</button>'
    : 'ℹ️ 通知权限还没确认。录制完成想收到提醒的话，点这里验证：<button class="btn" id="notifTest" style="margin-left:8px">发测试通知</button>';
  const btn = $('notifTest');
  if (btn) btn.addEventListener('click', () => recCall('rec-notif-test'));
}


/* 手动添加规则下拉：常用（当前台/收藏/最近观看）+ 按分类分组的全部频道（optgroup） */
let ruleChansData = null;   // 频道下拉数据缓存 {html, chans}：录制与预约两个下拉共用
function fillChannelSelect(selId) {
  const sel = $(selId);
  if (!sel) return;
  if (!ruleChansData) {
    if (!state.aggregated.length) return;   // 频道还没聚合完，下次抽屉打开再填
    // 分组规则（2026-12-01 用户指定）：★收藏 置顶；央视频按 CCTV1→N 编号序；
    // 其他分类按「频道热度」（最近观看次数，无观看记录的按名称自然序兜底）
    const common = [];
    const seen = new Set();
    const push = (c, arr) => {
      if (!c || !c.name || seen.has(normName(c.name))) return;
      seen.add(normName(c.name));
      arr.push(c);
    };
    state.favs.map((k) => k.split('::').pop()).forEach((n) => {
      push(state.aggregated.find((a) => a.name === n), common);
    });
    const nat = (a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true });   // 数字自然序：CCTV1 < CCTV2 < CCTV13
    // 频道热度：history 是去重的最近观看序列，位置越靠前越热（index 0 → 30 分，无记录 → 0 分）
    const heatOf = (name) => {
      const i = state.history.findIndex((h) => h.name === name);
      return i < 0 ? 0 : 30 - i;
    };
    const cats = categoryOrder().filter((c) => state.aggregated.some((a) => a.cat === c));
    let html = common.length ? '<optgroup label="★ 收藏">' +
      common.map((c) => '<option value="' + esc(normName(c.name)) + '">' + esc(c.name) + '</option>').join('') +
      '</optgroup>' : '';
    cats.forEach((cat) => {
      const list = state.aggregated.filter((a) => a.cat === cat);
      if (cat === CNY_CAT) list.sort(nat);
      else list.sort((a, b) => heatOf(b.name) - heatOf(a.name) || nat(a, b));
      html += '<optgroup label="' + esc(cat) + '">' +
        list.map((c) => '<option value="' + esc(normName(c.name)) + '">' + esc(c.name) + '</option>').join('') +
        '</optgroup>';
    });
    ruleChansData = { html, chans: [...common, ...state.aggregated] };
  }
  sel.innerHTML = ruleChansData.html;
  sel._chans = ruleChansData.chans;
}

/* ---------- 预约节目：按时间线预约，到点自动切台播放（2026-12-01） ----------
 * 与定时录制同构但语义不同：预约是「某天某时刻看某节目」（一次性、绝对时间），
 * 规则是「每天 HH:MM 录某档」（重复、按 EPG 对齐）。
 * 冲突策略：同一时段允许多条并存；到点播「最新添加」的那条（刚设的通常是当下
 * 想看的），被覆盖的标记「已跳过」并保留一键切换入口。添加时即时警示重叠。 */

const BOOK_KEY = 'kaitai-book-list';
function loadBook() {
  try { return JSON.parse(localStorage.getItem(BOOK_KEY) || '[]') || []; }
  catch (e) { return []; }
}
function saveBook(list) {
  try { localStorage.setItem(BOOK_KEY, JSON.stringify(list)); } catch (e) {}
}

/* 时段窗口：once 用绝对起止；重复预约（2026-12-01）用「下一次触发日」的 timeHM 窗口 */
function bookTargetTs(b, now) {
  now = now || Date.now();
  if (b.days === 'once' || !b.timeHM) return b.startTs;
  const [h, m] = String(b.timeHM || '00:00').split(':').map(Number);
  const d = new Date(now);
  d.setHours(h || 0, m || 0, 0, 0);
  return d.getTime();
}
function bookNextTs(b, now) {
  now = now || Date.now();
  if (b.days === 'once' || !b.timeHM) return b.startTs;
  const [h, m] = String(b.timeHM || '00:00').split(':').map(Number);
  const today = new Date(now).toDateString();
  for (let i = 0; i < 8; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() + i);
    d.setHours(h || 0, m || 0, 0, 0);
    if (!ruleDayMatch(b.days, d)) continue;
    if (d.getTime() > now) return d.getTime();
    if (i === 0 && b.lastDay === today) continue;   // 今天的已处理过，看下一个匹配日
    return d.getTime();
  }
  return now;
}
function bookWindow(b, now) {
  if (b.days === 'once') return { s: b.startTs, e: b.stopTs || b.startTs + 30 * 60000 };
  const t0 = bookTargetTs(b, now);
  const dur = (b.stopTs && b.startTs) ? (b.stopTs - b.startTs) : 30 * 60000;
  return { s: t0, e: t0 + Math.max(5 * 60000, dur) };
}
/* 重叠检测：与「其他活跃预约」的下一次时段窗口相交 */
function bookConflicts(b, now) {
  const w = bookWindow(b, now);
  return loadBook().filter((x) => {
    if (x.id === b.id) return false;
    if (x.days === 'once' && (x.played || x.skipped || x.missed)) return false;
    const w2 = bookWindow(x, now);
    return w2.s < w.e && w.s < w2.e;
  });
}

function bookStatus(b, now) {
  now = now || Date.now();
  const today = new Date(now).toDateString();
  if (b.days === 'once') {
    if (b.played) return '已播放';
    if (b.skipped) return '已跳过';
    if (now - b.startTs > 90 * 1000) return '已错过';
    if (b.startTs - now <= 120 * 1000) return '即将开始';
    return '待播放';
  }
  if (b.lastDay === today) {
    if (b.lastResult === 'played') return '今天已播';
    if (b.lastResult === 'skipped') return '今天被跳过';
    if (b.lastResult === 'missed') return '今天已错过';
  }
  if (ruleDayMatch(b.days, new Date(now)) && bookTargetTs(b, now) - now <= 120 * 1000) return '即将开始';
  return '待播放';
}

function dayLabel(ts) {
  const d = new Date(ts), t = new Date();
  const day = 24 * 3600 * 1000;
  const base = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - base) / day);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  if (diff < 0) return '之前';
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

/* 时间线甘特图（用户 2026-12-01 提议「类似微软 Project」）：今天起 3 条泳道，
   0-24h 刻度带时间点标注；同一天重叠/过近的块自动拆到最多 4 条子行（用户指定
   「拆成 4 根线」）；点块高亮下方列表对应条目 */
function renderBookGantt(list, now) {
  const g = $('bookGantt');
  if (!g) return;
  if (!list || !list.length) { g.hidden = true; g.innerHTML = ''; return; }
  // 重画前记住已打开气泡对应的预约 id（重画后原位恢复）
  const prevPop = g.querySelector('.book-pop');
  const popBid = prevPop && prevPop._bid ? prevPop._bid : null;
  now = now || Date.now();
  const dayMs = 24 * 3600 * 1000;
  const h12 = 12 * 3600 * 1000;                       // 每条轴 12 小时
  const W1 = 9 * 3600 * 1000, W2 = 21 * 3600 * 1000;  // 轴1从 9 时起、轴2从 21 时起
  const n = new Date(now);
  const base = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();

  // 双轴设计（2026-12-01 用户反馈：0-24h 一根轴晚间块太窄看不清节目名）：
  //   轴1「白天」 09:00–21:00；轴2「夜间」21:00→24:00→次日 0:00→9:00 连续排布。
  // 块与轴窗口求交集归属，跨 21 点的块拆两段分别画（各自带时间标注不歧义）。
  // 分行高度取 3 天同轴最大行数，保证刻度行与所有泳道上下对齐。
  const days = [];
  for (let i = 0; i < 3; i++) {
    const dayStart = base + i * dayMs;
    const raw = [];
    for (const b of list) {
      let s = -1, e = -1;
      if (b.days === 'once') {
        s = b.startTs; e = b.stopTs || s + 30 * 60000;
      } else if (ruleDayMatch(b.days, new Date(dayStart))) {
        const [h, m] = String(b.timeHM || '00:00').split(':').map(Number);
        const d = new Date(dayStart); d.setHours(h || 0, m || 0, 0, 0);
        s = d.getTime();
        e = s + Math.max(5 * 60000, (b.stopTs && b.startTs) ? (b.stopTs - b.startTs) : 30 * 60000);
      }
      if (s < 0) continue;
      const cs = Math.max(s, dayStart), ce = Math.min(e, dayStart + dayMs);
      if (ce <= cs) continue;
      raw.push({ b, cs, ce });
    }
    const seg1 = [], seg2 = [];
    for (const r of raw) {
      const t0 = r.cs - dayStart, t1 = r.ce - dayStart;   // 相对当天 0 点的毫秒
      const a0 = Math.max(t0, W1), a1 = Math.min(t1, W2);
      if (a1 > a0) seg1.push({ b: r.b, t0: a0, t1: a1 });
      const n0 = Math.max(t0, W2), n1 = Math.min(t1, dayMs);
      if (n1 > n0) seg2.push({ b: r.b, t0: n0, t1: n1 });           // 21:00–24:00 段
      if (t0 < W1) {                                                 // 凌晨 0:00–9:00 段
        const m0 = t0, m1 = Math.min(t1, W1);
        if (m1 > m0) seg2.push({ b: r.b, t0: m0 + dayMs, t1: m1 + dayMs });  // 映射到 24h–33h 虚拟域，紧接夜间段
      }
    }
    // 贪心分行：与前序块重叠或间隔不足 2 分钟的换子行，最多 4 行
    // （命中已有行时必须把块 push 进该行，否则行内只有一个首块、重叠检测失效）
    const place = (segs, origin) => {
      segs.sort((x, y) => x.t0 - y.t0);
      const rows = [];
      for (const s of segs) {
        s.left = (s.t0 - origin) / h12 * 100;   // origin：轴1=9时、轴2=21时（凌晨块已 +24h 平移到虚拟域）
        s.width = Math.max(1.2, (s.t1 - s.t0) / h12 * 100);
        let ri = rows.findIndex((row) => row.every((x) => x.t1 + 2 * 60000 <= s.t0));
        if (ri < 0 && rows.length < 4) { rows.push([s]); ri = rows.length - 1; }
        else if (ri < 0) ri = 0;
        rows[ri].push(s);
        s.row = ri;
      }
      return rows.length;
    };
    place(seg1, W1);
    place(seg2, W2);
    days.push({ dayStart, seg1, seg2 });
  }
  const H1 = Math.max(1, ...days.map((d) => d.seg1.length ? Math.max(...d.seg1.map((x) => x.row)) + 1 : 0)) * 36 + 8;
  const H2 = Math.max(1, ...days.map((d) => d.seg2.length ? Math.max(...d.seg2.map((x) => x.row)) + 1 : 0)) * 36 + 8;

  const mkTicks = (vals, labels, originH) => vals.map((h, idx) =>
    '<span class="book-tick" style="left:' + ((h - originH) / 12 * 100).toFixed(2) + '%">' + labels[idx] + '</span>').join('');

  const blockHtml = (s, dayStart) => {
    // 最小宽度 144px（2026-12-01 用户要求翻倍，节目名尽量显完）；
    // 块靠轨道右缘时按剩余空间收缩（最低 56px），否则 min-width 会溢出被裁掉
    const room = 100 - s.left - s.width;
    const mw = Math.round(Math.max(56, Math.min(144, room > 12 ? 144 : 144 * room / 12)));
    return '<div class="book-block" data-bid="' + esc(s.b.id) +
      '" title="' + esc((s.b.title || s.b.channel) + ' ' + hm(dayStart + (s.t0 % dayMs)) + '-' + hm(dayStart + (s.t1 % dayMs))) +
      '" style="left:' + s.left.toFixed(2) + '%;width:' + s.width.toFixed(2) +
      '%;min-width:' + mw + 'px;top:' + (4 + s.row * 36) + 'px">' +
      // 两行版式：节目名一行 + 起止时间一行（截断时保住的是节目名）
      '<div class="bb-t">' + esc(s.b.title || s.b.channel) + '</div>' +
      '<div class="bb-h">' + esc(hm(dayStart + (s.t0 % dayMs)) + '–' + hm(dayStart + (s.t1 % dayMs))) + '</div></div>';
  };

  // 分组布局（2026-12-01 用户反馈：两条刻度堆在顶部与泳道对不上号）：
  //   「白天 9–21」和「夜间 21–次日9」各成一组，组头刻度紧贴组内第一条轨道，
  //   同组内 3 天轨道同宽对齐，一眼看出哪条刻度配哪些轨道。
  const groups = [
    { seg: 'seg1', H: H1, name: '白天 · 9时 – 21时',
      ticks: mkTicks([9, 12, 15, 18, 21], ['9时', '12时', '15时', '18时', '21时'], 9) },
    { seg: 'seg2', H: H2, name: '夜间 · 21时 – 次日9时',
      ticks: mkTicks([21, 24, 27, 30, 33], ['21时', '24时', '3时', '6时', '9时'], 21) },
  ];
  let html = '';
  for (const gp of groups) {
    html += '<div class="book-group"><div class="book-group-head">' + gp.name + '</div>' +
      '<div class="book-lane book-ruler"><span class="book-lane-day"></span>' +
      '<div class="book-track book-ruler-track">' + gp.ticks + '</div></div>';
    for (let i = 0; i < days.length; i++) {
      const d = days[i], seg = d[gp.seg];
      if (!seg.length && i > 0) continue;   // 空轨道且非今天：不渲染（今天始终渲染，给 now 线留锚点）
      let nowline = '';
      if (i === 0) {
        const t = now - base;
        if (gp.seg === 'seg1' && t >= W1 && t < W2) nowline = '<div class="book-nowline" style="left:' + ((t - W1) / h12 * 100).toFixed(2) + '%"></div>';
        if (gp.seg === 'seg2' && t >= W2) nowline = '<div class="book-nowline" style="left:' + ((t - W2) / h12 * 100).toFixed(2) + '%"></div>';
        if (gp.seg === 'seg2' && t < W1) nowline = '<div class="book-nowline" style="left:' + ((t + dayMs - W2) / h12 * 100).toFixed(2) + '%"></div>';
      }
      html += '<div class="book-lane"><span class="book-lane-day">' + dayLabel(d.dayStart) + '</span>' +
        '<div class="book-track" style="height:' + gp.H + 'px" data-day="' + d.dayStart + '">' + nowline +
        seg.map((x) => blockHtml(x, d.dayStart)).join('') + '</div></div>';
    }
    html += '</div>';
  }
  g.innerHTML = html;
  g.hidden = false;
  // 20s 轮询会重画列表把气泡清掉：重画后按记录的 bid 原位恢复气泡
  if (popBid) {
    const el = g.querySelector('.book-block[data-bid="' + popBid + '"]');
    const b = loadBook().find((x) => x.id === popBid);
    if (el && b) openBookPop(b, dayLabel(Number(el.closest('.book-track').dataset.day) || base), el);
  }
  // 点击块 → 就地弹出节目详情气泡（完整标题/频道/时段/状态 + 切台/删除）
  g.querySelectorAll('.book-block').forEach((el) => {
    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const track = el.closest('.book-track');
      const dayStart = Number(track && track.dataset.day) || base;
      const list2 = loadBook();
      const b = list2.find((x) => x.id === el.dataset.bid);
      if (!b) return;
      openBookPop(b, dayLabel(dayStart), el);
    });
  });
}

/* 甘特块详情气泡：展示完整节目信息，可就地切台/删除 */
function closeBookPop() {
  const p = document.querySelector('.book-pop');
  if (p) p.remove();
}

function openBookPop(b, dayLabel_, anchor) {
  closeBookPop();
  const g = $('bookGantt');
  if (!g) return;
  const now = Date.now();
  const st = bookStatus(b, now);
  const recurring = b.days && b.days !== 'once';
  const win = bookWindow(b, now);
  const pop = document.createElement('div');
  pop.className = 'book-pop';
  pop._bid = b.id;   // 重画恢复用
  pop.innerHTML =
    '<div class="book-pop-title">' + esc(b.title || b.channel) + '</div>' +
    '<div class="book-pop-meta">' + esc(b.channel) + ' · ' + esc(dayLabel_) + (recurring ? ' · ' + esc(REC_DAYS_LABEL[b.days] || '重复') : '') + '</div>' +
    '<div class="book-pop-meta">' + hm(win.s) + ' – ' + hm(win.e) + ' · 到点自动切台</div>' +
    '<div class="book-pop-meta">状态：' + esc(st) + '</div>' +
    '<div class="book-pop-acts">' +
    '<button class="rec-act" data-bop="play">切到该节目</button>' +
    '<button class="rec-act stop" data-bop="del">删除</button>' +
    '<button class="rec-act" data-bop="close">收起</button></div>';
  g.appendChild(pop);
  // 定位：块正下方，左右夹在容器内；块下方在抽屉可视区放不下时才翻到块上方
  // （翻转判断必须用 .settings-body 可视区，不能用 g 高度——气泡 absolute 超出 g
  //  底部只会让抽屉出滚动条，不影响显示；误判会把气泡翻到莫名其妙的位置）
  const gr = g.getBoundingClientRect(), ar = anchor.getBoundingClientRect();
  const body = g.closest('.settings-body');
  const br2 = body ? body.getBoundingClientRect() : gr;
  const w = 248, estH = 150;
  let left = Math.min(Math.max(ar.left - gr.left, 4), gr.width - w - 4);
  let top = ar.bottom - gr.top + 4;
  const absBottom = gr.top + top + estH;
  if (absBottom > br2.bottom - 8 && ar.top - br2.top > estH + 16) {
    top = ar.top - gr.top - estH - 4;
  }
  pop.style.left = Math.max(4, left) + 'px';
  pop.style.top = Math.max(4, top) + 'px';
  pop.addEventListener('click', (ev) => ev.stopPropagation());
  pop.querySelectorAll('.rec-act').forEach((el) => {
    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const op = el.dataset.bop;
      if (op === 'close') { closeBookPop(); return; }
      if (op === 'play') { closeBookPop(); bookPlay(b); return; }
      if (op === 'del') {
        const list2 = loadBook();
        const idx = list2.findIndex((x) => x.id === b.id);
        if (idx >= 0) {
          list2.splice(idx, 1);
          saveBook(list2);
          toast('已删除预约：' + (b.title || b.channel));
          closeBookPop();
          renderBookList();
        }
      }
    });
  });
  document.addEventListener('click', closeBookPop, { once: true });
}

function renderBookList() {
  const box = $('bookList'), empty = $('bookEmpty');
  if (!box) return;
  const now = Date.now();
  // 清理旧条目（2026-12-01 用户指定）：once 已终结（已播放/已跳过/已错过）超 4 小时删掉；
  // 重复预约长期保留（lastResult 按天记录）。原 30 天太长，列表全被历史条目堆满。
  let list = loadBook().filter((b) => {
    if (b.days && b.days !== 'once') return true;
    const terminal = b.played || b.skipped || now - (b.startTs || 0) > 90 * 1000;
    return !terminal || now - (b.startTs || 0) < 4 * 3600 * 1000;
  });
  if (list.length !== loadBook().length) saveBook(list);
  list.sort((a, b) => bookNextTs(a, now) - bookNextTs(b, now));
  empty.hidden = list.length > 0;
  box.hidden = !list.length;
  renderBookGantt(list, now);
  if (!list.length) return;
  let html = '', lastDay = '';
  for (const b of list) {
    const st = bookStatus(b, now);
    const nextTs = bookNextTs(b, now);
    const day = dayLabel(nextTs);
    if (day !== lastDay) {
      html += '<div class="book-day">' + day + ' · ' + new Date(nextTs).toDateString().slice(0, 3) + '</div>';
      lastDay = day;
    }
    const stCls = st === '已播放' || st === '今天已播' ? 'book-st-done'
      : st === '待播放' ? '' : 'book-st-warn';
    const conflicts = bookConflicts(b, now);
    const recurring = b.days && b.days !== 'once';
    const win = bookWindow(b, now);
    const rangeTxt = recurring
      ? (REC_DAYS_LABEL[b.days] || '重复') + ' ' + hm(win.s) + '–' + hm(win.e) + ' · 下次 ' + day + ' ' + hm(win.s) + ' 自动切台'
      : hm(win.s) + '–' + hm(win.e) + ' · ' + day + ' ' + hm(win.s) + ' 自动切台';
    html += '<div class="rec-item sched" data-bid="' + esc(b.id) + '">' +
      '<div class="rec-top"><span class="rec-title">' + esc(b.title || b.channel) + '</span>' +
      '<span class="rec-state book-st ' + stCls + '">' + st + '</span></div>' +
      '<div class="rec-meta">' + esc(b.channel) + ' · ' + rangeTxt + '</div>' +
      ((st === '已跳过' || st === '今天被跳过') && b.skippedBy ? '<div class="rec-meta rec-err">被「' + esc(b.skippedBy) + '」覆盖</div>' : '') +
      (conflicts.length && (st === '待播放' || st === '即将开始') ? '<div class="rec-meta rec-err">⚠ 与「' + esc(conflicts[0].title || conflicts[0].channel) + '」时段重叠，到点将播后添加的这条' + (conflicts.length > 1 ? ' 等' + conflicts.length + '条' : '') + '</div>' : '') +
      '<div class="rec-acts">' +
      '<button class="rec-act" data-bop="play" data-bid="' + esc(b.id) + '">切到该节目</button>' +
      '<button class="rec-act stop" data-bop="del" data-bid="' + esc(b.id) + '">删除</button>' +
      '</div></div>';
  }
  box.innerHTML = html;
  box.querySelectorAll('.rec-act').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.bid, op = el.dataset.bop;
      const list2 = loadBook();
      const b = list2.find((x) => x.id === id);
      if (!b) return;
      if (op === 'del') {
        list2.splice(list2.indexOf(b), 1);
        saveBook(list2);
        toast('已删除预约：' + (b.title || b.channel));
        renderBookList();
        return;
      }
      if (op === 'play') { bookPlay(b); return; }
    });
  });
}

/* 抽屉通用关闭：收抽屉 + 恢复 mpv 覆盖层（预约/录制/AI 三抽屉同构，之前各写一遍） */
function closeDrawer(id) {
  const el = $(id);
  if (el) el.hidden = true;
  try { mpvCall('overlay', { hidden: mpvPaused }); } catch (e) {}
}
function hideAllDrawers() {
  ['recScrim', 'bookScrim', 'aiScrim', 'watchScrim'].forEach(closeDrawer);
}

/* 到点执行：切台播放。先收所有抽屉并恢复画面层（mpv 层在网页之上） */
function bookPlay(b) {
  const a = state.aggregated.find((x) => normName(x.name) === normName(b.channel));
  if (!a || !a.items.length) { toast('频道不在当前清单里：' + b.channel); return false; }
  hideAllDrawers();
  playChannel(a.items[0].ch, null, false);
  toast('预约播放：' + (b.title || b.channel) + '（' + b.channel + '）');
  return true;
}

/* 30s tick：到点切台（90 秒窗口）、冲突裁决（最新创建的赢）、2 分钟前提醒、错过标记。
   once 用绝对时间一次性；重复预约每天按 timeHM 触发，lastDay+lastResult 记录当天结果 */
function bookTick() {
  const list = loadBook();
  if (!list.length) return;
  const now = Date.now();
  const today = new Date(now).toDateString();
  let dirty = false;
  const due = list.filter((b) => {
    if (b.days && b.days !== 'once') {
      return b.lastDay !== today && ruleDayMatch(b.days, new Date(now)) && bookTargetTs(b, now) <= now;
    }
    return !b.played && !b.skipped && !b.missed && b.startTs <= now;
  });
  if (due.length) {
    // 最后创建的赢（seq 递增）；其余标记跳过。超 90 秒窗口的视为错过（App 没开着）
    let winner = due[0];
    for (const b of due) if ((b.seq || 0) > (winner.seq || 0)) winner = b;
    const wStart = (winner.days && winner.days !== 'once') ? bookTargetTs(winner, now) : winner.startTs;
    const fresh = now - wStart <= 90 * 1000;
    for (const b of due) {
      if (b === winner) continue;
      if (b.days && b.days !== 'once') { b.lastDay = today; b.lastResult = 'skipped'; }
      else { b.skipped = true; }
      b.skippedBy = winner.title || winner.channel;
      dirty = true;
    }
    if (fresh && bookPlay(winner)) {
      if (winner.days && winner.days !== 'once') { winner.lastDay = today; winner.lastResult = 'played'; }
      else { winner.played = true; winner.playedAt = now; }
    } else {
      if (winner.days && winner.days !== 'once') { winner.lastDay = today; winner.lastResult = 'missed'; }
      else { winner.missed = true; }
      toast('预约已错过：' + (winner.title || winner.channel) + ' ' + hm(wStart));
    }
    dirty = true;
  }
  for (const b of list) {
    // 开播前 2 分钟提醒：once 一次；重复预约每天提醒一次（remindDay 防重）
    if (b.days && b.days !== 'once') {
      if (b.lastDay === today || b.remindDay === today) continue;
      if (!ruleDayMatch(b.days, new Date(now))) continue;
      const t0 = bookTargetTs(b, now);
      if (t0 - now <= 120 * 1000 && t0 > now) {
        b.remindDay = today; dirty = true;
        toast('预约提醒：' + (b.title || b.channel) + '（' + b.channel + '）即将在 ' + hm(t0) + ' 开播');
      }
      continue;
    }
    if (b.played || b.skipped || b.missed) continue;
    if (!b.reminded && b.startTs - now <= 120 * 1000 && b.startTs > now) {
      b.reminded = true; dirty = true;
      toast('预约提醒：' + (b.title || b.channel) + '（' + b.channel + '）即将在 ' + hm(b.startTs) + ' 开播');
    }
  }
  if (dirty) {
    saveBook(list);
    if (!$('bookScrim').hidden) renderBookList();
  }
}

/* 预约序号：冲突裁决「最新添加的赢」依赖 seq 递增 */
let BOOK_SEQ = Date.now() % 100000;

/* 频道节目预览公共渲染：预约抽屉与定时录制同款交互——选频道列今日节目，
   点节目行回填时间。onPick 收 { title, hm, start, stop }（start/stop 为节目起止时间戳） */
async function renderChannelEpgPreview(boxId, sel, onPick) {
  const box = $(boxId);
  if (!box) return;
  const ch = (sel._chans || []).find((c) => normName(c.name) === sel.value);
  if (!ch) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = '<div class="rec-empty">节目表加载中…</div>';
  let list = [];
  try {
    const epg = await loadEpg();
    const key = epgKey(ch.tvgId, ch.name);
    list = epg.map.get(key) || epg.map.get(normName(ch.name)) || [];
  } catch (e) { /* 无节目表静默 */ }
  const now = Date.now();
  const rows = list.filter((p) => p.stop > now).slice(0, 12);
  if (!rows.length) {
    box.innerHTML = '<div class="rec-empty">该频道暂无节目表数据，直接填时间添加即可。</div>';
    return;
  }
  box.innerHTML = rows.map((p) =>
    '<div class="rule-epg-row" data-t="' + esc(p.title || '') + '" data-hm="' + hm(p.start) +
    '" data-s="' + p.start + '" data-e="' + p.stop + '">' +
    '<span class="rule-epg-time">' + hm(p.start) + '–' + hm(p.stop) + '</span>' +
    '<span class="rule-epg-name">' + esc(p.title || '—') + '</span></div>').join('');
  box.querySelectorAll('.rule-epg-row').forEach((el) => {
    el.addEventListener('click', () => {
      onPick({ title: el.dataset.t, hm: el.dataset.hm, start: +el.dataset.s, stop: +el.dataset.e });
      box.querySelectorAll('.rule-epg-row').forEach((x) => x.classList.toggle('on', x === el));
    });
  });
}

function setupBooking() {
  try {
    if (window.__bookBound) return;
    window.__bookBound = true;
    $('bookBtn').addEventListener('click', openBookDrawer);
    $('bookClose').addEventListener('click', closeBookDrawer);
    $('bookScrim').addEventListener('click', (e) => { if (e.target === $('bookScrim')) closeBookDrawer(); });

    // 频道下拉 + 节目预览（点节目行填开播时间，与定时录制同款交互）
    const bookSel = $('bookChannel');
    const renderBookEpg = () => renderChannelEpgPreview('bookEpg', bookSel, (p) => {
      bookSel._epg = { title: p.title, start: p.start, stop: p.stop };
      $('bookTime').value = p.hm;
    });
    bookSel.addEventListener('change', () => { bookSel._epg = null; renderBookEpg(); });
    $('bookAddBtn').addEventListener('click', () => {
      const chans = bookSel._chans || [];
      const ch = chans.find((c) => normName(c.name) === bookSel.value);
      if (!ch) { toast('请先选一个频道'); return; }
      const t = $('bookTime').value;
      if (!t) { toast('请设置开播时间'); return; }
      const days = $('bookDays') ? $('bookDays').value : 'once';
      const recurring = days !== 'once';
      let startTs, stopTs, title;
      if (bookSel._epg) {
        title = bookSel._epg.title;
        stopTs = bookSel._epg.stop;
        startTs = bookSel._epg.start;
      } else {
        const [hh, mm] = t.split(':').map(Number);
        const d = new Date(); d.setHours(hh || 0, mm || 0, 0, 0);
        startTs = d.getTime();
      }
      // 重复预约：startTs 只作首日参考，真正触发按 timeHM+days 每天对齐
      const timeHM = t;
      if (recurring) {
        const [hh, mm] = t.split(':').map(Number);
        const d = new Date(); d.setHours(hh || 0, mm || 0, 0, 0);
        startTs = d.getTime();
      }
      const list = loadBook();
      const dup = recurring
        ? list.some((b) => b.channel === ch.name && b.timeHM === timeHM && b.days === days)
        : list.some((b) => b.channel === ch.name && Math.abs((b.startTs || 0) - startTs) < 60000);
      if (dup) { toast('该频道同一时间已有预约'); return; }
      const list2 = loadBook();
      const entry = {
        id: 'b' + Date.now() + Math.random().toString(36).slice(2, 6),
        seq: ++BOOK_SEQ,
        channel: ch.name, tvgId: ch.tvgId || '',
        title: title || (ch.name + ' ' + hm(startTs)),
        startTs, stopTs, created: Date.now(),
        days, timeHM,
      };
      list2.push(entry);
      saveBook(list2);
      // 手动填时间（没点节目行）时异步按时间查 EPG 补节目名与时长
      if (!title) {
        loadEpg().then((epg) => {
          const key = epgKey(ch.tvgId, ch.name);
          const hit = (epg.map.get(key) || epg.map.get(normName(ch.name)) || [])
            .find((p) => Math.abs(p.start - bookTargetTs(entry)) < 25 * 60000);
          if (hit) {
            const cur = loadBook().find((x) => x.id === entry.id);
            if (cur && !cur.played) {
              cur.title = hit.title || cur.title;
              cur.stopTs = hit.stop;
              saveBook(loadBook().map((x) => x.id === entry.id ? cur : x));
              if (!$('bookScrim').hidden) renderBookList();
            }
          }
        }).catch(() => {});
      }
      const cfs = bookConflicts(entry);
      toast('已预约：' + entry.title + '（' + (REC_DAYS_LABEL[days] || '仅一次') + '）' +
        ' ' + dayLabel(bookNextTs(entry)) + ' ' + hm(bookNextTs(entry)) +
        (cfs.length ? ' ⚠ 与「' + (cfs[0].title || cfs[0].channel) + '」重叠，到点播这条' : '，到点自动切台'));
      renderBookList();
    });
    setInterval(bookTick, 30000);
    setTimeout(bookTick, 3000);
    renderBookList();
    bookEpgRenderer = renderBookEpg;
  } catch (e) { toast('预约面板初始化失败：' + e.message); }
}
let bookEpgRenderer = null;

/* 抽屉开/关（与录制抽屉同款：mpv 画面层收起/恢复） */
function openBookDrawer() {
  try {
    $('bookScrim').hidden = false;
    mpvCall('overlay', { hidden: true });
    fillChannelSelect('bookChannel');
    if (typeof bookEpgRenderer === 'function') bookEpgRenderer();
    renderBookList();
  } catch (e) { toast('预约面板打开失败：' + e.message); }
}
function closeBookDrawer() {
  closeDrawer('bookScrim');
}

function refreshRecDirLabel() {
  recCall('rec-dir').then((r) => {
    if (!r || !r.dir) return;
    const em = $('recDirLabel');
    const home = r.dir.startsWith('/Users/') ? r.dir.replace(/^\/Users\/[^/]+/, '~') : r.dir;
    if (em) em.textContent = home + '/按频道分目录';
    $('recDirResetBtn').hidden = !!r.default;
  });
}

async function updateRecBadge() {
  const badge = $('recBadge');
  if (!badge) return;
  const tasks = await recListTasks();
  const n = tasks.filter((t) => t.status === 'recording' || t.status === 'remuxing').length;
  badge.hidden = !n;
  badge.textContent = n > 9 ? '9+' : String(n);
  // 抽屉开着时顺带刷新任务列表：确保「开始录制/定时到点」20 秒内必然出现在列表里
  if (!$('recScrim').hidden) refreshRecDrawer();
}

/* 「录当前台」：立即开录 N 分钟，地址用当前播放链路（含中继解析） */
async function recCurrentChannel(min) {
  const cur = state.current;
  if (!cur) { toast('先选一个频道再录'); return; }
  const url = resolvePlayUrl(cur.url);
  const [, err] = await recCreate(url, cur.name, cur.name + ' ' + hm(Date.now()), Date.now(), min * 60000);
  const durTxt = min === 0 ? '（不限时长）'
    : min >= 60 ? '（' + (min % 60 === 0 ? (min / 60) + ' 小时' : Math.floor(min / 60) + ' 小时 ' + (min % 60) + ' 分') + '）'
    : '（' + min + ' 分钟）';
  toast(err ? '创建失败：' + err : '开始录制 ' + cur.name + durTxt);
  if (!err) { updateRecBadge(); refreshRecDrawer(); }
}

/* 抽屉开/关独立成函数：按钮点击与菜单（__kaitaiMenu 'rec'/'ai'）共用同一路径。
 * 打开时必须收起原生 mpv 画面层 —— mpv 视图在网页之上，不收会正好把居中的
 * 抽屉面板整个盖住（实测现象：只见背景模糊、面板「弹不出来」，与设置面板
 * 当年的坑同款，setSettingsOpen 里同款处理）。关闭时按暂停态恢复画面层。 */
function openRecDrawer() {
  try {
    $('recScrim').hidden = false;
    mpvCall('overlay', { hidden: true });
    fillChannelSelect('ruleChannel');   // 定时规则下拉（当前台/收藏/最近/央视，幂等）
    if (ruleEpgRenderer) ruleEpgRenderer();   // 节目预览
    refreshRecDrawer();
  } catch (e) { toast('录制面板打开失败：' + e.message); }
}
function closeRecDrawer() {
  closeDrawer('recScrim');
}
function openAiDrawer() {
  try {
    $('aiScrim').hidden = false;
    mpvCall('overlay', { hidden: true });
    if (!aiMsgs.length) {
      aiMsgs = loadAiChat();   // 恢复上次会话（含可点击的创建录制按钮）
      if (!aiMsgs.length) {
        aiMsgs.push({ role: 'assistant', text: '我是你的节目管家，直接问我「今晚有什么好看的」或「帮我录 XX 台的 XX」。' });
        saveAiChat();
      }
      aiChatRender(aiMsgs);
    }
    loadAiModels(false);   // 静默刷新模型下拉；失败保留手填模型
  } catch (e) { toast('AI 管家打开失败：' + e.message); }
}
function closeAiDrawer() {
  closeDrawer('aiScrim');
}

function setupRecording() {
  if (!REC_SUPPORT) return;
  try {
    $('stageTop').hidden = false;   // 画面上方工具条：录制任务入口

  // 保存格式 seg：录制抽屉内（设置面板里的重复入口已随死 section 移除）
  const bindSeg = (id) => {
    const seg = $(id);
    if (!seg) return;
    const syncOther = (x) => { const el = $(x); if (el) el.querySelectorAll('button').forEach((n) =>
      n.classList.toggle('on', n.dataset.v === recFormat())); };
    const sync = () => syncOther(id);
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      try { localStorage.setItem(REC_FORMAT_KEY, b.dataset.v); } catch (err) {}
      sync();
    });
    sync();
  };
  bindSeg('recFormat');

  // 保存位置：自定义目录（系统选择面板）+ 恢复默认
  $('recPickDirBtn').addEventListener('click', async () => {
    const r = await recCall('rec-pickdir');
    if (r && r.__error) { toast('选择失败：' + r.__error); return; }
    if (r && r.dir) { toast('保存位置已更改'); refreshRecDirLabel(); }
  });
  $('recDirResetBtn').addEventListener('click', async () => {
    await recCall('rec-dir', { path: '' });
    toast('已恢复默认保存位置');
    refreshRecDirLabel();
  });

  const ruleSel = $('ruleChannel');   // v1.2.9 重写时漏了定义导致 sel 未定义崩溃（自检抓出）
  ruleSel._epgTitle = '';
  ruleSel.addEventListener('change', () => { ruleSel._epgTitle = ''; renderRuleEpg(); });
  /* 定时配置的节目预览：选频道后列出今日节目，点节目行填时间（模块级，openRecDrawer 也调用） */
  $('ruleAddBtn').addEventListener('click', async () => {
    const sel2 = $('ruleChannel');
    const chans = sel2._chans || [];
    const ch = chans.find((c) => normName(c.name) === sel2.value);
    const t = $('ruleTime').value;
    const dur = Math.max(5, +$('ruleDur').value || 30);
    const days = $('ruleDays') ? $('ruleDays').value : 'once';
    if (!ch) { toast('请先选一个频道'); return; }
    if (!t) { toast('请设置开播时间'); return; }
    // 按时间查节目表：拿节目名 + 实际起止（判断「已开播且未播完」要用 stop）
    const [hh, mm] = t.split(':').map(Number);
    const target = (() => { const d = new Date(); d.setHours(hh || 0, mm || 0, 0, 0); return d.getTime(); })();
    let epgHit = null;
    try {
      const epg = await loadEpg();
      const key = epgKey(ch.tvgId, ch.name);
      const list = epg.map.get(key) || epg.map.get(normName(ch.name)) || [];
      epgHit = list.find((p) => Math.abs(p.start - target) < 25 * 60000) || null;
    } catch (e) { /* 无节目表照常建规则 */ }
    // 标题：优先点选的节目行，其次节目表命中，最后回退频道名
    const title = sel2._epgTitle
      ? sel2._epgTitle + '（' + t + ' ' + ch.name + '）'
      : (epgHit && epgHit.title ? epgHit.title + '（' + t + ' ' + ch.name + '）' : ch.name + ' 定时录制');
    const url = chanPlayUrl(ch);   // 聚合条目没有 .url，必须从 items[].ch 取（曾因此规则 url 为空）

    // 开始时间已过：若节目大概率还在播（EPG stop 未到；无节目表时按「目标时间+录制时长」兜底），
    // 直接立即录制剩余部分到结束（用户 2026-12-01 指定）。
    // 仅一次不落规则（任务已在列表里）；每天/工作日/周末仍建规则供后续日期使用
    const passed = target <= Date.now();
    let immStop = 0;   // 立即录制的预计结束时间（epoch ms）
    if (passed) {
      if (epgHit && epgHit.stop > Date.now()) immStop = epgHit.stop;
      else if (!epgHit && target + dur * 60000 > Date.now()) immStop = target + dur * 60000;
    }
    if (immStop) {
      const remainSec = Math.round((immStop - Date.now()) / 1000) + 240;
      const [, err] = await recCreate(url, ch.name, title, Date.now(), remainSec);
      if (days !== 'once') {
        recAddRule({ channel: ch.name, url, tvgId: ch.tvgId || '', title, timeHM: t, durMin: dur, days });
      }
      toast(err ? '创建失败：' + err
        : '节目已开播，直接开始录制剩余 ' + Math.max(1, Math.round((immStop - Date.now()) / 60000)) + ' 分钟：' + title);
      refreshRecDrawer();
      if (!err) updateRecBadge();
      return;
    }

    recAddRule({ channel: ch.name, url, tvgId: ch.tvgId || '', title, timeHM: t, durMin: dur, days });
    const daysTxt = REC_DAYS_LABEL[days] || '仅一次';
    toast('已添加定时规则：' + title + '（' + daysTxt + '，到点自动录）');
    refreshRecDrawer();   // 任务列表 + 规则区一起刷新（v1.3.2 只刷规则区，列表停留旧状态）
  });

  /* 定时配置的节目预览：选频道后列出今日节目，点节目行填时间（公共渲染，openRecDrawer 也调用） */
  const renderRuleEpg = () => renderChannelEpgPreview('ruleEpg', ruleSel, (p) => {
    $('ruleTime').value = p.hm;
    ruleSel._epgTitle = p.title;
  });
  ruleEpgRenderer = renderRuleEpg;

  // 压缩开关
  const cmp = $('recCompress');
  const syncCmp = () => cmp.setAttribute('aria-checked', String(recCompress()));
  cmp.addEventListener('click', () => {
    const next = !recCompress();
    try { localStorage.setItem(REC_COMPRESS_KEY, next ? '1' : '0'); } catch (e) {}
    syncCmp();
    toast(next ? '录制后将自动压缩为 HEVC 1080p（体积约减半，转码需等一会）'
               : '已关闭录制后压缩，保持无损原样');
  });
  syncCmp();

  // 历史搜索
  $('recSearch').addEventListener('input', () => { refreshRecDrawer(); });

  $('recBtn').addEventListener('click', openRecDrawer);
  $('recClose').addEventListener('click', closeRecDrawer);
  $('recScrim').addEventListener('click', (e) => { if (e.target === $('recScrim')) closeRecDrawer(); });

  // 「立即录制当前台」：滑杆选时长（0=不限时长，手动点停止；30分钟~12小时离散档位）
  const REC_DUR_STEPS = [0, 30, 60, 90, 120, 180, 240, 300, 360, 480, 600, 720];
  const durLabel = (min) => min === 0
    ? '当前台 · 不限时长（点「停止」结束）'
    : min >= 60
      ? '当前台 · ' + (min % 60 === 0 ? (min / 60) + ' 小时' : Math.floor(min / 60) + ' 小时 ' + (min % 60) + ' 分')
      : '当前台 · ' + min + ' 分钟';
  const range = $('recDurRange'), durL = $('recDurLabel');
  const stepMin = () => { const v = REC_DUR_STEPS[+range.value]; return v === undefined ? 60 : v; };
  const syncDur = () => { durL.textContent = durLabel(stepMin()); };
  range.addEventListener('input', syncDur);
  syncDur();
  $('recDurGo').addEventListener('click', () => recCurrentChannel(stepMin()));

  // 徽标 20s 轮询 + 「每天」规则 60s tick（录制是原生侧的事，网页只管派发和展示）
  updateRecBadge();
  recBadgeTimer = setInterval(updateRecBadge, 20000);
  recRuleTimer = setInterval(recRuleTick, 60000);
  setTimeout(recRuleTick, 3000);
  window.__recBound = true;   // 原生启动自检读这个标记
  } catch (e) {
    toast('录制功能初始化失败：' + e.message);
    try { localStorage.setItem('kaitai-rec-err', String(e.stack || e.message)); } catch (err) {}
    nativeBridge && nativeBridge.postMessage({ action: 'jslog', msg: 'setupRecording: ' + e.message });
  }
}

/* ---------- EPG 定时规则 ----------
 * 规则按「频道 + HH:MM + 标题」对齐：到点前先查 EPG 拿到当天的实际起止
 * （节目表每天会漂几分钟），再按 ±2 分钟缓冲派发一次性任务。
 * days: 'once'（仅一次，默认；录完自动清除）/ 'all'（每天）/ 'weekday'（周一~五）/
 * 'weekend'（周六日），规则列表里点击天数徽标循环切换。 */

function loadRecRules() {
  try { return JSON.parse(localStorage.getItem(REC_RULES_KEY) || '[]') || []; }
  catch (e) { return []; }
}
function saveRecRules(rules) {
  try { localStorage.setItem(REC_RULES_KEY, JSON.stringify(rules)); } catch (e) {}
}
function recAddRule(rule) {
  const rules = loadRecRules();
  if (!rule.days) rule.days = 'once';   // 默认仅一次：录完自动清除，要重复得手动切「每天」
  const k = rule.channel + '|' + rule.timeHM + '|' + rule.title;
  if (rules.some((r) => r.channel + '|' + r.timeHM + '|' + r.title === k)) return;
  rules.push(Object.assign({ id: 'r' + Date.now() + Math.random().toString(36).slice(2, 6) }, rule));
  saveRecRules(rules);
}
const REC_DAYS_LABEL = { once: '仅一次', all: '每天', weekday: '仅工作日', weekend: '仅周末' };
function ruleDayMatch(days, date) {
  const dow = date.getDay();
  if (days === 'weekday') return dow >= 1 && dow <= 5;
  if (days === 'weekend') return dow === 0 || dow === 6;
  return true;   // once / all：不限星期（once 的一次性由 done 标记保证）
}

async function recRuleTick() {
  const rules = loadRecRules();
  const tickLog = (m) => { try { recCall('jslog', { msg: '[tick] ' + m }); } catch (e) {} };
  tickLog('rules=' + rules.length);
  if (!rules.length) return;
  let epg;
  try { epg = await loadEpg(); } catch (e) { tickLog('epg_error=' + e.message); return; }
  const now = new Date();
  const nowTs = now.getTime();
  const today = now.toISOString().slice(0, 10);
  let dirty = false;
  for (const rule of rules) {
    // 仅一次：已触发（done）的规则，错过补录窗口（6 小时）过后自动清除——
    // 任务本身已在任务列表里，规则留着只会误导
    if (rule.days === 'once' && rule.done) {
      const stale = !rule.missedStart || (nowTs - rule.missedStart > 6 * 3600 * 1000);
      if (stale) { rules.splice(rules.indexOf(rule), 1); dirty = true; }
      tickLog('skip done ' + (rule.title || '').slice(0, 14));
      continue;
    }
    if (rule.lastDay === today) { tickLog('skip lastDay ' + (rule.title || '').slice(0, 14)); continue; }
    // 天数模式不匹配今天（仅工作日/仅周末）→ 整天跳过
    if (!ruleDayMatch(rule.days, now)) continue;
    // 时间窗：今天该节目开播前后 40 分钟内找匹配（节目表漂移兜底）
    const [h, m] = String(rule.timeHM || '').split(':').map(Number);
    if (!(h >= 0 && m >= 0)) continue;
    const noon = new Date(); noon.setHours(h, m, 0, 0);
    const target = noon.getTime();
    const missed = nowTs - target;   // 正数=已过开播时间
    if (missed > 40 * 60000) {
      // 已过窗：标记 lastDay 防止每天重复提醒；近 6 小时内的错过提供补录
      rule.lastDay = today;
      if (rule.days === 'once') rule.done = true;   // 仅一次：错过也视为已消费，补录窗口过后自动清除
      if (missed < 6 * 3600 * 1000 && !rule.missedNotified) {
        rule.missedNotified = true;
        dirty = true;
        notifyMissedRule(rule, target);
      }
      continue;
    }
    if (Math.abs(target - nowTs) > 40 * 60000) continue;
    const key = epgKey(rule.tvgId, rule.channel);
    const list = epg.map.get(key) || epg.map.get(normName(rule.channel)) || [];
    tickLog('probe ' + rule.channel + ' ' + rule.timeHM + ' key=' + key + ' listLen=' + list.length +
      ' lastDay=' + (rule.lastDay || '-') + ' days=' + (rule.days || '-'));
    // 存量规则自愈：v1.4.4 前手动添加的规则 url 为空（聚合条目无 .url），按频道名补线路地址
    if (!rule.url) {
      const a = state.aggregated.find((x) => normName(x.name) === normName(rule.channel));
      const u = a ? chanPlayUrl(a) : '';
      if (u) { rule.url = u; dirty = true; tickLog('url_heal ' + rule.channel + ' -> ' + u.slice(0, 40)); }
    }
    // 规则里存的若是本机 ysp 中继地址，校正到当前 origin（中继端口万一变化时自动跟随）
    if (rule.url && window.__yspRelay) {
      const m = /^https?:\/\/127\.0\.0\.1:\d+(\/ysp\/[a-z0-9]+\.m3u8)$/.exec(rule.url);
      if (m && location.origin + m[1] !== rule.url) {
        rule.url = location.origin + m[1];
        dirty = true;
        tickLog('url_rebind ' + rule.channel + ' -> ' + rule.url);
      }
    }
    // 节目匹配：优先按基础标题（去掉「（22:23 CCTV6电影）」这类后缀，v1.3.3 起规则标题
    // 都带时间频道后缀，拿整段去 includes 必然失败 → 规则永远排不上任务，2026-12-01 实锤）；
    // 标题匹配不到时退回纯时间匹配（±25 分钟窗口本身已收紧）
    const baseTitle = (rule.title || '').split('（')[0].trim();
    const hit = list.find((p) => Math.abs(p.start - target) < 25 * 60000 &&
      baseTitle && (p.title || '').includes(baseTitle)) ||
      list.find((p) => Math.abs(p.start - target) < 25 * 60000) || null;
    tickLog('hit=' + (hit ? (hit.title + ' ' + hm(hit.start) + '-' + hm(hit.stop)) : 'none'));
    if (!hit) continue;
    // 节目已播完：标记今天已处理，不再重试
    if (hit.stop <= nowTs) { rule.lastDay = today; dirty = true; continue; }
    rule.missedNotified = false;
    dirty = true;
    // 已开播且还在播：直接录制剩余部分（与添加时「时间已过直接录」行为一致）
    if (hit.start <= nowTs) {
      const remainSec = (hit.stop - nowTs) / 1000 + 240;
      const [, err] = await recCreate(rule.url || '',
        rule.channel, rule.title, Date.now(), remainSec);
      tickLog('dispatch_imm err=' + (err || 'ok') + ' url=' + (rule.url || '').slice(0, 24) +
        ' remainMin=' + Math.round(remainSec / 60000));
      // lastDay 只在创建成功后记录（旧版先记后创建，失败即当天永久卡死——2026-12-01 实锤修复）
      if (!err) {
        rule.lastDay = today;
        if (rule.days === 'once') rule.done = true;
        toast('节目已开播，直接录制剩余 ' + Math.max(1, Math.round((hit.stop - nowTs) / 60000)) + ' 分钟：' + rule.title);
      }
      continue;
    }
    // 未来节目：正常排队（提前 2 分钟起录 + 结束后 4 分钟缓冲）
    const [, err] = await recCreate(rule.url || '',
      rule.channel, rule.title, hit.start - 120000, (hit.stop - hit.start) / 1000 + 240);
    tickLog('dispatch err=' + (err || 'ok'));
    if (!err) {
      rule.lastDay = today;
      if (rule.days === 'once') rule.done = true;   // 仅一次：成功排队即消费
      toast('定时录制已排队：' + rule.title);
    }
  }
  if (dirty) {
    saveRecRules(rules);
    // 仅一次规则被消费/清除、或任务派发后，抽屉开着就同步刷新列表
    if (!$('recScrim').hidden) refreshRecDrawer();
  }
}

/* 错过的定时录制提示：任务列表的定时条目上会出现「回看补录」按钮（仅源支持回看时） */
function notifyMissedRule(rule, targetTs) {
  // 补录可行性：同名频道支持回看（catchup）才能录过去的时间段
  const ch = state.aggregated.find((a) => normName(a.name) === normName(rule.channel));
  const canCatchup = ch ? channelSupportsCatchup(ch) : false;
  toast('错过的定时录制：' + (rule.title || rule.channel) + ' ' + (rule.timeHM || '') +
    (canCatchup ? '，可到任务列表补录' : '（该源不支持回看，无法补录）'));
  if (canCatchup) {
    rule.canCatchup = true;
    rule.missedStart = targetTs - 120000;
  }
}

/* 补录：用该频道的回看地址录过去的时间段（时长按规则 durMin）；入口在任务列表的定时条目上 */
async function recCatchupMissed(ruleId) {
  const rules = loadRecRules();
  const rule = rules.find((x) => x.id === ruleId);
  if (!rule) return;
  const ch = state.aggregated.find((a) => normName(a.name) === normName(rule.channel));
  if (!ch || !channelSupportsCatchup(ch)) { toast('该源不支持回看，无法补录'); return; }
  const start = rule.missedStart || Date.now() - 30 * 60000;
  const stop = start + (rule.durMin ? rule.durMin * 60000 : 30 * 60000);
  const url = catchupUrl(ch, start, stop);
  const [, err] = await recCreate(url, rule.channel,
    '补录 ' + (rule.title || rule.channel), Date.now(), (stop - Date.now()) / 1000);
  toast(err ? '补录失败：' + err : '补录已开始：' + (rule.title || rule.channel));
  updateRecBadge();
  refreshRecDrawer();
}

/* ---------- AI 节目管家（App 内；对话式推荐 + 一句话建录制任务） ----------
 * 请求由原生 ai 桥代理（绕 CORS，OpenAI 兼容 /chat/completions）。
 * 协议：模型用 <<REC>>{json}<<END>> 标记要录的节目，前端解析成任务按钮。 */

/* 主流服务商预设（2026-12-01）：全走 OpenAI 兼容 /chat/completions，
 * 地址必须带版本段（DeepSeek 的 /anthropic 是 Claude 兼容端点，拼
 * /chat/completions 会 404 —— 用户已实测踩坑） */
const AI_PRESETS = [
  { id: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'qwen', name: '通义千问', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { id: 'kimi', name: 'Kimi', url: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { id: 'glm', name: '智谱GLM', url: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'custom', name: '自定义', url: '', model: '' },
];

function loadAiCfg() {
  try { return JSON.parse(localStorage.getItem(AI_CFG_KEY) || '{}') || {}; }
  catch (e) { return {}; }
}
function saveAiCfg(cfg) {
  try { localStorage.setItem(AI_CFG_KEY, JSON.stringify(cfg)); } catch (e) {}
}

/* 给模型的节目上下文：收藏频道 + 当前台优先，最多 30 个台、未来 12 小时，
 * 每行带可录地址（resolvePlayUrl 解析过，AI 原样回传即可建任务）。 */
async function buildAIContext() {
  const now = Date.now();
  const horizon = now + 12 * 3600 * 1000;
  let epg = null;
  try { epg = await loadEpg(); } catch (e) {}
  const cur = state.current;
  const favNames = state.favs.map((k) => k.split('::').pop());
  const seen = new Set();
  const chans = [];
  const push = (c) => {
    const k = normName(c.name);
    if (!k || seen.has(k) || chans.length >= 30) return;
    seen.add(k); chans.push(c);
  };
  if (cur) push(cur);
  state.aggregated.filter((c) => favNames.includes(c.name)).forEach(push);
  state.aggregated.forEach(push);
  const lines = [];
  for (const c of chans) {
    const key = epgKey(c.tvgId, c.name);
    const list = epg ? (epg.map.get(key) || epg.map.get(normName(c.name)) || []) : [];
    const progs = list.filter((p) => p.stop > now && p.start < horizon);
    // 聚合条目没有 .url，必须走 chanPlayUrl 从 items[].ch 取（直接 c.url 曾全为 undefined，
    // 导致 AI 以为所有频道都「录不了」）
    const url = chanPlayUrl(c);
    const head = c.name + ' [url=' + url + ']';
    if (!progs.length) { lines.push(head + ': 节目表暂无'); continue; }
    lines.push(head + ': ' + progs.map((p) => hm(p.start) + '-' + hm(p.stop) + ' ' + (p.title || '?')).join('、'));
  }
  return '当前时间：' + new Date().toLocaleString('zh-CN') +
    '。用户正在看：' + (cur ? cur.name : '无') +
    '。可用频道及未来 12 小时节目表（url 为录制用地址，为空 = 该频道当前线路不支持录制，但预约播放不受影响）：\n' + lines.join('\n');
}

function aiChatRender(msgs) {
  $('aiMsgs').innerHTML = msgs.map((m, mi) => {
    if (m.role === 'user') return '<div class="ai-msg user">' + esc(m.text) + '</div>';
    // 助手消息：<<REC>>/<<BOOK>> 块解析成创建按钮，其余按纯文本显示
    const recs = m.recs || [];
    const books = m.books || [];
    const plain = (m.text || '').replace(/<<REC>>[\s\S]*?<<END>>/g, '').replace(/<<BOOK>>[\s\S]*?<<END>>/g, '');
    let html = '<div class="ai-msg bot">' + esc(plain.trim()).replace(/\n/g, '<br>') + '</div>';
    if (recs.length) {
      html += recs.map((r, ri) =>
        '<button class="ai-rec-btn" data-mi="' + mi + '" data-ri="' + ri + '">⏺ 创建录制：' + esc(r.title || r.channel) +
        (r.time ? '（' + esc(r.time) + '）' : '') + '</button>').join('');
    }
    if (books.length) {
      html += books.map((b, bi) =>
        '<button class="ai-rec-btn book" data-mi="' + mi + '" data-bi="' + bi + '">⏰ 创建预约：' + esc(b.title || b.channel) +
        (b.time ? '（' + esc(b.date || '') + ' ' + esc(b.time) + (b.days && b.days !== 'once' ? ' · ' + esc(b.days) : '') + '）' : '') + '</button>').join('');
    }
    return html;
  }).join('');
  $('aiMsgs').querySelectorAll('.ai-rec-btn').forEach((el) => {
    el.addEventListener('click', async () => {
      const msg = aiMsgs[+el.dataset.mi] || {};
      el.disabled = true;
      // 预约按钮：date+time+days 组装成 kaitai-book-list 条目（与手动添加同构）
      if (el.dataset.bi !== undefined) {
        const b = (msg.books || [])[+el.dataset.bi] || {};
        const days = ['all', 'weekday', 'weekend'].includes(b.days) ? b.days : 'once';
        const timeHM = /^\d{1,2}:\d{2}$/.test(b.time || '') ? b.time : '20:00';
        let startTs = Date.now();
        if (/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) {
          const d = new Date(b.date + 'T' + timeHM.padStart(5, '0') + ':00');
          if (!isNaN(d)) startTs = d.getTime();
        } else {
          const [hh, mm] = timeHM.split(':').map(Number);
          const d = new Date(); d.setHours(hh || 0, mm || 0, 0, 0);
          startTs = d.getTime();
        }
        const list = loadBook();
        const entry = {
          id: 'b' + Date.now() + Math.random().toString(36).slice(2, 6),
          seq: ++BOOK_SEQ,
          channel: b.channel || '', tvgId: '',
          title: b.title || (b.channel || '预约') + ' ' + hm(startTs),
          startTs, stopTs: startTs + Math.max(5, +b.durMin || 30) * 60000,
          created: Date.now(), days, timeHM,
        };
        list.push(entry);
        saveBook(list);
        el.textContent = '✓ 已创建预约任务';
        renderBookList();
        updateRecBadge();
        toast('已创建预约：' + entry.title + '（' + entry.channel + ' ' + (days === 'once' ? dayLabel(startTs) + ' ' : REC_DAYS_LABEL[days] + ' ') + timeHM + '）');
        return;
      }
      const rec = (msg.recs || [])[+el.dataset.ri] || {};
      const [, err] = await recCreate(rec.url, rec.channel || '录制', rec.title || rec.channel,
        rec.startAt || Date.now(), rec.durMin ? rec.durMin * 60000 : 0);
      if (err) { el.disabled = false; toast('创建失败：' + err); return; }
      el.textContent = '✓ 已创建录制任务';
      updateRecBadge();
    });
  });
  $('aiMsgs').scrollTop = $('aiMsgs').scrollHeight;
}

/* 会话态：文本 + REC 块都挂在 aiMsgs 各消息上，渲染和按钮引用同一份数据 */
let aiMsgs = [];
let aiBusy = false;

async function aiSendFlow(text) {
  const cfg = loadAiCfg();
  if (!cfg.url || !cfg.model) {
    $('aiHint').textContent = '请先在 设置 → AI 管家 里填写接口地址和模型名';
    return;
  }
  if (aiBusy || !text.trim()) return;
  aiBusy = true;
  $('aiHint').textContent = '';
  aiMsgs.push({ role: 'user', text: text.trim() });
  saveAiChat();
  aiChatRender(aiMsgs);
  $('aiSend').disabled = true;
  $('aiInput').value = '';
  const thinking = document.createElement('div');
  thinking.className = 'ai-msg bot dim';
  thinking.textContent = '思考中…';
  $('aiMsgs').appendChild(thinking);
  $('aiMsgs').scrollTop = $('aiMsgs').scrollHeight;

  try {
    const context = await buildAIContext();
    const sys = '你是 IPTV 应用的「AI 节目管家」。根据节目表回答用户问题、推荐节目。' +
      '介绍节目时：节目表里的信息（频道/时间/片名）必须与给出的节目表一致；' +
      '剧情、演员等背景知识可以用你自己的知识补充，但没把握就明说「我不确定」，绝不编造。' +
      '节目表里没有的深度资料（剧情简介等），如实说明拿不到，再用自己的知识尽力介绍。\n' +
      '你有两种任务能力，按用户意图选用：\n' +
      '① 录制（用户说录/录制/记下来，想存成视频文件）：输出录制指令，格式严格为：\n' +
      '<<REC>>{"channel":"频道名","title":"节目名","url":"上面给的url原样","startAt":毫秒时间戳,"durMin":分钟数,"time":"HH:MM"}<<END>>\n' +
      '录制规则：startAt = 节目开播时间减 2 分钟；durMin = 节目时长加 4 分钟；录制指令只基于节目表给出的 url；' +
      'url 为空的频道不支持录制——此时若用户主要是想看该节目，改建议预约播放。\n' +
      '② 预约播放（用户说预约/预约任务/到点自动切台/想看，不想存文件）：输出预约指令，格式严格为：\n' +
      '<<BOOK>>{"channel":"频道名","title":"节目名","date":"YYYY-MM-DD","time":"HH:MM","durMin":分钟数,"days":"once或all或weekday或weekend"}<<END>>\n' +
      '预约规则：date 用当前时间推算（今天=今天的日期）；days 缺省 once（每天/工作日/周末用 all/weekday/weekend）；' +
      'durMin = 节目时长（拿不准就 30）；预约不需要 url，任何频道都能约；' +
      '两种指令都只基于节目表里真实存在的节目，不编造；同一类任务可一次输出多条指令块。\n' +
      '回复用简体中文，简洁口语。';
    const payload = {
      model: cfg.model,
      messages: [
        { role: 'system', content: sys + '\n\n' + context },
        ...aiMsgs.slice(-8).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.text })),
      ],
      temperature: 0.5,
    };
    const r = await recCall('ai', { url: cfg.url, apiKey: cfg.key || '', payload });
    thinking.remove();
    if (!r) throw new Error('原生桥无响应');
    if (r.__error) throw new Error(r.__error);
    let content = '';
    try {
      const j = JSON.parse(r.text);
      content = (j.choices && j.choices[0] && j.choices[0].message &&
        (j.choices[0].message.content || j.choices[0].message.reasoning_content)) || '';
      if (!content && j.error) throw new Error(j.error.message || '接口报错');
    } catch (e) {
      if (r.text && r.text.trim().startsWith('{')) throw new Error('响应解析失败');
      content = r.text || '';
    }
    // GLM 等推理模型把正文放 reasoning_content、content 为 null 的兜底已含在上面
    if (!content) throw new Error('模型返回为空');
    const recs = [];
    const re = /<<REC>>([\s\S]*?)<<END>>/g;
    let m;
    while ((m = re.exec(content))) {
      try {
        const rec = JSON.parse(m[1].trim());
        if (rec && rec.url) recs.push(rec);
      } catch (e) { /* 单块坏了不拖垮整体 */ }
    }
    const books = [];
    const reB = /<<BOOK>>([\s\S]*?)<<END>>/g;
    while ((m = reB.exec(content))) {
      try {
        const b = JSON.parse(m[1].trim());
        if (b && b.channel) books.push(b);
      } catch (e) { /* 同上 */ }
    }
    aiMsgs.push({ role: 'assistant', text: content, recs, books });
    saveAiChat();
    aiChatRender(aiMsgs);
  } catch (e) {
    thinking.remove();
    $('aiHint').textContent = '请求失败：' + ((e && e.message) || e);
  } finally {
    aiBusy = false;
    $('aiSend').disabled = false;
  }
}

/* 从接口拉模型列表（GET {base}/models）填进抽屉下拉；失败静默保留手填模型 */
async function loadAiModels(manual) {
  const cfg = loadAiCfg();
  const sel = $('aiModelSel');
  if (!cfg.url) {
    if (manual) toast('先在设置 → AI 管家 填接口地址和 Key');
    sel.innerHTML = '<option value="">模型：未配置</option>';
    return;
  }
  if (manual) toast('正在获取模型列表…');
  const r = await recCall('ai-models', { url: cfg.url, apiKey: cfg.key || '' });
  if (r && !r.__error && Array.isArray(r.models) && r.models.length) {
    const cur = cfg.model || '';
    sel.innerHTML = '<option value="">模型：' + esc(cur || '未选') + '</option>' +
      r.models.map((m) => '<option value="' + esc(m) + '"' + (m === cur ? ' selected' : '') + '>' +
        esc(m) + '</option>').join('');
    if (manual) toast('获取到 ' + r.models.length + ' 个模型');
  } else {
    const detail = r && r.__error ? '：' + r.__error.slice(0, 80) : '';
    sel.innerHTML = '<option value="">模型：' + esc(cfg.model || '未配置') + '</option>';
    if (manual) toast('获取模型列表失败' + detail);
  }
}

function setupAI() {
  if (!AI_SUPPORT) return;
  try {
    $('aiBtn').hidden = false;          // 控制条 AI 管家入口（浏览器/无支持时保持隐藏）
    $('setAiSection').hidden = false;   // 设置面板露出 AI 配置（此前漏了这行，配置区一直藏着）
    const cfg = loadAiCfg();
    const iu = $('aiUrl'), ik = $('aiKey'), im = $('aiModel');
    iu.value = cfg.url || ''; ik.value = cfg.key || ''; im.value = cfg.model || '';
    const persist = () => saveAiCfg({ url: iu.value.trim(), key: ik.value.trim(), model: im.value.trim() });

    $('aiBtn').addEventListener('click', openAiDrawer);
    $('aiClose').addEventListener('click', closeAiDrawer);
    $('aiScrim').addEventListener('click', (e) => { if (e.target === $('aiScrim')) closeAiDrawer(); });

    // ---- 设置面板：服务商预设 ----
    const presetBox = $('aiPresets');
    const syncPresets = () => {
      const cfg = loadAiCfg();
      presetBox.querySelectorAll('button').forEach((b) =>
        b.classList.toggle('on', AI_PRESETS.find((p) => p.id === b.dataset.id).url === cfg.url ||
          (b.dataset.id === 'custom' && !AI_PRESETS.some((p) => p.url && p.url === cfg.url))));
    };
    presetBox.innerHTML = AI_PRESETS.map((p) =>
      '<button data-id="' + p.id + '">' + esc(p.name) + '</button>').join('');
    presetBox.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const p = AI_PRESETS.find((x) => x.id === b.dataset.id);
      iu.value = p.url; im.value = p.model;
      persist();
      syncPresets();
      toast(p.id === 'custom' ? '已切换为自定义，填入接口地址' : '已填入 ' + p.name + ' 预设，输入 API Key 后点「测试连接」');
    });
    [iu, ik, im].forEach((el) => el.addEventListener('change', () => { persist(); syncPresets(); }));

    // ---- 设置面板：测试连接 / 保存 ----
    $('aiSaveBtn').addEventListener('click', () => { persist(); toast('AI 管家配置已保存'); });
    $('aiTestBtn').addEventListener('click', async () => {
      const st = $('aiTestStatus');
      const url = iu.value.trim(), key = ik.value.trim(), model = im.value.trim();
      if (!url || !model) { st.textContent = '✗ 请先填接口地址和模型名'; st.className = 'ai-test-status bad'; return; }
      persist();
      st.textContent = '测试中…'; st.className = 'ai-test-status';
      const t0 = Date.now();
      const r = await recCall('ai', {
        url, apiKey: key,
        payload: { model, messages: [{ role: 'user', content: '回复OK' }], max_tokens: 8 },
      });
      const ms = Date.now() - t0;
      if (!r) { st.textContent = '✗ 原生桥无响应'; st.className = 'ai-test-status bad'; return; }
      if (r.__error) { st.textContent = '✗ 失败：' + r.__error.slice(0, 160); st.className = 'ai-test-status bad'; return; }
      let ok = false;
      try {
        const j = JSON.parse(r.text);
        ok = !!(j.choices && j.choices[0] && j.choices[0].message);
        if (!ok && j.error) { st.textContent = '✗ 接口报错：' + (j.error.message || '').slice(0, 140); st.className = 'ai-test-status bad'; return; }
      } catch (e) { ok = false; }
      if (ok) { st.textContent = '✓ 连接成功 · ' + ms + 'ms · ' + model; st.className = 'ai-test-status good'; }
      else { st.textContent = '✗ 响应不是 OpenAI 兼容格式（确认地址是 /v1 而非 /anthropic 等专用端点）'; st.className = 'ai-test-status bad'; }
    });
    syncPresets();

    // ---- 抽屉：模型选择 ----
    $('aiModelRefresh').addEventListener('click', () => loadAiModels(true));
    $('aiClear').addEventListener('click', () => {
      aiMsgs = [];
      try { localStorage.removeItem(AI_CHAT_KEY); } catch (e) {}
      aiMsgs.push({ role: 'assistant', text: '已清空会话。直接问我「今晚有什么好看的」或「帮我录 XX 台的 XX」。' });
      saveAiChat();
      aiChatRender(aiMsgs);
    });
    $('aiModelSel').addEventListener('change', () => {
      const v = $('aiModelSel').value;
      if (!v) return;
      const cfg = loadAiCfg();
      saveAiCfg(Object.assign(cfg, { model: v }));
      im.value = v;
      toast('已切换模型：' + v);
    });

    $('aiQuick').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) aiSendFlow(b.dataset.q);
    });
    const send = () => aiSendFlow($('aiInput').value);
    $('aiSend').addEventListener('click', send);
    // textarea：Enter 发送，Shift+Enter 换行
    $('aiInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    });
    window.__aiBound = true;   // 原生启动自检读这个标记
  } catch (e) {
    toast('AI 管家初始化失败：' + e.message);
    nativeBridge && nativeBridge.postMessage({ action: 'jslog', msg: 'setupAI: ' + e.message });
  }
}

/* ===== 顶栏控件矩形上报（仅 App 内）=====
   原生拖动条钉在顶栏整条（x≥80、高 52px），不知道网页哪里有按钮——
   不上报的话顶栏按钮（预约/录制/设置/一起看等）的点击全被拖动条吃掉。
   这里把 header 内可交互元素的矩形推给原生，DragStripView.hitTest 命中即穿透，
   空白处才拖窗口。坐标系：AppKit 左下原点，y = innerHeight - cssY - cssH */
function sendHeaderControls() {
  if (!nativeBridge || !nativeBridge.postMessage) return;
  const H = window.innerHeight;
  const rects = [];
  document.querySelectorAll('header button, header input, header select, header [role="button"], header .volwrap')
    .forEach((el) => {
      if (el.hidden || el.offsetParent === null) return;   // 隐藏态（如全屏 UI 隐藏）不上报
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      rects.push({ x: r.x, y: H - r.y - r.height, w: r.width, h: r.height });
    });
  nativeBridge.postMessage({ action: 'headerrects', rects }).catch(() => {});
}
let headerSendTimer = null;
const sendHeaderControlsSoon = () => {
  clearTimeout(headerSendTimer);
  headerSendTimer = setTimeout(sendHeaderControls, 120);
};
function setupHeaderHitTest() {
  try {
    if (!nativeBridge) return;
    window.addEventListener('resize', sendHeaderControlsSoon);
    window.addEventListener('load', () => sendHeaderControlsSoon());
    // 全屏模式 body class 切换（fs-mode/fs-idle）会显隐顶栏 UI —— class 一变就重发
    new MutationObserver(sendHeaderControlsSoon).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    setTimeout(sendHeaderControls, 800);    // 首屏布局稳定后
    setTimeout(sendHeaderControls, 2500);   // 字体/晚到元素兜底
  } catch (e) {
    nativeBridge && nativeBridge.postMessage({ action: 'jslog', msg: 'setupHeaderHitTest: ' + e.message });
  }
}
setupHeaderHitTest();

/* ===== 一起看（LiveKit 房间：房主切台全员跟随 + 文字聊天 + 语音连麦） =====
   服务端只签 token（watch-svc @101.132.78.110:7882），聊天/切台同步全走
   LiveKit DataChannel（零自建 WS），语音走 getUserMedia（App 内 127.0.0.1
   是 secure context，直接可用）。SDK 已本地化 web/vendor/livekit-client.umd.js */
const WATCH = {
  api: 'http://101.132.78.110:7882',
  joined: false, isHost: false, room: null,
  code: '', identity: '', micOn: false,
};

async function watchApi(path, body) {
  const r = await fetch(WATCH.api + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}

function watchChatLine(from, text, mine) {
  const box = $('watchChat');
  const d = document.createElement('div');
  d.className = 'watch-chat-line' + (mine ? ' mine' : '');
  d.innerHTML = '<b></b><span></span>';
  d.querySelector('b').textContent = from;
  d.querySelector('span').textContent = text;
  box.appendChild(d);
  box.scrollTop = box.scrollHeight;
}

function watchSendRaw(obj) {
  const room = WATCH.room;
  if (!room) return;
  try {
    room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(obj)), { reliable: true });
  } catch (e) {}
}

/* 房主切台广播：playChannel 挂钩（跟随者收到后按名字找到频道播放） */
function watchBroadcastSwitch(name) {
  if (WATCH.joined && WATCH.isHost) watchSendRaw({ t: 'switch', channel: name });
}
function watchFollowSwitch(name) {
  const a = state.aggregated.find((x) => normName(x.name) === normName(name));
  if (!a || !a.items.length) { toast('没有找到房主在看的频道：' + name); return; }
  playChannel(a.items[0].ch, a.items[0].src, true);
  toast('跟随房主切台：' + name);
}

function watchRenderMembers() {
  const room = WATCH.room;
  if (!room) return;
  const box = $('watchMembers');
  box.innerHTML = '';
  const add = (name, host) => {
    const d = document.createElement('div');
    d.className = 'watch-member' + (host ? ' is-host' : '');
    d.textContent = name + (host ? '（房主）' : '');
    box.appendChild(d);
  };
  add(WATCH.identity, WATCH.isHost);
  for (const p of room.remoteParticipants.values()) add(p.identity, p.identity.endsWith('·房主'));
}

function watchSetRoomUI(on) {
  $('watchLobby').hidden = on;
  $('watchRoom').hidden = !on;
  $('watchMic').textContent = '开麦克风';
  $('watchMic').classList.toggle('on', false);
  WATCH.micOn = false;
}

function watchReset(msg) {
  try { WATCH.room && WATCH.room.disconnect(); } catch (e) {}
  WATCH.joined = false; WATCH.isHost = false; WATCH.room = null;
  WATCH.code = ''; WATCH.identity = ''; WATCH.micOn = false;
  watchSetRoomUI(false);
  if (msg) toast(msg);
}

async function watchConnect(info) {
  const room = new LivekitClient.Room({ adaptiveStream: false, dynacast: false });
  WATCH.room = room;
  room.on('dataReceived', (payload, participant) => {
    let m = null;
    try { m = JSON.parse(new TextDecoder().decode(payload)); } catch (e) { return; }
    const who = participant ? participant.identity : '对方';
    if (m.t === 'chat') watchChatLine(who, m.text, false);
    else if (m.t === 'switch' && !WATCH.isHost) watchFollowSwitch(m.channel);
    else if (m.t === 'now' && !WATCH.isHost) toast('房主正在看：' + m.channel);
    else if (m.t === 'bye' && !WATCH.isHost) {
      // 房主离开=房间失去意义（没人切台同步了），成员自动退出。
      // LiveKit 的 disconnected 只在自己连接断时触发，远端离开不会——必须自己广播
      watchReset('房主已离开，已自动退出房间');
    }
  });
  room.on('participantConnected', () => {
    watchRenderMembers();
    if (WATCH.isHost && state.current) watchSendRaw({ t: 'now', channel: state.current.name });
  });
  room.on('participantDisconnected', () => watchRenderMembers());
  room.on('disconnected', (reason) => {
    if (WATCH.joined) watchReset('已断开连接' + (reason ? '（' + reason + '）' : ''));
  });
  await room.connect(info.wsUrl, info.token);
  WATCH.joined = true;
  WATCH.isHost = !!info.isHost;
  WATCH.code = info.code;
  WATCH.identity = room.localParticipant.identity;
  $('watchCodeBig').textContent = WATCH.code;
  $('watchChat').innerHTML = '';
  watchChatLine('系统', WATCH.isHost
    ? '房间已创建，把房间码发给朋友即可加入'
    : '已加入房间，会跟随房主切台', false);
  watchRenderMembers();
  watchSetRoomUI(true);
  toast(WATCH.isHost ? '房间已创建：' + WATCH.code : '已加入房间：' + WATCH.code);
}

function openWatchDrawer() {
  try {
    $('watchScrim').hidden = false;
    mpvCall('overlay', { hidden: true });   // 收 mpv 画面层，否则盖住抽屉（与其他抽屉同款处理）
    if (!WATCH.joined) watchSetRoomUI(false);
  } catch (e) { toast('一起看面板打开失败：' + e.message); }
}

async function watchCreateOrJoin(path) {
  const nick = ($('watchNick').value || '').trim() || '访客';
  const btn = path === '/create' ? $('watchCreate') : $('watchJoin');
  const hint = $('watchHint');
  btn.disabled = true;
  hint.textContent = '';
  try {
    const body = { name: nick };
    if (path === '/join') {
      const code = ($('watchCode').value || '').trim().toUpperCase();
      if (!code) throw new Error('请输入房间码');
      body.code = code;
    }
    const info = await watchApi('/api' + path, body);
    await watchConnect(info);
    closeDrawer('watchScrim');   // 连上就收抽屉，专心看片
  } catch (e) {
    hint.textContent = '失败：' + e.message;
  } finally {
    btn.disabled = false;
  }
}

async function watchToggleMic() {
  const room = WATCH.room;
  if (!room || !WATCH.joined) return;
  try {
    await room.localParticipant.setMicrophoneEnabled(!WATCH.micOn);
    WATCH.micOn = !WATCH.micOn;
    const b = $('watchMic');
    b.textContent = WATCH.micOn ? '关麦克风' : '开麦克风';
    b.classList.toggle('on', WATCH.micOn);
    toast(WATCH.micOn ? '麦克风已开（建议戴耳机防回声）' : '麦克风已关');
  } catch (e) {
    toast('麦克风开关失败：' + e.message);
  }
}

function setupWatch() {
  try {
    $('watchBtn').addEventListener('click', openWatchDrawer);
    $('watchClose').addEventListener('click', () => closeDrawer('watchScrim'));
    $('watchCreate').addEventListener('click', () => watchCreateOrJoin('/create'));
    $('watchJoin').addEventListener('click', () => watchCreateOrJoin('/join'));
    $('watchCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') watchCreateOrJoin('/join'); });
    $('watchMic').addEventListener('click', watchToggleMic);
    $('watchLeave').addEventListener('click', () => {
      if (WATCH.isHost) watchSendRaw({ t: 'bye' });   // 房主离开 → 通知全员自动退出
      watchReset('已离开房间');
    });
    $('watchCopy').addEventListener('click', () => {
      if (!WATCH.code) return;
      navigator.clipboard.writeText('【开台直播·一起看】房间码：' + WATCH.code
        + '。打开 App → 控制条「一起看」→ 输入房间码加入。');
      toast('邀请已复制');
    });
    const send = () => {
      const inp = $('watchMsg');
      const text = (inp.value || '').trim();
      if (!text || !WATCH.joined) return;
      watchSendRaw({ t: 'chat', text });
      watchChatLine(WATCH.identity, text, true);
      inp.value = '';
    };
    $('watchSend').addEventListener('click', send);
    $('watchMsg').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  } catch (e) {
    nativeBridge && nativeBridge.postMessage({ action: 'jslog', msg: 'setupWatch: ' + e.message });
  }
}
setupWatch();

boot();
