'use strict';
/* ---------- 应用自更新：检查 Releases + 升级按钮 + 进度显示 ----------
 *
 * 2026-12-08 从 20-pwa-boot.js（490 行、5 类职责）拆出。
 * 依赖方向单向：只依赖 00-core / 03-bridge
 * 加载顺序见 web/index.html（14 → 16 → 17 → 18 → 20），名字数字即顺序。
 *
 * 2026-12-13（十八改）补进度显示。此前整套流程只有一句「更新中，即将重启…」，而且
 * **写在 #checkupd 上** —— 那个按钮在 index.html 的 `<div hidden>` 里，用户从头到尾看不见
 * （真正可见的是设置 → 关于的 #setCheckUpdate）。60–100 MB 的包在慢网下要几分钟，
 * 界面一动不动，观感与"卡死"没有区别。
 *
 * 现在的分工：
 *   原生 AppUpdate.install 分三段回调（download 带字节数 / unzip / swap）→ 本文件下层
 *   ↓ window.__upd / window.__updErr
 *   ① 顶部 2px 进度条 #updStrip（全屏、开着设置面板都看得见）
 *   ② 设置 → 关于 那颗按钮的文字（下载中 42% / 正在解压… / 即将重启…）
 *   ③ 版本详情行的「已下 / 总量 · 速度」，失败时还原
 * 不做「取消」：原生没有中止下载的入口，摆一颗按不动的按钮比没有更糟。
 */

/* 更新按钮的文字与禁用态。
 *
 * 为什么要写两颗：`#checkupd` 是**隐藏的状态载体**（项目里所有「更新」命令、菜单、
 * 原生自检都转发到它身上），`#setCheckUpdate` 才是用户在设置 → 关于 里点的那颗。
 * 2026-12-13 之前只写前者 —— 写了等于没写。
 *
 * ⚠️ 这两颗都是纯文字按钮（模板里没有子节点），可以直接写 textContent；
 * 将来若给它们加图标，必须改成 title / aria-label（写 textContent 会清空 <svg>）。 */
function setUpdateText(text, disabled) {
  for (const id of ['checkupd', 'setCheckUpdate']) {
    const b = $(id);
    if (!b) continue;
    b.textContent = text;
    if (disabled !== undefined) b.disabled = !!disabled;
  }
}

/* 进度显示的一次性状态：origBtn / origDetail 用来在失败时把文案还原成进来之前的样子
   （可能是「检查更新」，也可能是「升级到 v1.9.6」，写死任何一个都会说谎）。 */
const updState = { on: false, origBtn: '', origDetail: '', sampleT: 0, sampleB: 0, speed: 0 };

const updMB = (n) => (n / 1048576).toFixed(1) + ' MB';

function updStrip(pct) {
  const strip = $('updStrip');
  if (!strip) return;
  strip.hidden = false;
  const fill = strip.querySelector('i');
  // pct === null：服务端没给 Content-Length，没有可算的比例 —— 条留着不填，
  // 只靠按钮文字说「下载中…」（进度条走到一半卡住比不显示更让人怀疑）
  if (fill) fill.style.width = pct == null ? '0%' : Math.max(0, Math.min(100, pct)) + '%';
}

function updStripHide() {
  const strip = $('updStrip');
  if (strip) strip.hidden = true;
}

