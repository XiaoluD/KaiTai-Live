/* 一起看 token 签发服务 · 契约测试（2026-12-08）
 *
 * 直接加载真实的 Worker 源码（server/livekit-token/src/worker.mjs）在 Node 里跑，
 * 不复制一份算法——复制必然与源码分叉，那就测不到真东西了。
 *
 * 重点不是「能跑通」，而是「有没有被攻击」：
 *   - 签名用 node:crypto 独立复算，不信 Worker 自己的说法
 *   - hostKey 错误时必须是成员身份，不能被人拿着房间码就冒充房主
 *   - 未配密钥时不许签出一张空票（否则表现为「连上了但立刻被踢」）
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHmac } = require('node:crypto');

const SRC = path.resolve(__dirname, '../../server/livekit-token/src/worker.mjs');
const SECRET = 'test-secret-0123456789';

/** 假 KV：只实现本服务用到的两个方法 */
function makeEnv(overrides) {
  const store = new Map();
  return Object.assign({
    LIVEKIT_API_KEY: 'test-key',
    LIVEKIT_API_SECRET: SECRET,
    LIVEKIT_URL: 'wss://demo.livekit.cloud',
    ALLOWED_ORIGINS: 'http://127.0.0.1:39107',
    ROOMS: {
      get: async (k) => (store.has(k) ? store.get(k) : null),
      put: async (k, v) => { store.set(k, v); },
    },
  }, overrides || {});
}

async function loadWorker() {
  return (await import(pathToFileURL(SRC).href)).default;
}

function post(wk, env, p, body) {
  return wk.fetch(new Request('https://x' + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:39107' },
    body: JSON.stringify(body),
  }), env).then(async (r) => ({ status: r.status, json: await r.json(), headers: r.headers }));
}

test('create 返回的 token 签名可被独立复算（不信 Worker 自报）', async () => {
  const wk = await loadWorker();
  const r = await post(wk, makeEnv(), '/api/create', { name: '房主小明' });
  assert.strictEqual(r.status, 200);
  assert.match(r.json.code, /^[A-HJ-NP-Z2-9]{6}$/, '房间码应为 6 位且不含易混字符');
  assert.strictEqual(r.json.isHost, true);

  const [h, p, s] = r.json.token.split('.');
  const expect = createHmac('sha256', SECRET).update(h + '.' + p).digest('base64url');
  assert.strictEqual(s, expect, 'HS256 签名对不上：密钥或编码有误');

  const claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  assert.strictEqual(claims.iss, 'test-key');
  assert.strictEqual(claims.video.room, 'kaitai-' + r.json.code);
  assert.strictEqual(claims.video.roomJoin, true);
  assert.strictEqual(claims.video.canPublishData, true, '切台同步走 DataChannel，必须给 canPublishData');
  assert.ok(claims.exp > claims.nbf, 'exp 必须晚于 nbf，否则令牌一签出来就是过期的');
});

test('join 不带 hostKey → 成员身份（拿到房间码不等于房主）', async () => {
  const wk = await loadWorker();
  const env = makeEnv();
  const c = await post(wk, env, '/api/create', { name: '房主' });
  const j = await post(wk, env, '/api/join', { name: '访客', code: c.json.code });
  assert.strictEqual(j.status, 200);
  assert.strictEqual(j.json.isHost, false);
  assert.notStrictEqual(j.json.token, c.json.token, '访客不该拿到房主那张票');
});

test('join 带正确 hostKey → 房主重连', async () => {
  const wk = await loadWorker();
  const env = makeEnv();
  const c = await post(wk, env, '/api/create', { name: '房主' });
  const j = await post(wk, env, '/api/join', { name: '房主重连', code: c.json.code, hostKey: c.json.hostKey });
  assert.strictEqual(j.json.isHost, true);
});

test('join 带伪造 hostKey → 仍是成员（冒充必须失败）', async () => {
  const wk = await loadWorker();
  const env = makeEnv();
  const c = await post(wk, env, '/api/create', { name: '房主' });
  const hk = c.json.hostKey;
  // 末位翻转而不是「换成 X」：换成固定字符会有 1/64 概率撞上真值，变成概率性通过的假绿
  const flipped = hk.slice(0, -1) + (hk.slice(-1) === 'A' ? 'B' : 'A');
  for (const fake of ['deadbeefdeadbeef', '', hk.slice(0, 15), flipped]) {
    const j = await post(wk, env, '/api/join', { name: '冒充', code: c.json.code, hostKey: fake });
    assert.strictEqual(j.json.isHost, false, '伪 hostKey=' + JSON.stringify(fake) + ' 不该拿到房主身份');
  }
});

test('join 不存在的房间码 → 400 且给出可操作提示', async () => {
  const wk = await loadWorker();
  const j = await post(wk, makeEnv(), '/api/join', { name: 'x', code: 'ZZZZZZ' });
  assert.strictEqual(j.status, 400);
  assert.match(j.json.error, /房间不存在|已过期/);
});

test('房间码格式错 → 400（不进入 KV 查询）', async () => {
  const wk = await loadWorker();
  for (const bad of ['ABC', 'ABCDEFG', 'ABC0EF', 'AB#DEF', '', 'ABCDE1']) {
    const j = await post(wk, makeEnv(), '/api/join', { name: 'x', code: bad });
    assert.strictEqual(j.status, 400, '码 ' + JSON.stringify(bad) + ' 应被拒');
    assert.match(j.json.error, /格式不对/);
  }
});

test('小写房间码被接受（自动转大写），不是格式错', async () => {
  const wk = await loadWorker();
  const env = makeEnv();
  const c = await post(wk, env, '/api/create', { name: '房主' });
  // 用户手输常见小写：产品有意 toUpperCase 后再校验，报「房间存在与否」而不是「格式不对」
  const j = await post(wk, env, '/api/join', { name: '访客', code: c.json.code.toLowerCase() });
  assert.strictEqual(j.status, 200, '小写码应被接受');
  assert.strictEqual(j.json.isHost, false);
});

test('未配密钥 → 报出缺哪几项，绝不签空票', async () => {
  const wk = await loadWorker();
  const j = await post(wk, { ROOMS: makeEnv().ROOMS }, '/api/create', { name: 'a' });
  assert.strictEqual(j.status, 400);
  assert.match(j.json.error, /未配置/);
  assert.match(j.json.error, /LIVEKIT_API_KEY/);
});

test('CORS：来源在白名单内就回显该来源，不在就回落到白名单首项而非 *', async () => {
  const wk = await loadWorker();
  const env = makeEnv();
  const r = await wk.fetch(new Request('https://x/api/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:39107' },
    body: '{"name":"a"}',
  }), env);
  assert.strictEqual(r.headers.get('Access-Control-Allow-Origin'), 'http://127.0.0.1:39107');

  const evil = await wk.fetch(new Request('https://x/api/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: '{"name":"a"}',
  }), env);
  assert.notStrictEqual(evil.headers.get('Access-Control-Allow-Origin'), 'https://evil.example',
    '陌生来源不该被放行');
  assert.notStrictEqual(evil.headers.get('Access-Control-Allow-Origin'), '*',
    '白名单模式下不该回 *');
});

test('非 POST 与非 API 路径被拒', async () => {
  const wk = await loadWorker();
  const env = makeEnv();
  const get = await wk.fetch(new Request('https://x/api/create', { method: 'GET' }), env);
  assert.strictEqual(get.status, 405);
  const nf = await post(wk, env, '/api/nope', {});
  assert.strictEqual(nf.status, 404);
});
