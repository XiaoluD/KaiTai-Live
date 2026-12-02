'use strict';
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
 * sharp ：在 std 基础上加明显边缘锐化（sharpen=2.0，mpv 官方建议的可见范围）。
 *         低码率源观感更利落，但块效应和暗部噪点会被一起放大——这是"锐化档"的代价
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
    // 锐化：mpv 官方建议可见范围是 2–4。之前 0.35 低了近 10 倍，
    // 实测同帧 PSNR 48.5dB（几乎无差异）；提到 2.0 后 30.1dB，肉眼可见。
    // std 档不锐化（保持"干净"），sharp 档才上 2.0。
    map.sharpen = lv === 'sharp' ? '2.0' : '0';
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