/* 原生 → 网页：阶段 + 已下字节 + 总字节（total<0 = 服务端没给长度） */
window.__upd = function (stage, done, total) {
  try {
    const detail = $('aboutVersionDetail');
    if (!updState.on) {
      updState.on = true;
      const b = $('setCheckUpdate');
      updState.origBtn = (b && b.textContent) || '检查更新';
      updState.origDetail = detail ? detail.textContent : '';
      updState.sampleT = 0; updState.sampleB = 0; updState.speed = 0;
    }

    if (stage === 'download') {
      // 速度按相邻样本差算（≥400ms 一个样本）：delegate 回调的间隔不均匀，
      // 拿单次 delta 算会抖成 ±50MB/s，那个数字没人敢信。
      // done 回退 = 新的一轮下载开始了（重试 / 换包），旧样本必须作废，
      // 否则第一条进度会挂着上一轮的速度（26 MB/s 那种）。
      if (done < updState.sampleB) { updState.sampleT = 0; updState.sampleB = 0; updState.speed = 0; }
      const now = Date.now();
      if (now - updState.sampleT >= 400) {
        if (updState.sampleT) {
          const dt = (now - updState.sampleT) / 1000;
          updState.speed = Math.max(0, (done - updState.sampleB) / dt);
        }
        updState.sampleT = now;
        updState.sampleB = done;
      }
      const pct = total > 0 ? Math.floor(done / total * 100) : null;
      updStrip(pct);
      setUpdateText(pct == null ? '下载中…' : '下载中 ' + pct + '%', true);
      if (detail) {
        // 速度只在拿得到总量时显示：没有总量连"下到第几成"都不知道，
        // 再挂一个速度只会让人以为进度条坏了（条是空的、数字在跳）。
        detail.textContent =
          (total > 0 ? updMB(done) + ' / ' + updMB(total) : updMB(done)) +
          (total > 0 && updState.speed > 0
            ? ' · ' + (updState.speed / 1048576).toFixed(1) + ' MB/s' : '');
      }
    } else if (stage === 'unzip') {
      // 解压是黑盒进程（unzip 没有逐块进度），只能切不确定态：条按"下载已完成"填满，
      // 文字说清下一步在干什么。
      updStrip(100);
      setUpdateText('正在解压…', true);
      if (detail) detail.textContent = '下载完成，正在解压安装包';
    } else if (stage === 'swap') {
      updStrip(100);
      setUpdateText('即将重启…', true);
      if (detail) detail.textContent = '正在替换应用，稍后会自动重启';
    }
  } catch (e) {
    /* 进度只是观感：任何一次 DOM 意外都不许把更新流程带崩（契约 §6） */
  }
};

/* 原生 → 网页：更新失败。老代码用 `try?` 吞掉错误，网页那颗按钮会永远停在
 * 「更新中，即将重启…」，用户只能重启 App 才知道根本没在更新。 */
window.__updErr = function (msg) {
  try {
    updStripHide();
    setUpdateText(updState.origBtn || '检查更新', false);
    const detail = $('aboutVersionDetail');
    if (detail && updState.origDetail) detail.textContent = updState.origDetail;
    updState.on = false;
    if (typeof toast === 'function') toast('更新失败：' + (msg || '未知原因'));
  } catch (e) { /* 同上 */ }
};

/* 应用自更新：检查 GitHub Releases → 可升级时按钮变成「升级到 vX.Y.Z」 */
function setupAppUpdate() {
  /* 契约 docs/ui-contract.md §6：setup* 自带 try-catch + jslog。 */
  try {
    const btn = $('checkupd');
    if (!nativeBridge) return;
    let pending = null;

    const reset = (text) => {
      // 先给结果，2.5 秒后回到待命文案。pending 存在时**不动** disabled ——
      // 那颗键能不能点是「有没有待装版本」决定的，不该被一次提示重置掉。
      setUpdateText(text, true);
      setTimeout(() => {
        if (pending) setUpdateText('升级到 ' + pending.tag);
        else setUpdateText('检查更新', false);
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
        setUpdateText('升级到 ' + r.tag, false);
        btn.classList.add('ok');
        if (settings.autoInstall) {
          setUpdateText('自动更新中…', true);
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
        setUpdateText('准备下载…', true);
        try {
          await nativeBridge.postMessage({
            action: 'appupdate', op: 'install', tag: pending.tag, url: pending.zipURL,
          });
        } catch (e) {
          // 装包失败原先会让按钮永久钉在「更新中，即将重启…」——用户只能重启 App。
          // 这里复位并说明原因（契约 §7：失败提示必须带原因）。
          setUpdateText('升级到 ' + pending.tag, false);
          bus.emit(EV.uiToast, { text: '更新失败：' + ((e && e.message) || e) });
          try {
            nativeBridge.postMessage({ action: 'jslog', msg: 'appupdate install: ' + ((e && e.message) || e) });
          } catch (_) {}
        }
        return; // App 会自行退出并换包重启
      }
      setUpdateText('检查中…', true);
      btn._check();
    });
  } catch (e) {
    try {
      if (nativeBridge) nativeBridge.postMessage({ action: 'jslog', msg: 'setupAppUpdate: ' + e.message });
    } catch (_) { /* 网页版无桥 */ }
  }
}

cmds.on('checkupd', () => { const b = $('checkupd'); if (b && !b.hidden) b.click(); });
cmds.on('update', () => { const b = $('update'); if (b && !b.hidden) b.click(); });
