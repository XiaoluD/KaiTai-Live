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

/* ---------- 线性图标表（2026-12-11 图标选型） ----------
 *
 * 原先界面上的"图标"有 21 处是字符：符号字形（★ ✕ ✓ ● ↺ ▶ ⏸ ■ ⇤ ⇥ ✦ ☰ ↻ ✗）与
 * emoji（🎙 📷 🖥 🔗 ⛶ 📺 👥 🔒 ⚠️ ℹ️）。问题不在"好不好看"，而在**不可控**：
 *   - 字形随字体走。同一个 `font-size: 13px`，Mac 上是 SF 般纤细的线条，Windows 上是
 *     彩色 emoji（还不吃 color）或 → 这种全角箭头，字重/基线/宽度三者都不同。
 *   - 字号不能当尺寸用。13px 字里的 ✕ 实际笔画只有 1px 出头，和旁边 1px 的按钮边框
 *     一样粗，看着像随手打的字而不是控件。
 *   - 有 5 处 emoji 带 U+FE0F（变体选择符），少一个字符就退化成黑白字形，另一端不显。
 * SVG 的三个属性（24 网格 / 1.8 描边 / currentColor）让尺寸与颜色重新回到 CSS 手里。
 *
 * 为什么 1.8 而不是 2：2px 描边在 16px 图标上占 12.5% 边长，圆角处容易糊成实心；
 * 1.8 在 2x 屏上取整到 2 个物理像素，浅色底上更接近 macOS 原生控件的观感。
 * 为什么全部 round：1.8px 下的 90° 尖角会比旁边 1px 的边框显得更"硬"。
 * 为什么 fill 一律 none：线性图标混入实心块，两套视觉重量会互相拉扯；只有
 * starFill（已收藏）与 stop（停止共享，需要"按下去了"的实心感）例外。
 *
 * 用 `icon('close')` 生成字符串，`el.innerHTML = icon('close')` 落进 DOM。
 * 文字与图标并排时不要把图标塞进 textContent 里——那正是要清掉的做法。
 */
