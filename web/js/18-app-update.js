'use strict';
/* ---------- 应用自更新：检查 Releases + 升级按钮 ----------
 *
 * 2026-12-08 从 20-pwa-boot.js（490 行、5 类职责）拆出。
 * 依赖方向单向：只依赖 00-core / 03-bridge
 * 加载顺序见 web/index.html（14 → 16 → 17 → 18 → 20），名字数字即顺序。
 */
/* 应用自更新：检查 GitHub Releases → 可升级时按钮变成「升级到 vX.Y.Z」 */
function setupAppUpdate() {
  /* 契约 docs/ui-contract.md §6：setup* 自带 try-catch + jslog。 */
  try {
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
        try {
          await nativeBridge.postMessage({
            action: 'appupdate', op: 'install', tag: pending.tag, url: pending.zipURL,
          });
        } catch (e) {
          // 装包失败原先把按钮永久钉在「更新中，即将重启…」——用户只能重启 App。
          // 这里复位并说明原因（契约 §7：失败提示必须带原因）。
          btn.disabled = false;
          reset('更新失败');
          bus.emit(EV.uiToast, { text: '更新失败：' + ((e && e.message) || e) });
          try {
            nativeBridge.postMessage({ action: 'jslog', msg: 'appupdate install: ' + ((e && e.message) || e) });
          } catch (_) {}
        }
        return; // App 会自行退出并换包重启
      }
      btn.disabled = true;
      btn.textContent = '检查中…';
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
