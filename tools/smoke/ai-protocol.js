#!/usr/bin/env node
/* AI 管家三类指令协议 + 切台真的落地（2026-12-12 新增）
 *
 * 为什么必须有这个文件：AI 管家的失败**不报错**。
 *   - 模型声称「已经切到 XX 台」而代码里根本没有切台指令 → 界面一片安静，用户以为切了；
 *   - <<PLAY>> 解析出来了但按钮没渲染 → 同上，只有一句「已切过去」；
 *   - 桥不回包 → 抽屉永远「思考中…」，aiBusy 卡死，之后每次发送都静默 return。
 * 这三种都是「看起来没事」，靠人眼盯不出来，只能靠断言把链路走一遍。
 *
 * 做法：用 addInitScript 在页面脚本**之前**塞一个假的原生桥
 *   （window.webkit.messageHandlers.iptv + window.__aiSupport = true），
 *   让 AI_SUPPORT 成立、setupAI 正常绑定；桥对 action==='ai' 回一段
 *   含三种指令块的固定回复。然后像用户那样点「切到 X」，
 *   断言 state.current 真的变了、抽屉真的关了、按钮真的禁复用了。
 *
 * 用法：node tools/smoke/ai-protocol.js http://127.0.0.1:39107
 */
const { chromium, executablePath } = require('./pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39107';
let fail = 0;
const ok = (cond, label, extra) => {
  if (!cond) fail++;
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' — ' + extra : ''));
};

