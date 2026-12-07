'use strict';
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
    // 重画是 UI 的职责，这里只广播「清单已变」，由 31-sources-ui.js 订阅后重画
    bus.emit(EV.sourcesReloaded, { reason: 'source-change' });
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
    store.setJson(PLAYLIST_OVERRIDES_KEY, ov);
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
  stateW.sources(state.sources.filter((x) => x.id !== s.id));
  const ov = readPlaylistOverrides();
  if (ov[s.id]) { delete ov[s.id]; store.setJson(PLAYLIST_OVERRIDES_KEY, ov); }
  await saveLocalSources(state.sources.filter((x) => !x.builtin));
  await refreshAfterSourceChange();
  // 清单文件不删：App 侧没有 delete 通道，playlists/custom-*.m3u 留着也占不了多少空间，
  // 而且同名重加还能直接复用
  bus.emit(EV.uiToast, { text: '已删除源「' + s.name + '」' });
}

/* 恢复上次频道：记住 源 + 频道URL，启动后静默重放 */
function rememberChannel() {
  if (!state.current || !state.activeSource) return;
  store.setJson(STORE_KEYS.last, {
    src: state.activeSource.id, url: state.current.url,
  });
}

async function restoreLastChannel() {
  if (!settings.resume) return false;
  let last = null;
  last = store.json(STORE_KEYS.last, null);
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

  bus.emit(EV.uiToast, { text: lastName + '源已同步最新清单：' + lastCount + ' 条' });
  aggLoaded = false;
  await loadAllSources();
  bus.emit(EV.sourcesReloaded, { reason: 'trusted-sync' });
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

/* ---------- 网页/PWA 的更新源：无原生桥，fetch + <video> 实测 + 存 localStorage ---------- */
/* 保存的列表按设备隔离（本机浏览器专用），加载时覆盖服务器上的 playlists 文件 */

/* v2：换源后旧覆盖快照不再复用，强制以部署清单为准（旧 key 数据留作回滚存档） */
const PLAYLIST_OVERRIDES_KEY = STORE_KEYS.playlistOverrides;

function readPlaylistOverrides() {
  return store.json(PLAYLIST_OVERRIDES_KEY, {});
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
      store.setJson(PLAYLIST_OVERRIDES_KEY, overrides);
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

/* ============================================================
   收藏 / 最近观看
   键用「分组+频道名」而不是 tvg-id —— 订阅刷新后 tvg-id 可能变，名称稳定得多
   ============================================================ */
const FAV_KEY = STORE_KEYS.favs;
const HIS_KEY = STORE_KEYS.history;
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
  stateW.favs(store.json(FAV_KEY, []));
  stateW.history(store.json(HIS_KEY, []));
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
    store.setJson(FAV_KEY, state.favs);
    store.setJson(HIS_KEY, state.history);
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
      stateW.favs(diskFavs);
      changed = true;
    }
  } else {
    needWriteBack = true;
  }
  if (diskHist.length || !state.history.length) {
    if (JSON.stringify(diskHist) !== JSON.stringify(state.history)) {
      stateW.history(diskHist);
      changed = true;
    }
  } else {
    needWriteBack = true;
  }

  if (needWriteBack) flushPrefsToDisk();

  if (changed) {
    try {
      store.setJson(FAV_KEY, state.favs);
      store.setJson(HIS_KEY, state.history);
    } catch (e) {}
    bus.emit(EV.prefsChanged, { from: 'disk' });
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
  bus.emit(EV.prefsChanged, { from: 'toggle-fav' });
}

function recordHistory(cat, name, url) {
  stateW.history(state.history.filter((h) => !(h.cat === cat && h.name === name)));
  state.history.unshift({ cat, name, url, ts: Date.now() });
  if (state.history.length > 30) state.history.length = 30;
  savePrefs();
}

/* ============================================================
   节目单（EPG）：合并所有启用源清单头 x-tvg-url 指向的 XMLTV，30 分钟内存缓存
   ============================================================ */
const EPG_TTL = 30 * 60 * 1000;
const EPG_FALLBACK_URL = 'https://fastly.jsdelivr.net/gh/fanmingming/live@master/e.xml';

/* http:// EPG 源（老张 epg.51zmt.top，无 CORS 头）在 WebView 里 fetch 会被拦：
   App 内置中继（window.__yspRelay）时代走 /epgrelay?u=；纯网页版直接丢弃该源 */
function epgFetchUrl(u) {
  if (u.startsWith('http://')) {
    return (typeof window.__yspRelay !== 'undefined' && window.__yspRelay)
      ? '/epgrelay?u=' + encodeURIComponent(u) : null;
  }
  return u;
}

