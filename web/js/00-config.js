'use strict';
/* 端点配置层（2026-12-08 新增）
 *
 * 这里只放「基础功能依赖的外部服务端点」：一起看的 RTC token 签发等。
 * 它和「源清单从哪来」（sources.json / 用户粘贴的 m3u）是两件互不相干的事——
 * 换 SFU 服务商、换 token 服务只改这一处，源导入逻辑一行都不用动。
 *
 * 为什么源码里没有任何 IP / 域名（用户规范：零硬编码 + 可移植）：
 *   注入优先级：window.KAITAI_ENDPOINTS  >  localStorage['kaitai-endpoints']  >  空
 *   空 = 该功能禁用并明确提示，**绝不回落到某个写死的地址**。
 * 部署时由 web/config.js（不入库）或宿主注入 window.KAITAI_ENDPOINTS 即可。
 *
 * 为什么不用相对路径默认值：App 内页面是 http://127.0.0.1（明文协议），
 * 把服务端点写成相对路径只能落在同一个本地服务器上，等于没有配置能力。
 */
const ENDPOINTS = (function () {
  let stored = {};
  try {
    stored = JSON.parse(window.localStorage.getItem('kaitai-endpoints') || '{}') || {};
  } catch (_) { stored = {}; }                       // 存了坏 JSON 就当没存，不能因此起不来
  const injected = (typeof window !== 'undefined' && window.KAITAI_ENDPOINTS) || {};
  const raw = Object.assign({}, stored, injected);   // 部署注入覆盖本地调试值
  const pick = (k) => {
    const v = raw[k];
    return (typeof v === 'string' && v.trim()) ? v.trim().replace(/\/+$/, '') : '';
  };
  return {
    /* 一起看：RTC token 签发端点（生产走 LiveKit Cloud + Serverless，见 server/livekit-token/） */
    watchApi: pick('watchApi'),
    /* 取端点；没配返回空串——调用方据此禁用功能，而不是拼出一个坏 URL 去请求 */
    get(k) { return this[k] || ''; },
    isConfigured(k) { return !!this[k]; },
    /* 统一文案：省得每个调用点自己拼提示 */
    missingHint(k) {
      return '未配置 ' + k + ' 端点（设置 window.KAITAI_ENDPOINTS.' + k +
        ' 或 localStorage「kaitai-endpoints」）';
    },
  };
})();