(async () => {
  const browser = await chromium.launch({
    executablePath,
    headless: true, args: ['--no-first-run'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  // ⚠️ 必须在任何页面脚本之前：capOn 在启动时被 setupAI 查询一次。
  // 能力开关走 03-bridge 的 __kaitaiCaps（2026-12-13 起），不再需要伪造 window.__aiSupport；
  // 但**桥本身**仍要假一个 —— recCall 真的会去 call。（绑定时机可否重入是网页版那一轮的活。）
  await page.addInitScript(() => {
    window.__kaitaiCaps = { ai: true };
    window.__bridgeCalls = [];
    window.__stubContent = '';
    window.webkit = {
      messageHandlers: {
        iptv: {
          postMessage(req) {
            window.__bridgeCalls.push(req);
            // ai-models：抽屉打开时会静默刷一次模型下拉
            if (req.action === 'ai-models') return Promise.resolve({ models: ['stub-model'] });
            // ai：回一段「OpenAI 兼容」的原始响应体（前端自己 JSON.parse(r.text)）
            if (req.action === 'ai') {
              return Promise.resolve({
                text: JSON.stringify({
                  choices: [{ message: { role: 'assistant', content: window.__stubContent } }],
                }),
              });
            }
            return Promise.resolve({ ok: true });
          },
        },
      },
    };
    // AI 配置走 localStorage，读发生在发送时，但 set 要在文档建立后才有 Storage 可用
    try {
      localStorage.setItem('kaitai-ai-cfg',
        JSON.stringify({ url: 'http://stub.local/v1', key: 'k', model: 'stub-model' }));
      localStorage.removeItem('kaitai-ai-chat');   // 不留上一轮的会话，避免按钮数被污染
    } catch (e) {}
  });

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => document.querySelectorAll('#list .chan').length > 0,
    null, { timeout: 15000 });
  // 顶层 const（state 等）落在全局词法环境里，page.evaluate 的 eval 看不见 → <script> 桥接
  await page.addScriptTag({ content: 'window.__R = { state, normName };' });

  // ---------- 0. 假桥真的生效了（否则后面每条都是假绿） ----------
  const boot = await page.evaluate(() => {
    const R = window.__R;
    const list = R.state.aggregated;
    const curName = R.state.current ? R.state.current.name : '';
    // 目标台：随便挑一个不是当前正在看的（否则「切台成功」无法与初始状态区分）
    const target = list.find((c) => c.name !== curName) || list[0];
    const other = list.find((c) => c.name !== target.name) || target;
    window.__stubContent =
      '好的，这就切过去。\n' +
      '<<PLAY>>' + JSON.stringify({ channel: target.name }) + '<<END>>\n' +
      '要不要顺便录下来 / 约到明天：\n' +
      '<<BOOK>>' + JSON.stringify({
        channel: target.name, title: '测试节目', date: '2099-01-01',
        time: '20:00', durMin: 30, days: 'once',
      }) + '<<END>>\n' +
      '<<REC>>' + JSON.stringify({
        channel: other.name, title: '测试录制', url: 'http://stub.local/x.m3u8',
        startAt: Date.now() + 3600000, durMin: 30, time: '20:00',
      }) + '<<END>>';
    return {
      total: list.length,
      target: target.name,
      curName,
      aiBtnHidden: document.getElementById('aiBtn').hidden,
      bound: !!window.__aiBound,
    };
  });
  ok(boot.bound === true, 'setupAI 已绑定（__kaitaiCaps 打开 + 假桥）', 'window.__aiBound=' + boot.bound);
  ok(boot.aiBtnHidden === false, '控制条 AI 管家入口已露出', 'hidden=' + boot.aiBtnHidden);

  // ---------- 1. 发一句话，三种指令块都要变按钮 ----------
  if (boot.aiBtnHidden === false) await page.click('#aiBtn');
  else await page.evaluate(() => window.openAiDrawer());
  await page.waitForSelector('#aiScrim:not([hidden])', { timeout: 5000 });

  await page.fill('#aiInput', '切到 ' + boot.target);
  await page.click('#aiSend');
  await page.waitForSelector('.ai-rec-btn.play', { timeout: 15000 });

  const rendered = await page.evaluate(() => {
    const box = document.getElementById('aiMsgs');
    const last = [...box.querySelectorAll('.ai-msg.bot')].pop();
    const btns = [...box.querySelectorAll('.ai-rec-btn')];
    return {
      play: box.querySelectorAll('.ai-rec-btn.play').length,
      book: box.querySelectorAll('.ai-rec-btn.book').length,
      rec: box.querySelectorAll('.ai-rec-btn:not(.play):not(.book)').length,
      playLabel: (box.querySelector('.ai-rec-btn.play') || {}).textContent || '',
      leaked: /<<(PLAY|BOOK|REC)>>/.test(box.textContent),
      blankMsg: last ? last.textContent.trim().length === 0 : true,
      sendDisabled: document.getElementById('aiSend').disabled,
    };
  });
  ok(rendered.play === 1, '<<PLAY>> 渲染出「切到 X」按钮', 'play=' + rendered.play);
  ok(rendered.book === 1, '<<BOOK>> 仍渲染出预约按钮（没被 PLAY 解析挤掉）', 'book=' + rendered.book);
  ok(rendered.rec === 1, '<<REC>> 仍渲染出录制按钮', 'rec=' + rendered.rec);
  ok(rendered.playLabel.includes(boot.target), '按钮文案带上目标台名',
    JSON.stringify(rendered.playLabel.trim().slice(0, 40)));
  ok(rendered.leaked === false, '指令块没有漏成纯文本（plain 剥干净了）');
  ok(rendered.blankMsg === false, '指令块之外的话术仍然显示（不是空泡泡）');
  ok(rendered.sendDisabled === false, '本轮结束后发送键已解锁（aiBusy 复位）',
    'disabled=' + rendered.sendDisabled);

  // ---------- 2. 点「切到 X」：state.current 真的变了 ----------
  const before = await page.evaluate(() => (window.__R.state.current || {}).name || '');
  await page.click('.ai-rec-btn.play');
  const after = await page.waitForFunction(
    (want) => {
      const c = window.__R.state.current;
      return c && c.name === want ? c.name : false;
    },
    boot.target, { timeout: 5000 }).then((h) => h.jsonValue()).catch(() => '');
  ok(after === boot.target, '点切台按钮后 state.current 变成目标台',
    `${before || '(空)'} → ${after || '(没变)'}`);

  // ---------- 3. 切台顺手收起抽屉 + 按钮变已执行态 ----------
  const settled = await page.evaluate(() => ({
    scrimHidden: document.getElementById('aiScrim').hidden,
    label: (document.querySelector('.ai-rec-btn.play') || {}).textContent || '',
    disabled: (document.querySelector('.ai-rec-btn.play') || {}).disabled,
  }));
  ok(settled.scrimHidden === true, '切台后 AI 抽屉自动收起（hideAllDrawers）',
    'hidden=' + settled.scrimHidden);
  ok(/已切到/.test(settled.label), '按钮变成「已切到 X」终态', JSON.stringify(settled.label.trim().slice(0, 30)));
  ok(settled.disabled === true, '已执行过的切台按钮禁用（防重复点）');

  // ---------- 4. prompt 里确实有第三类能力（防「模型说有、代码没有」复发） ----------
  const prompt = await page.evaluate(() => {
    const call = [...window.__bridgeCalls].reverse().find((c) => c.action === 'ai');
    const sys = call && call.payload && call.payload.messages && call.payload.messages[0];
    return sys && sys.content ? sys.content : '';
  });
  ok(/<<PLAY>>/.test(prompt), 'system prompt 声明了 <<PLAY>> 指令格式');
  ok(/三种任务能力/.test(prompt), '能力说明已从「两种」改为「三种」');
  ok(/只有真的输出了.*指令块/.test(prompt), 'prompt 有「没输出指令就不许声称已执行」的硬约束');
  // 上下文选台：新策略会带上总台数与实际给出台数，两句都在说明 buildAIContext 走的是打分版
  const m = prompt.match(/本清单共 (\d+) 个频道[^\n]*?相关的 (\d+) 个/);
  ok(!!m, '上下文改用「相关性选台」口径（带总数与给出台数）',
    m ? `${m[1]} 个中给 ${m[2]} 个` : '未匹配到口径说明');
  // 台账小于 30 个台的清单上这条没有意义（旧口径也能全给），只在真超限时才要求超限
  ok(!m || Number(m[1]) <= 30 || Number(m[2]) > 30, '给模型的台数不再是写死的 30 上限',
    m ? `清单 ${m[1]} 个中给 ${m[2]} 个` : '—');

  ok(errors.length === 0, 'pageerror 为 0', errors.length || '0');
  await browser.close();
  console.log(fail ? 'AI-PROTOCOL: FAIL' : 'AI-PROTOCOL: OK');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('AI-PROTOCOL: FAIL', e); process.exit(1); });