const ICON_PATHS = {
  menu: '<path d="M3.5 7h17M3.5 12h17M3.5 17h17"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  check: '<path d="m5 12.5 4.4 4.4L19 6.6"/>',
  play: '<path d="M8.5 5.8v12.4L19 12z"/>',
  pause: '<path d="M9.5 5.5v13M14.5 5.5v13"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none"/>',
  mic: '<rect x="9.25" y="2.75" width="5.5" height="10.5" rx="2.75"/><path d="M5.5 11.25a6.5 6.5 0 0 0 13 0M12 17.75V21M9 21h6"/>',
  cam: '<rect x="2.75" y="6.75" width="12.5" height="10.5" rx="2.25"/><path d="m15.25 11.25 5.5-3.25v8l-5.5-3.25z"/>',
  screen: '<rect x="2.75" y="4.25" width="18.5" height="12.5" rx="2"/><path d="M9 20.5h6M12 16.75V20.5"/>',
  monitor: '<rect x="2.75" y="4.25" width="18.5" height="12.5" rx="2"/><path d="M9 20.5h6M12 16.75V20.5"/>',
  link: '<path d="M10.2 13.8a4.2 4.2 0 0 0 6 0l2.6-2.6a4.25 4.25 0 0 0-6-6L11.4 6.6"/><path d="M13.8 10.2a4.2 4.2 0 0 0-6 0l-2.6 2.6a4.25 4.25 0 0 0 6 6l1.4-1.4"/>',
  fullscreen: '<path d="M4.25 9V5.5A1.25 1.25 0 0 1 5.5 4.25H9M15 4.25h3.5A1.25 1.25 0 0 1 19.75 5.5V9M19.75 15v3.5a1.25 1.25 0 0 1-1.25 1.25H15M9 19.75H5.5A1.25 1.25 0 0 1 4.25 18.5V15"/>',
  collapse: '<path d="M13.5 6 8 12l5.5 6"/><path d="M6.25 6v12"/>',
  expand: '<path d="M10.5 6 16 12l-5.5 6"/><path d="M17.75 6v12"/>',
  cast: '<path d="M6 18.75H4.75A1.25 1.25 0 0 1 3.5 17.5v-10A1.25 1.25 0 0 1 4.75 6.25h14.5a1.25 1.25 0 0 1 1.25 1.25v10a1.25 1.25 0 0 1-1.25 1.25H18"/><path d="m12 13.5 4.25 5.25h-8.5z"/>',
  retry: '<path d="M19.75 12a7.75 7.75 0 1 1-2.55-5.75"/><path d="M19.75 4.5v5.25H14.5"/>',
  sparkle: '<path d="M12 3.5c.7 3.9 2.6 5.8 6.5 6.5-3.9.7-5.8 2.6-6.5 6.5-.7-3.9-2.6-5.8-6.5-6.5 3.9-.7 5.8-2.6 6.5-6.5z"/><path d="M17.5 16.5c.3 1.7 1.1 2.5 2.75 2.75-1.65.35-2.45 1.15-2.75 2.75-.3-1.6-1.1-2.4-2.75-2.75 1.65-.25 2.45-1.05 2.75-2.75z"/>',
  star: '<path d="M12 3.9l2.55 5.3 5.7.8-4.15 4.05 1 5.65L12 16.9l-5.1 2.8 1-5.65L3.75 10l5.7-.8z"/>',
  clock: '<circle cx="12" cy="12" r="8.25"/><path d="M12 7.4V12l3.2 1.95"/>',
  list: '<path d="M9 6.5h11M9 12h11M9 17.5h11"/><path d="M4.6 6.5h.01M4.6 12h.01M4.6 17.5h.01"/>',
  grid: '<rect x="3.75" y="3.75" width="7" height="7" rx="1.6"/><rect x="13.25" y="3.75" width="7" height="7" rx="1.6"/><rect x="3.75" y="13.25" width="7" height="7" rx="1.6"/><rect x="13.25" y="13.25" width="7" height="7" rx="1.6"/>',
  chevD: '<path d="M6.75 9.75 12 15l5.25-5.25"/>',
  starFill: '<path d="M12 3.9l2.55 5.3 5.7.8-4.15 4.05 1 5.65L12 16.9l-5.1 2.8 1-5.65L3.75 10l5.7-.8z" fill="currentColor"/>',
  users: '<circle cx="9.25" cy="8.25" r="3.4"/><path d="M3.5 19a5.75 5.75 0 0 1 11.5 0"/><path d="M16.25 5.4a3.1 3.1 0 0 1 0 5.7M17.75 14.6a5.4 5.4 0 0 1 3 4.4"/>',
  lock: '<rect x="4.75" y="10.25" width="14.5" height="9.5" rx="2.25"/><path d="M8.5 10.25V7.75a3.5 3.5 0 0 1 7 0v2.5"/>',
  warn: '<path d="M12 4.25 20.75 19.5H3.25z"/><path d="M12 9.75v4.5"/><circle cx="12" cy="16.9" r=".9" fill="currentColor" stroke="none"/>',
  info: '<circle cx="12" cy="12" r="8.25"/><path d="M12 11.25V16"/><circle cx="12" cy="8.2" r=".9" fill="currentColor" stroke="none"/>'
};

/* icon(name, size)：size 缺省 16（=文字 13px 时的视觉平衡值）。
 * title 传了就带 <title>，用于"图标是唯一标签"的按钮（可访问名不落空）。 */
function icon(name, size, title) {
  const d = ICON_PATHS[name];
  if (!d) { console.warn('[icon] 未知图标：' + name); return ''; }
  const s = size || 16;
  return '<svg class="ico" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none"'
    + ' stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"'
    + ' aria-hidden="' + (title ? 'false' : 'true') + '" focusable="false">'
    + (title ? '<title>' + escapeHtml(title) + '</title>' : '') + d + '</svg>';
}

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

