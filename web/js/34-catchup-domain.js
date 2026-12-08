'use strict';
/* ---------- 回看：模板推导与可用性探测（2026-12-08 从 30-sources-domain.js 拆出） ----------
 * 回看地址不是标准，各源用 {start}/{end} 之类的占位符拼。这里只做推导与探测，
 * 真正播放仍走 40-playback。探测结果缓存 7 天（存储键 catchupProbe）。
 * domain 层约定不变：不取 DOM、不弹提示、不调 render*。 */
/* 把"当前节目 + 进度条"填进一个频道行（btn._row 由 buildRow 挂上）。
   无命中回退显示分类；节目搜索命中行（override）不被覆盖 */
/* 分钟级刷新：30s 一轮（够准、够省）。只更新已有 DOM 的行，不重建列表；
   EPG 晚到（boot 异步预载）后下一轮自动补上；跨节目边界自动换节目名与进度 */
function catchupTemplate() {
  const t = state.playlistMeta && state.playlistMeta.catchupSource;
  return t || '?playbackbegin=${(b)yyyyMMddHHmmss}&playbackend=${(e)yyyyMMddHHmmss}';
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
