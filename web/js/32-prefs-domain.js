'use strict';
/* ---------- 收藏 / 历史 / 偏好（2026-12-08 从 30-sources-domain.js 拆出） ----------
 * 三样都是「用户自己的数据」：localStorage 里的收藏与历史、user-prefs.json 的偏好。
 * categoryOrder / historyRows 是这两样数据的纯推导（给分类栏排序、给「最近观看」造行），
 * 录制与预约的下拉都要用，所以跟着数据走。
 * domain 层约定不变：不取 DOM、不弹提示、不调 render*。 */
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
