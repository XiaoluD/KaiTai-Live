'use strict';
/* ---------- 启动编排：boot / initApp / renderView ----------
 *
 * 2026-12-08 从 20-pwa-boot.js（490 行、5 类职责）拆出。
 * 依赖方向单向：→ 14 / 16 / 17 / 18 全部（它就是那个把所有东西串起来的编排者）
 * 加载顺序见 web/index.html（14 → 16 → 17 → 18 → 20），名字数字即顺序。
 */
/* ---------- 启动 ---------- */

function boot() {
  initApp();
  if (!authPassed()) {
    // 密码门挡在最前：页面其余逻辑不初始化（列表/播放都不加载）
    bus.emit(EV.uiCount, { text: '未解锁' });
    // 放行后做什么由这里决定，不写死在 16-auth 里（否则启动 ↔ 密码门互咬）
    showAuthGate(initApp);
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
    stateW.sources(builtin.concat(local.list));
  } catch (err) {
    bus.emit(EV.uiCount, { text: '配置读取失败' });
    setOverlay('缺少 sources.json', '请确认 web/sources.json 已随站点一起部署。', true);
    return;
  }

  setupMobileUI();
  setupRailManage();    // 桌面侧栏：收起开关 + 恢复上次宽度（2026-12-12 四改）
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
  // 2026-12-12：「分类」标题删了（用户要求，分类区靠快捷图标 + 下拉自明）。
  // 这里原来写 $('catTitle').textContent = '分类' —— 是「改模板不生效」的经典来源：
  // 只改 Sidebar.vue 的话，本函数一跑又把两个字写回去。节点仍在（空壳），故仍取一次，
  // 只为在它被误删时能立刻在控制台看见，而不是静默少一个锚点。
  if (!$('catTitle')) console.warn('[boot] #catTitle 缺席（分类区锚点被删）');
  // 聚合完成后顺便把源列表也刷一遍：设置面板在 initApp 里就先绑定了，
  // 那时 channelCount 还没算出来，面板上会显示「待加载」
  // 2026-12-08：不再直接调 renderGroups/renderList/renderSourceList——
  // 那三个调用与 31-sources-ui.js 的 sources:reloaded 订阅完全重复，
  // 等于给「唯一重画入口」开了第二个口子。改为只广播事实。
  loadAllSources()
    .then(() => bus.emit(EV.sourcesReloaded, { reason: 'boot' }))
    .catch((e) => {
      bus.emit(EV.uiCount, { text: '聚合失败' });
      try {
        if (nativeBridge) nativeBridge.postMessage({ action: 'jslog', msg: 'renderView/loadAllSources: ' + e.message });
      } catch (_) { /* 网页版无桥 */ }
      bus.emit(EV.uiToast, { text: '源清单加载失败：' + e.message });
    });
}

/* 源管理入口：打开设置面板并滚到「播放源」区块高亮。
 * 原侧边栏底部按钮已按用户要求移除（2026-12-02），
 * 现在唯一的入口是菜单「频道 → 源管理…」 */
