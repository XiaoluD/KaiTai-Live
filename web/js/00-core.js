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
  const chip = $('screenChip');
  if (chip) chip.hidden = !!title;   // 有浮层（空状态/连接中/失败）时画面角标让位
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

/* 抽屉通用关闭（录制/预约/AI/一起看/节目单六个抽屉同构）
 * 这里只做「收抽屉 + emit ui:drawerClosed」这一件纯 DOM 事，
 * 不碰播放器——否则 core 就得反过来借上层的 mpvCall。
 * （原「恢复画面覆盖层」的 10-mpv-pip 订阅已随层级翻转退役。） */
function closeDrawer(id) {
  const el = $(id);
  if (el) el.hidden = true;
  bus.emit(EV.drawerClosed, id);
}

/* 六个抽屉的唯一清单：全关、Escape 关最上层、控制条常驻判断都从这里取，
 * 新增抽屉只改这一处（契约 docs/ui-contract.md §1）。 */
const DRAWER_IDS = ['recScrim', 'bookScrim', 'aiScrim', 'watchScrim', 'epgGridScrim', 'settingsScrim'];

function anyDrawerOpen() {
  return DRAWER_IDS.some((id) => { const el = $(id); return el && !el.hidden; });
}

/* Escape 关最上层抽屉（通用播放器/设置面板惯例）：抽屉开着时先关抽屉，
 * 再轮到退全屏。原先 Escape 只会退全屏、一起看抽屉只能点 X 关——灰屏事故诱因之一。 */
function closeTopDrawer() {
  for (const id of DRAWER_IDS) {
    const el = $(id);
    if (el && !el.hidden) { closeDrawer(id); return true; }
  }
  return false;
}

/* 关掉全部抽屉：订阅/预约/录制/AI/节目单五个抽屉同构，原先散在 60-rec-book.js，
 * 而 80-watch、85-epggrid 只想关自己的那一个，用不到这个批处理；
 * 真正需要「全关」的是预约到点切台（62-book），放底层谁都能用。 */
function hideAllDrawers() {
  // 契约 docs/ui-contract.md §1：**每个** settings-scrim 抽屉都必须在 DRAWER_IDS 里，
  // 漏加的症状是「预约到点自动切台后，那个抽屉还挂在画面上」。
  DRAWER_IDS.forEach(closeDrawer);
}

const state = {
  sources: [],               // 写归属：源域（20-pwa-boot 初始化、30-sources-domain 增删）
  activeSource: null,        // 写归属：播放域（playChannel）；源域只读
  // 频道视图：跨源聚合 + 分类
  aggregated: [],            // 写归属：源域（loadAllSources）
  customCats: new Set(),     // 写归属：源域；renderGroups 排序时优先
  activeCat: '央视频',        // 写归属：源域（分类切换）；进入程序默认央视频组
  current: null,             // 写归属：播放域（playChannel）；其余模块只读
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

