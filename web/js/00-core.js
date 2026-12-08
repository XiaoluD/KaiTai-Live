'use strict';

/* ---------- UI 原语（最底层，任何层都能用；不含业务语义） ----------
 *
 * 原先这几样分散在三处，制造了典型的反向依赖：
 *   escapeHtml  挂在 40-playback.js（播放器文件里躺着字符串转义）
 *   toast       挂在 31-sources-ui.js（源界面里躺着全局提示，录制/AI 都得来借）
 *   setOverlay  挂在 40-playback.js（连接中/失败/结束三种状态浮层）
 * 谁用谁就得引用那个"主人"文件，一句话的功能牵出一整条文件依赖。
 * 2026-12-07 统一收到底层：这里只依赖 document，不认识任何业务模块。
 */

const $ = (id) => document.getElementById(id);

/* HTML 转义：清单里的频道名可能带 & < > " '，直接拼 innerHTML 会破坏结构 */
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

/* esc 是 escapeHtml 的「空值安全」快捷版：录制/预约两张列表里有大量可能为 null 的字段，
 * 两边都在用，所以放底层（原先定义在 60-rec-book.js，谁用谁就得引用录制模块） */
function esc(s) { return escapeHtml(String(s == null ? '' : s)); }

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

/* 播放区状态浮层：title 为空即隐藏。bad=true 用红色失败样式 */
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

/* 抽屉通用关闭（录制/预约/AI/一起看/节目单五个抽屉同构）
 * 这里只做「收抽屉」这一件纯 DOM 事；「恢复播放画面覆盖层」是播放器的事，
 * 通过事件交给 10-mpv-pip 订阅——否则 core 就得反过来借上层的 mpvCall。 */
function closeDrawer(id) {
  const el = $(id);
  if (el) el.hidden = true;
  bus.emit(EV.drawerClosed, id);
}

/* 关掉全部抽屉：订阅/预约/录制/AI/节目单五个抽屉同构，原先散在 60-rec-book.js，
 * 而 80-watch、85-epggrid 只想关自己的那一个，用不到这个批处理；
 * 真正需要「全关」的是预约到点切台（62-book），放底层谁都能用。 */
function hideAllDrawers() {
  ['recScrim', 'bookScrim', 'aiScrim', 'watchScrim', 'epgGridScrim'].forEach(closeDrawer);
}

const state = {
  sources: [],               // 写归属：源域（20-pwa-boot 初始化、30-sources-domain 增删）
  activeSource: null,        // 写归属：播放域（playChannel）；源域只读
  // 频道视图：跨源聚合 + 分类
  aggregated: [],            // 写归属：源域（loadAllSources）
  customCats: new Set(),     // 写归属：源域；renderGroups 排序时优先
  activeCat: '央视频',        // 写归属：源域（分类切换）；进入程序默认央视频组
  current: null,             // 写归属：播放域（playChannel）；其余模块只读
  hls: null,                 // 播放器内部句柄，无需写入口
  timer: null,               // 播放器内部句柄，无需写入口
  prevVol: 100,              // 写归属：音量域（静音前音量）
  // 清单头元数据（EPG 地址、回看模板）
  playlistMeta: { tvgUrl: '', catchup: '', catchupSource: '' },   // 写归属：源域
  epgUrls: [],      // 所有启用源清单头的 x-tvg-url 去重集合（loadEpg 合并全部）
  epg: null,        // 写归属：源域（loadEpg）；{ map, fetchedAt, from }
  favs: [],         // 写归属：源域；['分组::频道名']
  history: [],       // 写归属：源域；[{cat,name,url,ts}] 最近观看，最新在前
  visibleRows: []    // 写归属：源域；频道列表当前渲染出的行（供键盘导航定位）
};

/* 状态写入口（P1 解耦，2026-12-07）
   此前任何文件都能直接 `state.xxx = ...`：`aggregated` 被 9 个文件读写、
   `current` 被 8 个文件读写，改一次结构没人能判断影响面。
   现在业务字段的写入统一走 stateW.<字段>(v)，字段归属写在上面的注释里；
   读取仍可直接用 state.xxx——读点太多且无收益，不强制。
   句柄类字段（hls/timer）是播放器私有的，不走写入口。 */
const stateW = Object.fromEntries(
  Object.keys(state).map((k) => [k, (v) => { state[k] = v; }])
);

let aggLoaded = false;

/* ---------- 全局设置（localStorage 持久化，最底层） ----------
 *
 * 设置项被所有层读：播放器读 hwdec / hq，源域读 resume / favOnly，
 * 界面读 theme / density。原先是定义在 20-pwa-boot.js 里的，于是
 * 源域、源界面、播放器全都要反过来引用启动文件 —— 4 对双向依赖的源头。
 *
 * 分工：这里只「存下来 + 广播 settingsChanged」，不认识界面。
 * 真正应用（改主题、重设画质、回推原生菜单勾选）由 20-pwa-boot.js 订阅后做。
 * 总线是同步派发，所以调用方拿到的时序与原先「存完立即 applySettings」完全一致。 */
