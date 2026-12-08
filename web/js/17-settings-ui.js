'use strict';
/* ---------- 设置界面：绑定 / 应用 / 主题 / 画质回推 ----------
 *
 * 2026-12-08 从 20-pwa-boot.js（490 行、5 类职责）拆出。
 * 依赖方向单向：→ 14-shell-mobile（窄屏收侧栏、锁屏信息）
 * 加载顺序见 web/index.html（14 → 16 → 17 → 18 → 20），名字数字即顺序。
 */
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

  // 「服务端点」区块：一起看服务地址（界面里的唯一配置入口，保存即生效）
  bindEndpointSection(syncers);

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

/* ---------- 「服务端点」区块（2026-12-08 补） ----------
 *
 * 一起看服务地址的界面入口。上一版只在源码 / localStorage 层留了口子，
 * 界面上无处可填 —— 用户点「一起看」只看到一句「未配置 watchApi 端点」，
 * 等于功能不可用。桌面 App 里用户就是运维，必须有界面入口，且保存后立刻生效。
 *
 * 「清除」= 删掉本地覆盖，而不是存一个空串：删掉才会回落到部署默认值。
 * 面板要如实区分三种状态（用户值 / 部署默认 / 全空），
 * 否则用户清完不知道到底是停用了还是回落了。
 */
function bindEndpointSection(syncers) {
  const input = $('epWatchApi');
  if (!input) return;
  const msg = $('epMsg');
  const KEY = 'watchApi';
  const LABEL = '一起看服务地址';   // 显示名在本层给，00-config 不认识具体业务

  // 中性说明用 .hint（ink-3）而不是 .src-msg 的危险色：这不是错误，是状态
  const say = (text, isHint) => {
    msg.textContent = text || '';
    msg.className = 'src-msg' + (isHint ? ' hint' : '');
  };

  const sync = () => {
    input.value = ENDPOINTS.get(KEY);
    say(ENDPOINTS.sourceOf(KEY) === 'injected' ? '当前用部署默认地址（填入新地址即覆盖）' : '', true);
  };
  sync();
  syncers.push(sync);   // 面板每次打开都重刷：值可能来自用户，也可能来自部署注入

  const apply = (raw) => {
    const v = String(raw || '').trim();
    if (v && !/^https?:\/\//i.test(v)) {
      say('地址要以 http:// 或 https:// 开头，例如 http://192.168.1.10:7882');
      input.focus();
      return;
    }
    const r = ENDPOINTS.save(KEY, v);
    sync();
    // 系统拒写（Safari 无痕等）时本次会话有效、重启即失效 —— 如实说，别报「已保存」
    if (!r.persisted) { toast('已生效，但系统拒绝保存设置（隐私模式），重启后会丢失'); return; }
    if (r.value) { toast('已保存' + LABEL + '，下次加入一起看生效'); return; }
    toast(ENDPOINTS.sourceOf(KEY) === 'injected'
      ? '已清除，回落到部署默认地址' : '已清除，一起看功能已停用');
  };

  $('epSave').addEventListener('click', () => apply(input.value));
  $('epClear').addEventListener('click', () => { input.value = ''; apply(''); });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    apply(input.value);   // 回车保存（输地址时不会想去点按钮）
  });
}

/* 按最新 settings 刷新面板控件（菜单里改了设置后，打开面板要看到正确状态） */
function syncSettingsUI() {
  const list = window.__settingsSyncers || [];
  for (const fn of list) { try { fn(); } catch (e) {} }
}
// 画质三档（菜单「播放 → 画质增强」）
cmds.on('hq-off', () => saveSettings({ hq: 'off' }));
cmds.on('hq-std', () => saveSettings({ hq: 'std' }));
cmds.on('hq-sharp', () => saveSettings({ hq: 'sharp' }));
cmds.on('theme-light', () => saveSettings({ theme: 'light' }));
cmds.on('theme-dark', () => saveSettings({ theme: 'dark' }));
cmds.on('theme-system', () => saveSettings({ theme: 'system' }));
cmds.on('density-normal', () => saveSettings({ density: 'normal' }));
cmds.on('density-compact', () => saveSettings({ density: 'compact' }));
cmds.on('favonly', () => saveSettings({ favOnly: !settings.favOnly }));
cmds.on('resume', () => saveSettings({ resume: !settings.resume }));
cmds.on('hwdec', () => saveSettings({ hwdec: !settings.hwdec }));

/* ---------- 打开源面板（菜单「设置 → 播放源」入口） ----------
   2026-12-08 从 20-pwa-boot.js 归位到这里：它做的是「打开设置面板 + 滚到源区块」，
   属于设置面板导航，不属于源列表渲染。放到 35-source-panel-ui.js 会形成
   35 → 17（setSettingsOpen）与 17 → 35（bindSourceManager）互咬，
   连带 31（renderSourceList 订阅）也卷进三节点环。 */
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
cmds.on('sources', openSourcePanel);

/* 设置变了就把界面/内核/原生菜单勾选重新应用一次。
   saveSettings 在 00-core 只负责存盘与广播，真正"应用"的副作用留在本文件。 */
bus.on(EV.settingsChanged, () => { applySettings(); });
