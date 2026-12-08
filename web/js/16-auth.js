'use strict';
/* ---------- 访问密码门（网页/PWA，App 端免密） ----------
 *
 * 2026-12-08 从 20-pwa-boot.js（490 行、5 类职责）拆出。
 * 依赖方向单向：只依赖 00-core / 00-store；放行后的动作由调用方传入
 * 加载顺序见 web/index.html（14 → 16 → 17 → 18 → 20），名字数字即顺序。
 */
/* ---------- 访问密码门（网页/PWA）：App 端免密 ---------- */

// 密码 8800，base64 轻混淆（JS 源码可见，防君子不防小人——真正的门在「别人不知道这个地址」）
const AUTH_PASS_B64 = 'ODgwMA==';
const AUTH_KEY = STORE_KEYS.authOk;

// 双存储：localStorage 会被 Safari 无痕/隐私设置拒写（静默失败导致「输了密码进不去」），
// cookie 作会话级备份；两处任一通过即放行
function authPassed() {
  if (nativeBridge) return true;   // macOS App 本机使用，免密
  if (document.cookie.indexOf(AUTH_KEY + '=ok') !== -1) return true;
  return store.str(AUTH_KEY) === 'ok';
}

function saveAuthMark() {
  store.set(AUTH_KEY, 'ok');   // 无痕/禁存储：store 内部静默失败
  document.cookie = AUTH_KEY + '=ok; path=/; max-age=31536000; SameSite=Lax';
}

// 全角数字转半角（iOS 第三方键盘可能敲出 ８８００）
function normalizeDigits(s) {
  return s.trim().replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
}

/* onPass 是放行后要做什么 —— 由调用方（20-pwa-boot 的 boot）传进来。
   2026-12-08 之前这里直接调 initApp()，形成 boot ↔ auth 的双向依赖：
   启动编排要问门「解锁了吗」，门反过来直接调启动编排。改成回调注入后，
   本文件不认识启动流程，只管「密码对了就交还控制权」。 */
function showAuthGate(onPass) {
  const gate = $('authGate');
  gate.hidden = false;
  const input = $('authInput');
  const err = $('authErr');
  let entering = false;   // 防连点/回车+点击双触发导致回调重复执行
  const tryAuth = () => {
    if (entering) return;
    if (btoa(normalizeDigits(input.value)) === AUTH_PASS_B64) {
      entering = true;
      saveAuthMark();
      gate.hidden = true;   // 软进入：不整页 reload——存储被禁时 reload 会死循环回密码框
      if (typeof onPass === 'function') onPass();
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

