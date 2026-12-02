// 双端并发对接测试：A=房主(页面1) B=成员(页面2)，全链路验证
const { chromium } = require('./pw-launch.js');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-first-run', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const ctxA = await browser.newContext(); const ctxB = await browser.newContext();
  const A = await ctxA.newPage(); const B = await ctxB.newPage();
  const dump = (p) => p.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    const txt = (id) => { const e = $(id); return e ? e.textContent.trim().slice(0, 120) : null; };
    return {
      roomUI: !($('watchRoom')||{}).hidden,
      code: txt('watchCodeBig'), members: Array.from(document.querySelectorAll('.watch-member')).map(e=>e.textContent.trim()),
      chat: Array.from(document.querySelectorAll('.watch-chat-line')).map(e=>e.textContent.trim()).slice(-4),
      mic: txt('watchMic'), now: txt('now'), hint: txt('watchHint'),
      lobbyBack: ($('watchLobby')||{}).hidden === false,
    };
  });
  const R = {};
  await A.goto('http://127.0.0.1:39107', { waitUntil: 'domcontentloaded' });
  await B.goto('http://127.0.0.1:39107', { waitUntil: 'domcontentloaded' });
  await sleep(1500);

  // 1) A 建房
  await A.evaluate(() => { document.getElementById('watchBtn').click(); document.getElementById('watchNick').value='房主A'; document.getElementById('watchCreate').click(); });
  await A.waitForFunction(() => document.getElementById('watchRoom') && !document.getElementById('watchRoom').hidden, { timeout: 10000 }).catch(()=>{});
  const code = await A.evaluate(() => document.getElementById('watchCodeBig').textContent.trim());
  R['1_建房'] = { code, A_members: (await dump(A)).members };
  if (!/^[A-Z0-9]{6}$/.test(code)) { console.log(JSON.stringify(R)); throw new Error('建房失败'); }

  // 2) B 加入
  await B.evaluate((c) => { document.getElementById('watchBtn').click(); document.getElementById('watchNick').value='成员B'; document.getElementById('watchCode').value=c; document.getElementById('watchJoin').click(); }, code);
  await B.waitForFunction(() => document.getElementById('watchRoom') && !document.getElementById('watchRoom').hidden, { timeout: 10000 }).catch(()=>{});
  await sleep(800);
  R['2_加入'] = { B_members: (await dump(B)).members, A_members_after_B: (await dump(A)).members };

  // 3) B 发聊天 → A 应收到
  await B.evaluate(() => { document.getElementById('watchMsg').value='你好房主，我是B'; document.getElementById('watchSend').click(); });
  await sleep(700);
  R['3_B聊天'] = { A_chat: (await dump(A)).chat, B_chat: (await dump(B)).chat };

  // 4) A 发聊天 → B 应收到
  await A.evaluate(() => { document.getElementById('watchMsg').value='收到B！'; document.getElementById('watchSend').click(); });
  await sleep(700);
  R['4_A聊天'] = { B_chat: (await dump(B)).chat };

  // 5) A 切台（点频道列表第一个频道）→ B 应跟随
  await A.evaluate(() => { const c = document.querySelector('.chan'); if (c) c.click(); });
  await sleep(2000);
  const dA = await dump(A), dB = await dump(B);
  R['5_切台跟随'] = { A_now: dA.now, B_now: dB.now, B_hint: dB.hint, 跟随成功: dA.now === dB.now && dB.now !== '未播放' };

  // 6) A 离开 → B 应回 lobby（断连重置）
  await A.evaluate(() => document.getElementById('watchLeave').click());
  await sleep(1000);
  R['6_A离开'] = { A_lobbyBack: (await dump(A)).lobbyBack, B_lobbyBack: (await dump(B)).lobbyBack, B_code: (await dump(B)).code };

  console.log(JSON.stringify(R, null, 2));
  await browser.close();
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
