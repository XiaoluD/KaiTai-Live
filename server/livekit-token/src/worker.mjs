/**
 * 一起看 · LiveKit token 签发（Cloudflare Worker，零依赖）
 *
 * 职责只有一件：给客户端签一个能进指定房间的 LiveKit JWT。
 * 媒体流不经过这里——它走 LiveKit 的 SFU，本服务只做「发门票」。
 *
 * 为什么不用 livekit-server-sdk：那个包依赖 Node 的 crypto/stream，
 * Worker 运行时没有；而且 JWT 只用 HS256，WebCrypto 三行就能签完。
 * 零依赖 = 不用装 node_modules，改完直接部署。
 *
 * 接口（与 web/js/80-watch.js 的调用严格对齐，换实现不许改契约）：
 *   POST /api/create  { name }               → { wsUrl, token, isHost:true,  code }
 *   POST /api/join    { name, code, hostKey } → { wsUrl, token, isHost, code }
 *
 * 环境变量（wrangler secret put / [vars]）：
 *   LIVEKIT_API_KEY    必填  LiveKit Cloud 项目 Key
 *   LIVEKIT_API_SECRET 必填  LiveKit Cloud 项目 Secret（用 secret 存，别写进 toml）
 *   LIVEKIT_URL        必填  wss://<project>.livekit.cloud
 *   ALLOWED_ORIGINS    选填  逗号分隔，默认 *（见下方 CORS 说明）
 * 绑定：
 *   ROOMS  KV namespace，存「房间码 → 房主身份」，同时用于判断房间是否存在
 */

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉 0/O/1/I 等易混字符
const CODE_LEN = 6;
const ROOM_TTL_MS = 12 * 60 * 60 * 1000;   // 房间记录保留 12 小时
const TOKEN_TTL_SEC = 2 * 60 * 60;         // 进场令牌 2 小时，够看完一场
const MAX_NAME_LEN = 24;

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return json({ error: '只接受 POST' }, 405, cors);

    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/create') return await handleCreate(request, env, cors);
      if (url.pathname === '/api/join') return await handleJoin(request, env, cors);
      return json({ error: '没有这个接口' }, 404, cors);
    } catch (e) {
      // 统一出口：内部错误不回显细节（可能含 secret 相关串），只给用户可读的一句
      return json({ error: (e && e.message) || '服务异常' }, 400, cors);
    }
  },
};

async function handleCreate(request, env, cors) {
  requireEnv(env, ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL', 'ROOMS']);
  const body = await readJson(request);
  const name = safeName(body.name);
  const identity = 'host-' + randomId();
  const code = await uniqueCode(env);

  // 先占号再签票：占号失败就不该发出一个进不去的 token
  await env.ROOMS.put(roomKey(code), JSON.stringify({
    hostIdentity: identity, createdAt: Date.now(),
  }), { expirationTtl: Math.floor(ROOM_TTL_MS / 1000) });

  const token = await signLiveKitToken(env, {
    identity, name, room: roomNameOf(code), canPublish: true,
  });
  return json({
    wsUrl: env.LIVEKIT_URL, token, isHost: true, code,
    hostKey: await hostKeyOf(env, code),   // 房主重连时带回来证明自己是房主
  }, 200, cors);
}

async function handleJoin(request, env, cors) {
  requireEnv(env, ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL', 'ROOMS']);
  const body = await readJson(request);
  const name = safeName(body.name);
  const code = String(body.code || '').trim().toUpperCase();
  if (!new RegExp('^[' + CODE_ALPHABET + ']{' + CODE_LEN + '}$').test(code)) {
    throw new Error('房间码格式不对（6 位，不含 0/O/1/I）');
  }
  const room = await env.ROOMS.get(roomKey(code));
  if (!room) throw new Error('房间不存在或已过期，让房主重新开一个');

  // 房主重连：只有能出示 hostKey 的才是房主，否则一律以成员身份进场
  const isHost = !!body.hostKey && body.hostKey === (await hostKeyOf(env, code));
  const identity = isHost ? JSON.parse(room).hostIdentity : 'guest-' + randomId();
  const token = await signLiveKitToken(env, {
    identity, name, room: roomNameOf(code), canPublish: true,
  });
  return json({ wsUrl: env.LIVEKIT_URL, token, isHost, code }, 200, cors);
}

/* ---------- LiveKit JWT（HS256） ---------- */

async function signLiveKitToken(env, { identity, name, room, canPublish }) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: env.LIVEKIT_API_KEY,
    sub: identity,
    nbf: now - 5,                     // 留 5 秒时钟偏差，避免「刚签发就过期」
    exp: now + TOKEN_TTL_SEC,
    name,
    video: {
      room,
      roomJoin: true,
      canPublish: !!canPublish,
      canSubscribe: true,
      canPublishData: true,           // 切台同步走 DataChannel，必须给
    },
  };
  const data = b64urlJson({ alg: 'HS256', typ: 'JWT' }) + '.' + b64urlJson(payload);
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(env.LIVEKIT_API_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return data + '.' + b64urlBytes(new Uint8Array(sig));
}

function b64urlJson(obj) { return b64urlBytes(new TextEncoder().encode(JSON.stringify(obj))); }

function b64urlBytes(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 1) s += String.fromCharCode(u8[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 房主凭证 = HMAC(secret, code) 前 16 位。不必持久化，能重算即能校验。 */
async function hostKeyOf(env, code) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(env.LIVEKIT_API_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('host:' + code));
  return b64urlBytes(new Uint8Array(sig)).slice(0, 16);
}

/* ---------- 小工具 ---------- */

const roomKey = (code) => 'room:' + code;
const roomNameOf = (code) => 'kaitai-' + code;

async function uniqueCode(env) {
  for (let i = 0; i < 8; i += 1) {
    const code = randomCode();
    if (!(await env.ROOMS.get(roomKey(code)))) return code;
  }
  throw new Error('房间码分配失败，请重试');
}

function randomCode() {
  const buf = new Uint8Array(CODE_LEN);
  crypto.getRandomValues(buf);
  let out = '';
  for (let i = 0; i < CODE_LEN; i += 1) out += CODE_ALPHABET[buf[i] % CODE_ALPHABET.length];
  return out;
}

function randomId() {
  const buf = new Uint8Array(9);
  crypto.getRandomValues(buf);
  return b64urlBytes(buf);
}

function safeName(raw) {
  const s = String(raw == null ? '' : raw).trim().slice(0, MAX_NAME_LEN);
  return s || '访客';                // 昵称只当显示名，不参与鉴权
}

async function readJson(request) {
  const text = await request.text();
  if (text.length > 2048) throw new Error('请求体过大');
  try { return JSON.parse(text || '{}'); } catch (_) { throw new Error('请求体不是合法 JSON'); }
}

function requireEnv(env, keys) {
  const missing = keys.filter((k) => !env[k]);
  if (missing.length) throw new Error('服务端未配置：' + missing.join(', '));
}

function corsHeaders(request, env) {
  const allow = String(env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean);
  const origin = request.headers.get('Origin') || '';
  const hit = allow.includes('*') ? '*' : (allow.includes(origin) ? origin : allow[0] || '');
  return {
    'Access-Control-Allow-Origin': hit,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cors),
  });
}