const SET_KEY = STORE_KEYS.settings;
const settings = Object.assign(
  { theme: 'light', density: 'normal', resume: true, hwdec: true, hq: 'off',
    hotkeys: true, autoCheck: true, autoInstall: true, favOnly: false },
  store.json(SET_KEY, {})
);
// hq 早期是布尔开关（true=标准、false=关），归一成三档的字符串，兼容已存的旧值
if (settings.hq === true) settings.hq = 'std';
if (settings.hq === false || settings.hq == null) settings.hq = 'off';
if (['off', 'std', 'sharp'].indexOf(settings.hq) < 0) settings.hq = 'off';

const HQ_LEVELS = ['off', 'std', 'sharp'];

/** 画质档位归一：历史值（true/false）与非法值都收敛到三档之一 */
function hqLevel() {
  const v = settings.hq;
  if (v === true) return 'std';
  if (!v || v === false) return 'off';
  return HQ_LEVELS.indexOf(v) >= 0 ? v : 'off';
}

/** 设置写入口：存 localStorage + 广播。应用界面的活儿交给订阅方 */
function saveSettings(patch) {
  Object.assign(settings, patch);
  store.setJson(SET_KEY, settings);
  bus.emit(EV.settingsChanged, patch || {});
}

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
/* 内置源的启用开关覆盖值。sources.json 随包发布只读，用户的改动只能存本地。
   放在核心层是因为内置源的加载（本文件 loadAllSources）也要读它——
   原先定义在 30-sources-domain.js，导致核心层反过来引用源业务层。 */
let builtinEnabled = {};

/* 网页版「更新源」把下载到的清单快照按源 id 存在本地（App 版直接写文件）。
   v2：换源后旧覆盖快照不再复用，强制以部署清单为准（旧 key 数据留作回滚存档）。
   读它的是 loadAllSources（本文件）与源更新流程，同样属于存储读，下沉到核心层。 */
const PLAYLIST_OVERRIDES_KEY = STORE_KEYS.playlistOverrides;

function readPlaylistOverrides() {
  return store.json(PLAYLIST_OVERRIDES_KEY, {});
}

const LOCAL_SRC_KEY = STORE_KEYS.sourcesLocal;   // 键值唯一来源：00-store.js
const LOCAL_SRC_FILE = 'playlists/sources-local.json';

/* 清单解析放在核心层而不是播放器层：内置源加载（本文件）、源的增删改（30-sources-domain）、
   网页版更新源都要用它，挂在播放器下面会让「谁能用 m3u 解析」取决于播放器的依赖图。
   纯函数，只依赖 normName。 */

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
/* ---------- 时间格式化（四个领域共用） ----------
   * 这三个纯函数原先散在 30-sources-domain.js 的 EPG 与回看两处，
   * M3U 生成（源域）、节目表展示（EPG）、回看地址（回看域）都要用，放谁那儿都会让另一个反向借。 */
const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
const hm = (ts) => { const d = new Date(ts); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };

function stamp(ts) {
  const d = new Date(ts);
  return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
    pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}

/* 重复周期的三档标签 + 「今天该不该跑」。录制定时规则和预约都按同一套
 * once/all/weekday/weekend 判断，所以放底层（原名 REC_DAYS_LABEL 是历史遗留，
 * 它其实是通用字典，不专属录制；改名会牵动 70-epg-ai，暂不动）。 */
const REC_DAYS_LABEL = { once: '仅一次', all: '每天', weekday: '仅工作日', weekend: '仅周末' };
function ruleDayMatch(days, date) {
  const dow = date.getDay();
  if (days === 'weekday') return dow >= 1 && dow <= 5;
  if (days === 'weekend') return dow === 0 || dow === 6;
  return true;   // once / all：不限星期（once 的一次性由 done 标记保证）
}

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
    raw = store.str(LOCAL_SRC_KEY);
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
  store.set(LOCAL_SRC_KEY, json);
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
  stateW.playlistMeta({ tvgUrl: '', catchup: '', catchupSource: '' });
  for (const r of results) {
    if (r.meta && (r.meta.tvgUrl || r.meta.catchupSource)) { stateW.playlistMeta(r.meta); break; }
  }
  // EPG 地址收集：所有启用源清单头的 x-tvg-url 去重。清单头惯例允许一个
  // x-tvg-url 里空格分隔多个地址（XMLTV 多源），这里统一拆开。
  // 单源 EPG 只覆盖自家频道池，只拉第一个源的 EPG 会导致其他分类大面积"没节目单"
  // ——loadEpg 会合并全部源（2026-12-02 实测：fanmingming 26 频道今天 0 条 + CCTV1
  // 4h 空档；老张 EPG 全覆盖且 CCTV1 连续；112114 527 频道，三源互补）
  stateW.epgUrls([...new Set(results
    .flatMap((r) => (r.meta && r.meta.tvgUrl ? r.meta.tvgUrl.split(/\s+/) : []))
    .map((u) => u.trim())
    .filter(Boolean))]);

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
  stateW.aggregated([...byName.values()]);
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
  stateW.customCats(new Set());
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

/* 把「内部异常写原生日志」这个能力推给事件总线（2026-12-07）
 * 总线自己不该认识 nativeBridge——那是本文件的东西，它一引用就变成 core ↔ bus 的环。
 * 现在是反向注入：底层总线零依赖，能力由上层递下来。 */
bus.setLogger((msg) => {
  try { if (nativeBridge && nativeBridge.postMessage) nativeBridge.postMessage({ action: 'jslog', msg }); } catch (e) {}
});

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
