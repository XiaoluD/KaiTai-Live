'use strict';
/* ===== 存储层（唯一入口）=====
   此前 18 个 localStorage 键散落在 6 个文件、21 处 try/catch 各写一遍：
   改一个键名要全仓搜，隐私模式下写失败还得每处单独兜。
   这里收敛成「键常量表 + 安全读写封装」，上层只认 STORE_KEYS.xxx 与 store.xxx()。
   全部静默失败，与原先每处 try/catch 的行为一致——Safari 无痕模式拒写时
   功能降级而不是抛错。 */
const STORE_KEYS = {
  endpointStore: 'kaitai-endpoints',
  cinemaHelpSeen: 'kt.cinema.helpSeen',
  meetingCurrent: '__kaitai_current',
  watchDuckPct: 'watch_duck_pct',
  sourcesLocal: 'kaitai-sources-local-v1',
  playlistOverrides: 'kaitai-playlist-overrides-v2',
  settings: 'kaitai-settings',
  authOk: 'kaitai-auth-ok',
  vol: 'kaitai-vol',
  favs: 'kaitai-favs-v1',
  history: 'kaitai-history-v1',
  last: 'kaitai-last',
  lastdayMig: 'kaitai-lastday-mig',
  epgOpen: 'kaitai-epg-open',
  catchupProbe: 'kaitai-catchup-probe-v1',
  recFormat: 'kaitai-rec-format',
  recRules: 'kaitai-rec-rules',
  recCompress: 'kaitai-rec-compress',
  recErr: 'kaitai-rec-err',
  bookList: 'kaitai-book-list',
  aiCfg: 'kaitai-ai-cfg',
  aiChat: 'kaitai-ai-chat',
  guideShare: 'kaitai-guide-share',
};

const store = {
  /** 原始字符串；不存在或读取被拒都返回 null */
  raw(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  },
  str(key, dflt) {
    const v = store.raw(key);
    return v === null ? (dflt === undefined ? '' : dflt) : v;
  },
  num(key, dflt) {
    const v = parseInt(store.raw(key) ?? '', 10);
    return Number.isFinite(v) ? v : dflt;
  },
  bool(key, dflt) {
    const v = store.raw(key);
    if (v === null) return !!dflt;
    return v === '1' || v === 'true';
  },
  /** JSON 解析失败一律回落默认值（旧版本残留/手改脏数据不能让页面起不来） */
  json(key, dflt) {
    const v = store.raw(key);
    if (v === null || v === '') return dflt;
    try {
      const parsed = JSON.parse(v);
      return parsed === null || parsed === undefined ? dflt : parsed;
    } catch (e) {
      return dflt;
    }
  },
  set(key, value) {
    try { localStorage.setItem(key, String(value)); return true; } catch (e) { return false; }
  },
  setJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  },
  setBool(key, on) {
    return store.set(key, on ? '1' : '0');
  },
  del(key) {
    try { localStorage.removeItem(key); return true; } catch (e) { return false; }
  },
};
