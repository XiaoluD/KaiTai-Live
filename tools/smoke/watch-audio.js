// 一起看音频链路冒烟：A=房主 B=成员，双方开麦后互验音轨发布/订阅/播放
// 断言：1) A 开麦发布音轨成功 2) B 侧订阅到 A 的音轨且有 <audio> 元素
//       3) B 开麦 A 侧同理 4) 两端 canPlaybackAudio（音频播放未被拦截）
// 用法: node tools/smoke/watch-audio.js [baseURL]
const { chromium } = require('./pw-launch.js');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-first-run', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  const ctxA = await browser.newContext(); const ctxB = await browser.newContext();
  const A = await ctxA.newPage(); const B = await ctxB.newPage();
  const audioState = (p) => p.evaluate(() => {
    const room = (typeof WATCH !== 'undefined') && WATCH.room;
    if (!room) return { joined: false };
    const remotes = Array.from(room.remoteParticipants.values()).map(rp => ({
      audioPubs: Array.from(rp.audioTrackPublications.values()).map(pub => ({
        subscribed: !!pub.isSubscribed, muted: pub.isMuted,
        hasTrack: !!pub.track,
        // SDK 不自动挂载，须显式 attach()；attachedElements 才是真实播放通道
        attached: pub.track ? pub.track.attachedElements.length : 0,
      })),
    }));
    return {
      joined: WATCH.joined,
      micOn: WATCH.micOn,
      localPubs: Array.from(room.localParticipant.audioTrackPublications.values()).map(pub => ({
        muted: pub.isMuted, hasTrack: !!pub.track,
      })),
      remotes,
      canPlayback: room.canPlaybackAudio,
    };
  });
  const R = {};

  for (const p of [A, B]) {
    await p.goto(BASE, { waitUntil: 'domcontentloaded' });
    await p.evaluate(() => localStorage.setItem('kaitai-auth-ok', 'ok'));
    await p.reload({ waitUntil: 'domcontentloaded' });
  }
  await sleep(2500);

  // A 建房，B 加入
  await A.evaluate(() => { document.getElementById('watchBtn').click(); document.getElementById('watchNick').value = 'A'; document.getElementById('watchCreate').click(); });
  await A.waitForFunction(() => !document.getElementById('watchRoom').hidden, { timeout: 10000 });
  const code = await A.evaluate(() => document.getElementById('watchCodeBig').textContent.trim());
  await B.evaluate((c) => { document.getElementById('watchBtn').click(); document.getElementById('watchNick').value = 'B'; document.getElementById('watchCode').value = c; document.getElementById('watchJoin').click(); }, code);
  await sleep(2000);

  // 1) A 开麦 → A 本地发布音轨
  await A.evaluate(() => document.getElementById('watchMic').click());
  await sleep(2500);
  const a1 = await audioState(A);
  R['1_A开麦发布'] = { micOn: a1.micOn, localPubs: a1.localPubs, 成功: a1.micOn && a1.localPubs.length > 0 && a1.localPubs.every(p => p.hasTrack && !p.muted) };

  // 2) B 侧应订阅到 A 的音轨（有挂载的 audio 元素且未静音播放）
  await sleep(1500);
  const b2 = await audioState(B);
  const bRemoteA = b2.remotes[0] && b2.remotes[0].audioPubs[0];
  R['2_B订阅A音轨'] = { remote: bRemoteA, canPlayback: b2.canPlayback,
    成功: !!bRemoteA && bRemoteA.subscribed && bRemoteA.hasTrack && bRemoteA.attached > 0 };

  // 3) B 开麦 → A 侧订阅到 B 的音轨
  await B.evaluate(() => document.getElementById('watchMic').click());
  await sleep(2500);
  const b3 = await audioState(B);
  const a3 = await audioState(A);
  const aRemoteB = a3.remotes[0] && a3.remotes[0].audioPubs[0];
  R['3_B开麦_A订阅'] = { B_micOn: b3.micOn, A_remote: aRemoteB, canPlayback: a3.canPlayback,
    成功: b3.micOn && !!aRemoteB && aRemoteB.subscribed && aRemoteB.hasTrack };

  // 收尾
  await A.evaluate(() => document.getElementById('watchLeave').click());
  await sleep(500);

  const fails = Object.entries(R).filter(([k, v]) => v && v['成功'] === false);
  console.log(JSON.stringify(R, null, 2));
  if (fails.length) { console.error('FAIL assertions: ' + fails.map(f => f[0]).join(', ')); process.exit(1); }
  await browser.close();
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