/* EPG 地址集合：聚合时收集的所有启用源清单头 x-tvg-url（去重，最多 4 个防拉爆）。
   fanmingming 永远兜底在内——用户源清单头的 EPG 可能失效（http 中继拒绝/域名挂），
   唯一源失败时若不兜底会整份节目单全灭（2026-12-02 用户实测：禁用内置源只留
   WUSI321 后全没节目单——其 EPG 是 http 裸 IP，中继白名单没放行） */
function epgAddresses() {
  const raw = (state.epgUrls && state.epgUrls.length)
    ? state.epgUrls.slice(0, 4)
    : (state.playlistMeta && state.playlistMeta.tvgUrl ? [state.playlistMeta.tvgUrl] : []);
  const urls = [...new Set([EPG_FALLBACK_URL, ...raw.map(epgFetchUrl).filter(Boolean)])];
  return urls.slice(0, 4);
}

/* XMLTV 时间：20261124001500 +0800 → 本地时间戳 */
function epgTime(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(String(s || ''));
  if (!m) return 0;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

/* 拉取并解析单个 EPG 源 → Map<normName(channel), [{start,stop,title,desc}]>
   注意键取 channel 的 display-name 而非 id：老张 EPG 的 id 是纯数字（"1"），
   display-name 才是 "CCTV1"；fanmingming/112114 两者一致，不受影响 */
async function fetchEpgOne(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('EPG HTTP ' + res.status);
  const doc = new DOMParser().parseFromString(await res.text(), 'text/xml');
  const nameOf = new Map();
  doc.querySelectorAll('channel').forEach((c) => {
    const id = c.getAttribute('id');
    const dn = c.querySelector('display-name');
    if (id && dn && dn.textContent.trim()) nameOf.set(id, dn.textContent.trim());
  });
  const map = new Map();
  doc.querySelectorAll('programme').forEach((node) => {
    const ch = nameOf.get(node.getAttribute('channel')) || node.getAttribute('channel');
    const start = epgTime(node.getAttribute('start'));
    const stop = epgTime(node.getAttribute('stop'));
    if (!ch || !start || !stop) return;
    const tn = node.querySelector('title');
    const dn = node.querySelector('desc');
    const k = normName(ch);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push({ start, stop, title: tn ? tn.textContent.trim() : '',
      desc: dn ? dn.textContent.trim() : '' });
  });
  return map;
}

async function loadEpg(force) {
  // 多源合并：单源 EPG 只覆盖自家频道池（fanmingming 112 频道，26 个今天 0 条），
  // 只拉第一个源的 EPG 会让其他分类大面积"没节目单"。合并所有启用源的 XMLTV，
  // 同频道空档还能被其他源的数据互补（2026-12-02 用户实测 CCTV1 下午 4 小时空档）。
  // from 校验：任一源地址变了（清单跟源走）整体重拉
  const urls = epgAddresses();
  const from = urls.join('|');
  if (!force && state.epg && state.epg.from === from &&
      Date.now() - state.epg.fetchedAt < EPG_TTL) return state.epg;
  const stale = state.epg && state.epg.from !== from ? state.epg : null;
  const results = await Promise.allSettled(urls.map(fetchEpgOne));
  const okMaps = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (!okMaps.length) {
    if (stale) stateW.epg(null);   // 地址已换但全部拉不到：宁可空也不展示别的源的数据
    throw new Error('EPG 全部源加载失败（' + urls.length + ' 个源）');
  }
  // 合并：同键 concat → 排序 → 窗口裁剪 + 相邻去重（多源对同一频道数据常重叠）
  const map = okMaps[0];
  for (let i = 1; i < okMaps.length; i++) {
    okMaps[i].forEach((list, k) => {
      map.set(k, map.has(k) ? map.get(k).concat(list) : list);
    });
  }
  // 内存裁剪：XMLTV 全量约 7 天 × 116 频道，数万条节目对象常驻 JS 堆。
  // 节目单面板（整档渲染 + 已播回看）最多用到现在往前 12 小时，
  // 预约/录制对齐用的也是近几天 → 过滤到 [now-12h, now+6d]，堆减一半以上。
  const keepFrom = Date.now() - 12 * 3600 * 1000;
  const keepTo = Date.now() + 6 * 24 * 3600 * 1000;
  map.forEach((list, key) => {
    list.sort((a, b) => a.start - b.start);
    const seen = new Set();
    const out = [];
    let last = null;
    for (const p of list) {
      if (p.stop <= keepFrom || p.start >= keepTo) continue;
      const sig = p.start + '_' + p.stop + '_' + p.title;
      if (seen.has(sig)) continue;
      seen.add(sig);
      // 多源节目切分边界不一致（主源一条 18:00-19:30，副源切成两条）会产生
      // 部分重叠块，时间轴上块叠块文字叠印（2026-12-02 用户截图实测）——
      // 主源优先：与已保留块重叠的后来块直接剔除，副源只补空档
      if (last && p.start < last.stop - 1000) continue;
      out.push(p);
      last = p;
    }
    map.set(key, out);
  });
  // CCTV 系列别名键：EPG 侧若用长名（CCTV1综合），短 id 频道（CCTV1）也能查到
  const aliasAdd = [];
  map.forEach((list, k) => {
    const a = epgAlias(k);
    if (a && a !== k && !map.has(a)) aliasAdd.push([a, list]);
  });
  aliasAdd.forEach(([a, list]) => map.set(a, list));
  stateW.epg({ map, fetchedAt: Date.now(), from });
  return state.epg;
}

const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
const hm = (ts) => { const d = new Date(ts); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };

/* EPG 匹配键（全站统一，之前 8 处各写一遍）：先 tvg-id（清单已对齐 fanmingming
   e.xml 的 id，如 CCTV1综合→CCTV1），再退频道显示名（卫视类两者本就一致；
   4K 后缀会被 normName 归一化掉） */
const epgKey = (tvgId, name) => normName(tvgId) || normName(name);

/* CCTV 系列归一化键：央视频等源频道叫 "CCTV1综合 / CCTV5+体育赛事"，
   而 EPG（fanmingming e.xml）channel 是 "CCTV1 / CCTV5+"——normName 只剥
   4K/高清这类清晰度后缀，剥不掉中文频道后缀，导致央视频分类整类"暂无数据"。
   提取编号归一：cctv1综合→cctv1，cctv5+/cctv5plus→cctv5+（5+ 是独立频道不能并进 5） */
function epgAlias(name) {
  // 字符类里的 `-` 必须放末尾（或转义）：写成 [\s_-·] 会被解析成「_ 到 ·」的范围，
  // 覆盖 a–z 全部小写字母，raw 会被删成只剩数字，下面的 4K/8K 特例从未命中过。
  // 2026-12-07 由单测发现并修正。
  const raw = String(name || '').toLowerCase().replace(/[\s_·-]/g, '');
  let m = /^cctv(\d+)k$/.exec(raw);   // CCTV4K / CCTV8K：独立频道，"4k"不是清晰度后缀
  if (m) return 'cctv' + m[1] + 'k';
  const n = normName(name);
  m = /^cctv(\d+)(\+|plus|p)?/.exec(n);
  if (m) return 'cctv' + m[1] + (m[2] ? '+' : '');
  return n;
}

/* 频道的节目列表（全站统一入口）：tvg-id 键 → 频道名键 → 两者 CCTV 归一化键。
   不同源对同一频道的 tvg-id/名称写法可能不同，多级匹配兜住跨源切换 */
function epgListFor(ch) {
  if (!state.epg) return [];
  return state.epg.map.get(epgKey(ch.tvgId, ch.name)) ||
    state.epg.map.get(normName(ch.name)) ||
    state.epg.map.get(epgAlias(ch.tvgId)) ||
    state.epg.map.get(epgAlias(ch.name)) || [];
}

/* ---------- 频道行「正在播」：当前节目 + 进度条（三件套1，规范学 IPTVnator） ---------- */

/* 频道当前正在播的节目；无 EPG 或无命中返回 null */
function nowProgram(ch) {
  const now = Date.now();
  return epgListFor(ch).find((p) => p.start <= now && p.stop > now) || null;
}

/* 把"当前节目 + 进度条"填进一个频道行（btn._row 由 buildRow 挂上）。
   无命中回退显示分类；节目搜索命中行（override）不被覆盖 */
/* 分钟级刷新：30s 一轮（够准、够省）。只更新已有 DOM 的行，不重建列表；
   EPG 晚到（boot 异步预载）后下一轮自动补上；跨节目边界自动换节目名与进度 */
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
const CATCHUP_PROBE_KEY = STORE_KEYS.catchupProbe;
let catchupProbe = null;

async function probeCatchup(ch) {
  try {
    const c = store.json(CATCHUP_PROBE_KEY, null);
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
  store.setJson(CATCHUP_PROBE_KEY, { ok, at: Date.now() });
  return ok;
}

async function catchupSupported(ch) {
  if (!channelSupportsCatchup(ch)) return false;
  if (catchupProbe !== null) return catchupProbe;
  catchupProbe = await probeCatchup(ch);
  return catchupProbe;
}

/* 快捷操作小图标（内联 SVG，currentColor 随块配色） */
/* 全天横向时间轴（节目单主视图，纯横轴）：当天 0–24h 一条轴，8px/分钟，
   块内两行（时段 + 标题），正在播带红徽标与进度条；
   now/next 块右上角预约/录制快捷图标（hover 显现，点击直接执行）；
   块主体点击：past=回看、now=切台看这个台、next=预约 */
/* 节目单面板开关：默认收合，展开状态记在本机 */