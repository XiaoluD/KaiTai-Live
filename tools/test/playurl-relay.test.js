'use strict';
/* 央视频线路改写的边界（2026-12-19 晚，外部源播放失败）
 *
 * 现场：用户外部源（自建远程 relay）里的央视线路写成
 *   https://iptv.wusi321.top/@WSX3edc4rfv/relay/ysp-cctv1.m3u8
 * 形状正好是 ysp-<台号>.m3u8。旧实现「不挑主机」，把它改到本机中继
 * http://127.0.0.2:39107/ysp/cctv1.m3u8 —— 本机中继被央视频 403 熔断后
 * 外部源的央视台全部「播放失败」，且一次都没请求外部地址。
 * 现在：只有本站（内置相对 /ysp/<台>.m3u8、同源绝对地址）才走本机中继，
 * 第三方主机上的 ysp-<台号>.m3u8 原样放行。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const { load } = require('./harness.js');

const ORIGIN = 'http://127.0.0.1:39107';
const REMOTE_AKIRA = 'https://iptv.wusi321.top/akira/relay/ysp-cctv1.m3u8';
const EXTERNAL = 'https://iptv.wusi321.top/@WSX3edc4rfv/relay/ysp-cctv1.m3u8';

function appCtx(ids = ['cctv1', 'cctv2', 'cctv5p']) {
  const ctx = load();
  ctx.sandbox.__yspRelay = true;
  ctx.evalIn('yspIds = new Set(' + JSON.stringify(ids) + ')');
  ctx.r = (u) => ctx.evalIn('resolvePlayUrl(' + JSON.stringify(u) + ')');
  return ctx;
}

test('App 端：内置源的相对 /ysp/<台>.m3u8 仍走本机中继', () => {
  const { r } = appCtx();
  assert.strictEqual(r('/ysp/cctv1.m3u8'), ORIGIN + '/ysp/cctv1.m3u8');
  assert.strictEqual(r('/ysp/cctv5p.m3u8'), ORIGIN + '/ysp/cctv5p.m3u8');
});

test('App 端：外部源的远程 relay 地址原样直连（不再被本机中继截走）', () => {
  const { r } = appCtx();
  assert.strictEqual(r(EXTERNAL), EXTERNAL);
  assert.strictEqual(r(REMOTE_AKIRA), REMOTE_AKIRA);
  assert.strictEqual(r(EXTERNAL + '?token=abc'), EXTERNAL + '?token=abc');
});

test('App 端：同源绝对地址仍归本机中继；不在中继名单的台与会员台不动', () => {
  const { r } = appCtx();
  assert.strictEqual(r(ORIGIN + '/legacy/ysp-cctv1.m3u8'), ORIGIN + '/ysp/cctv1.m3u8');
  assert.strictEqual(r('https://iptv.wusi321.top/@WSX3edc4rfv/relay/ysp-cctv9.m3u8'),
    'https://iptv.wusi321.top/@WSX3edc4rfv/relay/ysp-cctv9.m3u8');   // cctv9 不在 yspIds
  assert.strictEqual(r('/ysp/ysp-vip-jd.m3u8'), '/ysp/ysp-vip-jd.m3u8');
  assert.strictEqual(r('http://example.com/a.m3u8'), 'http://example.com/a.m3u8');
});

test('网页端（无本机中继）：/ysp/<台> 仍映射到远程 akira，外部地址原样', () => {
  const { sandbox, evalIn } = load();
  assert.strictEqual(sandbox.__yspRelay, undefined);
  const r = (u) => evalIn('resolvePlayUrl(' + JSON.stringify(u) + ')');
  assert.strictEqual(r('/ysp/cctv1.m3u8'), REMOTE_AKIRA);
  assert.strictEqual(r('http://127.0.0.1:39107/ysp/cctv1.m3u8'), REMOTE_AKIRA);
  assert.strictEqual(r(EXTERNAL), EXTERNAL);
});
