'use strict';
/* ---------- 播放源管理（设置 → 播放源） ----------
 *
 * 内置源来自 sources.json，只能启用/停用（文件随包发布、装完就是只读）；
 * 自定义源可增删，元数据存 playlists/sources-local.json，清单内容存 playlists/custom-<id>.m3u。
 *
 * 注意：这里不能用 confirm()。macOS 侧没有实现 WKUIDelegate 的 runJavaScriptConfirmPanel，
 * 未实现的 JS 弹窗在 WKWebView 里直接静默返回 false——删源按钮会「点了没反应」。
 * 所以删除做成两次点击确认（第一次变成「确认删除」，3 秒后自己收回）。
 */

// 内置源的启用开关覆盖值。sources.json 不能改，用户的改动只能存本地
let builtinEnabled = {};

function makeSourceId() {
  return 'c-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/* 统一取清单文本：App 走原生桥（ATS 放行、无跨域限制），网页/PWA 只能 fetch */
async function fetchPlaylistText(url) {
  if (nativeBridge) {
    const dl = await nativeBridge.postMessage({ action: 'download', urls: [url] });
    const t = dl && dl.texts && dl.texts[url];
    if (t) return t;
    const err = (dl && dl.errors && dl.errors[url]) || '没有返回内容';
    throw new Error(err);
  }
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return await res.text();
}

/* 源变更后统一走这里：聚合缓存作废 → 重算 → 分类行/频道列表/源列表一起重画 */
function refreshAfterSourceChange() {
  aggLoaded = false;
  return loadAllSources().then(() => {
    renderGroups();
    renderList();
    renderSourceList();
  });
}

async function toggleSource(s) {
  s.enabled = s.enabled === false;   // 取反
  if (s.builtin) builtinEnabled[s.id] = s.enabled;   // 内置源只能记覆盖值（sources.json 只读）
  await saveLocalSources(state.sources.filter((x) => !x.builtin));
  await refreshAfterSourceChange();
}

/* 下载并落盘一个源的清单，返回频道数。添加和编辑共用这一条路径 */
async function writePlaylist(source, url) {
  const raw = await fetchPlaylistText(url);
  const channels = parseM3U(raw);
  if (!channels.length) throw new Error('这个链接解析不出频道，确认给的是 m3u / m3u8 清单');

  // 添加/编辑时不逐个实测：一个源几十上百条，<video> 试播要几分钟。
  // 原文先落盘，用户想筛掉死链可以点「设置 → 更新播放源」，那条链路会做实测。
  if (nativeBridge) {
    await nativeBridge.postMessage({ action: 'save', file: source.file, content: raw });
  } else {
    const ov = readPlaylistOverrides();
    ov[source.id] = raw;
    try { localStorage.setItem(PLAYLIST_OVERRIDES_KEY, JSON.stringify(ov)); } catch (e) {}
  }
  return channels.length;
}

async function addCustomSource(name, url) {
  const id = makeSourceId();
  const source = {
    id, name, type: 'custom', builtin: false, enabled: true,
    file: 'playlists/custom-' + id + '.m3u', url, addedAt: Date.now()
  };
  const count = await writePlaylist(source, url);
  source.channelCount = count;
  state.sources.push(source);
  await saveLocalSources(state.sources.filter((x) => !x.builtin));
  await refreshAfterSourceChange();
  return count;
}

/* 编辑自定义源：改名、换链接。链接变了就重新下载清单，没变只改元数据 */
async function updateCustomSource(source, name, url) {
  const urlChanged = url !== source.url;
  let count = source.channelCount;
  if (urlChanged) {
    count = await writePlaylist(source, url);
    // 网页版的旧覆盖快照按 id 存，直接覆盖即可；App 侧是同一个文件名，覆盖写
  }
  source.name = name;
  source.url = url;
  source.channelCount = count;
  await saveLocalSources(state.sources.filter((x) => !x.builtin));
  await refreshAfterSourceChange();
  return { count, urlChanged };
}

async function removeCustomSource(s) {
  state.sources = state.sources.filter((x) => x.id !== s.id);
  const ov = readPlaylistOverrides();
  if (ov[s.id]) { delete ov[s.id]; try { localStorage.setItem(PLAYLIST_OVERRIDES_KEY, JSON.stringify(ov)); } catch (e) {} }
  await saveLocalSources(state.sources.filter((x) => !x.builtin));
  await refreshAfterSourceChange();
  // 清单文件不删：App 侧没有 delete 通道，playlists/custom-*.m3u 留着也占不了多少空间，
  // 而且同名重加还能直接复用
  toast('已删除源「' + s.name + '」');
}

/* 画「设置 → 播放源」的源列表 */
function renderSourceList() {
  const box = $('srcList');
  if (!box) return;
  box.innerHTML = '';

  if (!state.sources.length) {
    const empty = document.createElement('div');
    empty.className = 'src-empty';
    empty.textContent = '还没有任何源。点下面添加一个自定义源，或在 sources.json 里补内置源。';
    box.appendChild(empty);
    return;
  }

  state.sources.forEach((s) => {
    const row = document.createElement('div');
    row.className = 'src-item' + (s.enabled === false ? ' off' : '');

    const main = document.createElement('div');
    main.className = 'src-main';

    const nm = document.createElement('div');
    nm.className = 'src-name';
    nm.appendChild(document.createTextNode(s.name || s.id));
    const tag = document.createElement('span');
    tag.className = 'src-tag' + (s.builtin ? '' : ' custom');
    tag.textContent = s.builtin ? '内置' : '自定义';
    nm.appendChild(tag);
    if (s.default) {
      const d = document.createElement('span');
      d.className = 'src-tag def';
      d.textContent = '默认线路';
      nm.appendChild(d);
    }

    const meta = document.createElement('div');
    meta.className = 'src-meta';
    if (s.enabled === false) {
      meta.textContent = '已停用 · 重新打开后参与聚合';
    } else {
      const n = s.channelCount ? s.channelCount + ' 个频道' : '待加载';
      meta.textContent = n + (s.url ? ' · 支持一键更新' : ' · 仅本地文件');
    }
    main.append(nm, meta);

    const ops = document.createElement('div');
    ops.className = 'src-ops';

    const sw = document.createElement('button');
    sw.className = 'switch';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', String(s.enabled !== false));
    sw.title = s.enabled === false ? '启用这个源' : '停用这个源';
    sw.appendChild(document.createElement('span'));
    sw.addEventListener('click', () => {
      sw.disabled = true;
      toggleSource(s).catch(() => { sw.disabled = false; });
    });
    ops.appendChild(sw);

    if (!s.builtin) {
      const ops2 = document.createElement('div');
      ops2.className = 'src-ops';

      // 编辑：改名 / 换链接。走同一个表单，回填当前值
      const edit = document.createElement('button');
      edit.className = 'src-edit';
      edit.type = 'button';
      edit.textContent = '编辑';
      edit.title = '编辑「' + s.name + '」的名称或链接';
      edit.addEventListener('click', () => {
        if (typeof window.__editSource === 'function') window.__editSource(s);
      });
      ops2.appendChild(edit);

      const del = document.createElement('button');
      del.className = 'src-del';
      del.type = 'button';
      const label = () => { del.textContent = '✕'; del.classList.remove('armed'); del.title = '删除这个源'; };
      label();
      del.addEventListener('click', () => {
        if (!del.classList.contains('armed')) {
          // 第一次点：进入待确认态，3 秒内再点一次才真删
          del.classList.add('armed');
          del.textContent = '确认删除';
          del.title = '再点一次删除「' + s.name + '」';
          clearTimeout(del._t);
          del._t = setTimeout(label, 3000);
          return;
        }
        clearTimeout(del._t);
        del.disabled = true;
        removeCustomSource(s).catch(() => { del.disabled = false; label(); });
      });
      ops2.appendChild(del);
      ops.appendChild(ops2);
    }

    row.append(main, ops);
    box.appendChild(row);
  });
}

function bindSourceManager(syncers) {
  const form = $('srcForm');
  const msg = $('srcMsg');
  const nameEl = $('srcName');
  const urlEl = $('srcUrl');
  const submit = $('srcSubmit');
  const toggle = $('srcAddToggle');
  if (!form || !toggle || !submit) return;

  // 编辑态：正在改哪个源。null = 新增模式
  let editing = null;

  const setFormOpen = (open, source) => {
    form.hidden = !open;
    editing = open ? (source || null) : null;
    toggle.textContent = open ? '收起' : '＋ 添加自定义源';
    if (open) {
      msg.textContent = '';
      nameEl.value = source ? source.name : '';
      urlEl.value = source ? source.url : '';
      submit.textContent = source ? '保存' : '添加';
      nameEl.focus();
    } else {
      nameEl.value = '';
      urlEl.value = '';
      submit.textContent = '添加';
    }
  };
  toggle.addEventListener('click', () => setFormOpen(form.hidden));
  $('srcCancel').addEventListener('click', () => setFormOpen(false));
  // 行内的 ✎ 也走这个表单；渲染层通过 window.__editSource 触发
  window.__editSource = (source) => setFormOpen(true, source);

  submit.addEventListener('click', async () => {
    const name = nameEl.value.trim();
    const url = urlEl.value.trim();
    if (!name) { msg.textContent = '先给这个源起个名字'; nameEl.focus(); return; }
    if (!/^https?:\/\//i.test(url)) { msg.textContent = '链接要以 http:// 或 https:// 开头'; urlEl.focus(); return; }
    // 查重时排除自己：编辑不改链接是合法操作
    if (state.sources.some((s) => s !== editing && s.url === url)) {
      msg.textContent = '这个链接已经加过了';
      return;
    }

    submit.disabled = true;
    msg.textContent = editing && url !== editing.url ? '重新下载清单…' : '下载清单…';
    try {
      if (editing) {
        const { count, urlChanged } = await updateCustomSource(editing, name, url);
        setFormOpen(false);
        toast(urlChanged
          ? '已更新源「' + name + '」：' + count + ' 个频道'
          : '已改名「' + name + '」');
      } else {
        const n = await addCustomSource(name, url);
        setFormOpen(false);
        toast('已添加源「' + name + '」：' + n + ' 个频道');
      }
    } catch (e) {
      // 网页/PWA 最常见的失败是跨域（源站不给 Access-Control-Allow-Origin），
      // 这里把话说清楚，免得以为是链接写错了
      const text = String((e && e.message) || e);
      msg.textContent = (editing ? '保存失败：' : '添加失败：') + text +
        (/Failed to fetch|NetworkError|跨域/i.test(text) ? '（源站不允许跨域，App 内添加不受此限制）' : '');
    }
    submit.disabled = false;
  });

  renderSourceList();
  if (syncers) syncers.push(renderSourceList);
}


/* 恢复上次频道：记住 源 + 频道URL，启动后静默重放 */
function rememberChannel() {
  if (!state.current || !state.activeSource) return;
  try {
    localStorage.setItem('kaitai-last', JSON.stringify({
      src: state.activeSource.id, url: state.current.url,
    }));
  } catch (e) {}
}

async function restoreLastChannel() {
  if (!settings.resume) return false;
  let last = null;
  try { last = JSON.parse(localStorage.getItem('kaitai-last') || 'null'); } catch (e) {}
  if (!last || !last.url) return false;

  // 频道视图：直接在聚合表里找这条直链，播放
  // 在聚合表里按直链找回上次播放的频道
  if (!aggLoaded) await loadAllSources();
  for (const a of state.aggregated) {
    const it = a.items.find((x) => x.ch.url === last.url);
    if (it) {
      playChannel(it.ch, it.src);
      return true;
    }
  }
  return false;
}

/* 一键更新源：只有 app 内、且至少一个源带远程地址时才出现
 *
 * 分工：原生负责下载列表 + 写文件；探活放在这里用 <video> 实测。
 * 原因：App 自己发的 http:// 请求会被 ATS 拦（-1022），而 WebKit 加载 http 媒体流是放行的；
 * 且 video 反映的是真实解码能力，比 HTTP 探活准（FLV 能返回 200 但播不了）。
 */
function setupUpdateButton() {
  const st = $('updStatus');
  // 自建源现在也带 url（服务端精选清单），一并纳入更新范围——原先按 local 排除，
  // 导致「服务端补了 CCTV-5/6，App 里永远看不到」，这是 11-24 那次事故的根因
  // 停用的源不参与：用户点「更新源」是刷新正在用的清单，没必要把 667 条的全量源也拉一遍
  const remote = enabledSources().filter((s) => s.url);

  const run = async (ev) => {
    const btnEl = ev && ev.currentTarget;
    if (btnEl) btnEl.disabled = true;
    if (!remote.length) { st.textContent = '没有可更新的远程源'; if (btnEl) btnEl.disabled = false; return; }
    const started = Date.now();
    try {
      await (nativeBridge ? runUpdate(remote, st) : runUpdateWeb(remote, st));
      st.textContent += ' · 用时 ' + Math.round((Date.now() - started) / 1000) + ' 秒';
      // 清单文件被覆盖了，聚合结果整份作废——原先走 selectSource 只重读当前源，
      // 而列表早就不看 state.channels 了，结果是「更新成功但界面还是旧频道」
      await refreshAfterSourceChange();
    } catch (e) {
      st.textContent = '更新失败：' + ((e && e.message) || e);
    }
    if (btnEl) btnEl.disabled = false;
  };

  // macOS App：设置面板触发用的隐藏按钮（原生桥 download/save 链路）
  const btn = $('update');
  if (nativeBridge && remote.length) btn.addEventListener('click', run);

  // 三端可见按钮（侧边栏底部，齿轮旁）：App 走原生桥，网页/PWA 走前端管线
  $('updSourcesBtn').addEventListener('click', run);
}

/* 内置源远程更新失败时的回落计数（2026-12-01）：
 * 读随包清单（App 内即包内文件，经本地静态服务下发），解析出频道数；
 * 非内置源或清单不可读返回 0，调用方继续走失败文案 */
async function builtinFallbackCount(src) {
  if (!src || !src.builtin || !src.file) return 0;
  try {
    const res = await fetch('./' + src.file, { cache: 'no-store' });
    if (!res.ok) return 0;
    return parseM3U(await res.text()).length;
  } catch (e) { return 0; }
}

async function runUpdate(remote, st) {
  st.textContent = '下载列表…';
  const dl = await nativeBridge.postMessage({
    action: 'download',
    urls: remote.map((s) => s.url)
  });
  const texts = (dl && dl.texts) || {};
  const errs = (dl && dl.errors) || {};

  const parts = [];
  for (const src of remote) {
    const raw = texts[src.url];
    if (!raw) {
      // 内置源兜底（2026-12-01）：远程清单还没上线/下载失败时回落随包清单，
      // 不落盘（内容与包内一致，写了也是白写），别让按钮报吓人的 404
      const n = await builtinFallbackCount(src);
      if (n) { parts.push(src.name + ' ' + n + ' 条（随包清单，远程暂未上线）'); continue; }
      parts.push(src.name + ' 失败：' + (errs[src.url] || '没有内容'));
      continue;
    }
    const channels = parseM3U(raw);
    if (!channels.length) {
      parts.push(src.name + ' 失败：解析不出频道');
      continue;
    }

    // trusted 源（服务端已逐条抓帧验过）直接采用原文，跳过客户端实测：
    // 组播 http 源在 WebKit 里首帧慢，7 秒超时会误杀好链路
    let m3u = raw;
    if (!src.trusted) {
      const kept = await probeChannels(channels, (done, total) => {
        st.textContent =
          '正在实测 ' + src.name + '：' + done + '/' + total + '（点开就能播的才留下）';
      });
      m3u = buildM3U(kept, src.name);
      parts.push(src.name + ' ' + channels.length + ' → ' + kept.length + ' 条');
    } else {
      parts.push(src.name + ' ' + channels.length + ' 条（服务端已验，跳过实测）');
    }

    await nativeBridge.postMessage({ action: 'save', file: src.file, content: m3u });
  }
  st.textContent = parts.join('｜');
}

/* ---------- 启动静默同步：服务端精选源（self）----------
 *
 * 背景（2026-11-24）：服务端补了 CCTV-5/5+/6，但 App 内置清单是打包快照，
 * 用户在 App 里点「更新源」也拉不到自建源（当时没有 url、被 local 过滤掉），
 * 结果「源更新了，界面看不到」。现在自建源带 url + sync，启动时静默比对
 * 服务端清单，内容不一致就落盘重绘，不再依赖重新打包。
 */
async function syncTrustedSources() {
  if (!nativeBridge) return false;
  const targets = enabledSources().filter((s) => s.sync && s.url && s.trusted);
  if (!targets.length) return false;

  let changed = 0;
  let lastCount = 0;
  let lastName = '';
  for (const src of targets) {
    try {
      const cur = await fetch('./' + src.file, { cache: 'no-store' })
        .then((r) => (r.ok ? r.text() : ''))
        .catch(() => '');
      const dl = await nativeBridge.postMessage({ action: 'download', urls: [src.url] });
      const raw = dl && dl.texts && dl.texts[src.url];
      if (!raw) continue;
      if (samePlaylist(cur, raw)) continue;
      await nativeBridge.postMessage({ action: 'save', file: src.file, content: raw });
      changed += 1;
      lastCount = parseM3U(raw).length;
      lastName = src.name;
    } catch (e) {
      /* 静默失败：没网/服务端异常都不能影响启动 */
    }
  }
  if (!changed) return false;

  toast(lastName + '源已同步最新清单：' + lastCount + ' 条');
  aggLoaded = false;
  await loadAllSources();
  renderGroups();
  renderList();
  return true;
}

/* 两份 m3u 的「频道集合」是否一致（忽略注释行、顺序、时间戳） */
function samePlaylist(a, b) {
  const key = (text) =>
    parseM3U(text)
      .map((c) => c.name + '|' + c.url)
      .sort()
      .join('\n');
  return key(a) === key(b);
}

/* 轻提示：右下角浮出，4 秒淡出 */
function toast(text) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('on'), 4000);
}

/* ---------- 网页/PWA 的更新源：无原生桥，fetch + <video> 实测 + 存 localStorage ---------- */
/* 保存的列表按设备隔离（本机浏览器专用），加载时覆盖服务器上的 playlists 文件 */

/* v2：换源后旧覆盖快照不再复用，强制以部署清单为准（旧 key 数据留作回滚存档） */
const PLAYLIST_OVERRIDES_KEY = 'kaitai-playlist-overrides-v2';

function readPlaylistOverrides() {
  try { return JSON.parse(localStorage.getItem(PLAYLIST_OVERRIDES_KEY) || '{}'); }
  catch (e) { return {}; }
}

async function runUpdateWeb(remote, st) {
  const overrides = readPlaylistOverrides();
  const parts = [];
  for (const src of remote) {
    st.textContent = '下载 ' + src.name + '…';
    let raw = '';
    let errMsg = '';
    try {
      const res = await fetch(src.url, { cache: 'no-store' });
      raw = res.ok ? await res.text() : '';
      if (!raw) errMsg = 'HTTP ' + res.status;
    } catch (e) {
      errMsg = '下载被拒（跨域/网络）';
    }
    // 内置源兜底（2026-12-01）：远程未上线时回落随包清单，不写 override
    if (!raw && errMsg) {
      const n = await builtinFallbackCount(src);
      if (n) { parts.push(src.name + ' ' + n + ' 条（随包清单，远程暂未上线）'); continue; }
    }
    if (!raw) { parts.push(src.name + ' 失败：' + errMsg); continue; }

    const channels = parseM3U(raw);
    if (!channels.length) {
      parts.push(src.name + ' 失败：解析不出频道');
      continue;
    }

    if (src.trusted) {
      overrides[src.id] = raw;
      parts.push(src.name + ' ' + channels.length + ' 条（服务端已验，跳过实测）');
    } else {
      const kept = await probeChannels(channels, (done, total) => {
        st.textContent =
          '正在实测 ' + src.name + '：' + done + '/' + total + '（点开就能播的才留下）';
      });
      overrides[src.id] = buildM3U(kept, src.name);
      parts.push(src.name + ' ' + channels.length + ' → ' + kept.length + ' 条');
    }
    try {
      localStorage.setItem(PLAYLIST_OVERRIDES_KEY, JSON.stringify(overrides));
    } catch (e) {
      throw new Error('本地存储空间不足，无法保存更新结果');
    }
  }
  st.textContent = parts.join('｜');
}

/* 在真实播放器里逐个试播，返回能出画面的频道 */
function probeChannels(channels, onProgress) {
  const CONC = 8;
  const TMO = 7000;
  return new Promise((resolve) => {
    const kept = [];
    let next = 0;
    let live = 0;
    let done = 0;

    const pump = () => {
      while (live < CONC && next < channels.length) {
        const ch = channels[next++];
        live += 1;
        probeOne(ch, TMO).then((ok) => {
          if (ok) kept.push(ch);
          live -= 1;
          done += 1;
          if (onProgress) onProgress(done, channels.length);
          if (done === channels.length) resolve(kept);
          else pump();
        });
      }
    };
    pump();
  });
}

function probeOne(ch, timeout) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    let fin = false;
    const finish = (ok) => {
      if (fin) return;
      fin = true;
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
      } catch (e) {}
      resolve(ok);
    };
    v.addEventListener('playing', () => finish(v.videoWidth > 0));
    v.addEventListener('loadeddata', () => {
      if (v.videoWidth > 0) finish(true);
    });
    v.addEventListener('error', () => finish(false));
    setTimeout(() => finish(v.videoWidth > 0), timeout);
    v.src = ch.url;
    v.load();
    v.play().catch(() => {});
  });
}

/* 把频道数组还原成 m3u，保留台标和分组 */
function buildM3U(channels, sourceName) {
  const seen = new Set();
  const lines = ['#EXTM3U'];
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  lines.push('# updated ' + stamp + ' · ' + sourceName + ' · 实测可播 ' + channels.length + ' 条');
  for (const c of channels) {
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    const attrs = ['tvg-name="' + (c.name || '') + '"'];
    if (c.logo) attrs.push('tvg-logo="' + c.logo + '"');
    if (c.group) attrs.push('group-title="' + c.group + '"');
    lines.push('#EXTINF:-1 ' + attrs.join(' ') + ',' + (c.name || ''));
    lines.push(c.url);
  }
  return lines.join('\n') + '\n';
}

/* 探测本机装了哪个外部播放器，有才显示按钮，并把名字写进文案 */
async function setupExternalButton() {
  const btn = $('player');
  externalPlayers = await probePlayers();
  if (!externalPlayers.length) {
    btn.hidden = true;
    return;
  }
  btn.hidden = false;
  btn.disabled = true;
  btn.textContent = '用 ' + externalPlayers[0] + ' 打开';
  btn.title =
    '检测到：' + externalPlayers.join(' / ') + '。点一下把这个直链交给它播放，流量走你本机。';

  btn.addEventListener('click', async () => {
    const ch = state.current;
    if (!ch) return;
    btn.disabled = true;
    const used = await openInExternal(ch.url);
    btn.disabled = false;
    if (used) {
      setOverlay('已交给 ' + used, '播放器已在新窗口起播，本窗口可以留着或关掉。', false);
    } else {
      setOverlay(
        '没有可用的外部播放器',
        '装一个 IINA 或 VLC（brew install --cask iina），装好后重开本 app 即可。',
        true
      );
    }
  });
}


/* ---------- 载入播放列表 ---------- */
/* 原先这里有一个 selectSource(src)：按源单独读清单、单独渲染分组。
 * 2026-11-30 播放源视图移除后，侧边栏只走跨源聚合（loadAllSources + renderGroups），
 * 这个函数的产物 state.channels / state.groups 已经没人读了 —— 保留它只会让
 * 「更新源之后界面不刷新」这类 bug 反复出现，故删除。 */

/* 分类行顺序（2026-12-01 需求）：
 *   ① 自定义源贡献的分类，按源顺序/出现顺序原样靠前 —— 用户自己定的分类优先
 *   ② 央视频：固定在自定义分类之后，组内频道按 CCTV 台号 1→17
 *   ③ 其余分类按「热度」＝该分类下的频道条数降序（条数相同保持出现顺序）
 *   「全部频道」由 renderGroups 固定放最末。
 * 注意 cat 名可能同时被自定义源和内置源产出（比如两边都有「卫视」），
 * 只要有一个自定义源用了它，就按自定义分类处理。 */
function categoryOrder() {
  const cats = [];
  const count = new Map();
  state.aggregated.forEach((a) => {
    if (cats.indexOf(a.cat) < 0) cats.push(a.cat);
    count.set(a.cat, (count.get(a.cat) || 0) + 1);
  });
  const custom = cats.filter((c) => state.customCats.has(c));
  const rest = cats.filter((c) => !state.customCats.has(c) && c !== CNY_CAT);
  rest.sort((a, b) => (count.get(b) || 0) - (count.get(a) || 0));
  const out = custom.slice();
  if (cats.indexOf(CNY_CAT) >= 0 && !state.customCats.has(CNY_CAT)) out.push(CNY_CAT);
  return out.concat(rest);
}

/* 侧边栏第二区：分类行（收藏 / 最近观看 / 上游分组 / 全部） */
function renderGroups() {
  const box = $('groups');
  box.innerHTML = '';

  const mk = (label, val, n) => {
    const b = document.createElement('button');
    b.className = 'gitem' + (state.activeCat === val ? ' on' : '');
    b.innerHTML =
      '<span class="gname">' + escapeHtml(label) + '</span>' +
      '<span class="gn">' + n + '</span>';
    b.addEventListener('click', () => {
      state.activeCat = val;
      box.querySelectorAll('.gitem').forEach((x) => x.classList.toggle('on', x === b));
      renderList();
    });
    box.appendChild(b);
  };

  mk(FAV_CAT, FAV_CAT, state.favs.length);
  // 「只看收藏」开着时，分类行数字要跟着过滤 —— 否则出现「写着最近观看 13、
  // 点进去只有 3 条」的矛盾（2026-11-30 用户反馈的正是这个）
  const favOnly = !!settings.favOnly;
  const nOf = (list) => list.filter((a) => !favOnly || isFav(a.cat, a.name)).length;
  mk(HIS_CAT, HIS_CAT, nOf(historyRows()));

  const order = categoryOrder();
  // 一次算出所有分类的「按当前过滤口径可见的条数」，选中态兜底和画行都用这一份
  const counts = new Map();
  order.forEach((c) => counts.set(c, nOf(state.aggregated.filter((a) => a.cat === c))));

  // 当前分类不可见就跳到第一个还有内容的分类。两种情况会踩到：
  // ① 源被删/停用，分类整个没了；②「只看收藏」开着，把这分类过滤成 0 条。
  // 不跳的话界面会出现「分类行里找不到选中项、列表又是空的」，用户看不出为什么。
  const isRealCat = state.activeCat && state.activeCat !== FAV_CAT && state.activeCat !== HIS_CAT;
  if (isRealCat && !(counts.get(state.activeCat) > 0)) {
    state.activeCat = order.find((c) => counts.get(c) > 0) || '';
  }

  order.forEach((c) => {
    const n = counts.get(c) || 0;
    if (n > 0) mk(c, c, n);
  });
  mk('全部频道', '', nOf(state.aggregated));
}

/* 列表渲染统一入口：播放源视图已移除（2026-11-30），只走跨源聚合的频道列表 */
function renderList() {
  return renderChannelList();
}

/* 频道视图：跨源聚合列表。点行直接播（默认源优先），换源走信息条上的线路按钮 */
/* 最近观看 → 当前聚合条目的映射（列表渲染与分类计数共用，口径必须一致）。
 * 历史里存的是「当时那个台的 cat + name + url」，清单更新后分组可能改名、频道可能下架，
 * 严格按 cat+name 匹配会大面积落空（表现为点进「最近观看」空空荡荡）。三级匹配，
 * 最后兜底用历史自身造一行 —— 保证「看过的一定还看得见」。（2026-11-30 修） */
function historyRows() {
  const seen = new Set();
  const out = [];
  state.history.forEach((h) => {
    let a = state.aggregated.find((x) => x.cat === h.cat && x.name === h.name);
    if (!a) a = state.aggregated.find((x) => normName(x.name) === normName(h.name));
    if (!a) a = state.aggregated.find((x) => x.items.some((it) => it.ch.url === h.url));
    if (a) {
      const k = a.cat + '|' + a.name;
      if (seen.has(k)) return;
      seen.add(k);
      out.push(a);
      return;
    }
    const k = 'h|' + h.cat + '|' + h.name;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({
      name: h.name, cat: h.cat || '', logo: '', fallbackLogo: '', fromHistory: true,
      items: [{ src: { id: 'history', name: '历史' },
                ch: { name: h.name, url: h.url, group: h.cat || '', logo: '' } }]
    });
  });
  return out;
}

function renderChannelList() {
  const q = $('q').value.trim().toLowerCase();
  const cat = state.activeCat;
  let rows;
  if (cat === HIS_CAT) {
    rows = historyRows();
    if (q) rows = rows.filter((a) => a.name.toLowerCase().includes(q));
  } else {
    rows = state.aggregated.filter((a) => {
      if (cat === FAV_CAT ? !isFav(a.cat, a.name) : (cat && a.cat !== cat)) return false;
      if (q && !a.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  // 「只看收藏」：在分类/搜索的基础结果上再收敛一层（收藏分组本身已是收藏，不用再过滤）
  if (settings.favOnly && cat !== FAV_CAT) {
    rows = rows.filter((a) => isFav(a.cat, a.name));
  }

  // 「频道按名称排序」（设置开关，2026-12-01）：默认保持清单原始顺序
  if (settings.nameSort) {
    rows = [...rows].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  }

  // 节目搜索（2026-12-01）：频道名没命中的频道，再按节目单搜节目名。
  // 口径：正在播 + 之后开播的节目（stop > now），取每个频道最近一条命中；
  // 频道名命中的排前面，节目命中的追加在后，meta 行显示「HH:MM 节目名」。
  let progHits = [];
  if (q && state.epg) {
    const nameHit = new Set(rows.map((a) => a.cat + '|' + a.name));
    const pool = state.aggregated.filter((a) => {
      if (cat === FAV_CAT ? !isFav(a.cat, a.name) : (cat && a.cat !== cat)) return false;
      if (settings.favOnly && cat !== FAV_CAT && !isFav(a.cat, a.name)) return false;
      return !nameHit.has(a.cat + '|' + a.name);
    });
    const nowTs = Date.now();
    for (const a of pool) {
      const pick = pickDefaultItem(a);
      const key = epgKey(pick.ch.tvgId, pick.ch.name || a.name);
      const plist = state.epg.map.get(key) || state.epg.map.get(normName(a.name)) || [];
      const hit = plist.find((p) => p.stop > nowTs && p.title.toLowerCase().includes(q));
      if (hit) progHits.push({ a, hit });
      if (progHits.length >= 50) break;   // 上限：防止全网同名节目刷屏
    }
  }

  const box = $('list');
  const frag = document.createDocumentFragment();
  state.visibleRows = [];

  // 行构建：频道名命中与节目命中共用（metaOverride = 节目搜索时显示命中的节目信息）
  const buildRow = (a, metaOverride) => {
    const pick = pickDefaultItem(a);
    state.visibleRows.push({ ch: pick.ch, src: pick.src });
    const playing = state.current && a.items.some((it) => it.ch.url === state.current.url);

    const btn = document.createElement('button');
    btn.className = 'chan' + (playing ? ' on' : '');

    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.style.visibility = 'hidden';
    img.addEventListener('load', () => { img.style.visibility = 'visible'; });
    // 高清台标加载失败时回退到源里带的 logo
    img.addEventListener('error', () => {
      if (a.fallbackLogo && img.dataset.stage !== 'fb') {
        img.dataset.stage = 'fb';
        img.src = a.fallbackLogo;
      } else {
        img.style.visibility = 'hidden';
      }
    });
    if (a.logo) img.src = a.logo;

    const col = document.createElement('div');
    col.className = 'col';
    const nm = document.createElement('div');
    nm.className = 'nm';
    nm.textContent = a.name;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = metaOverride || a.cat;   // 默认显示分类；节目命中显示「HH:MM 节目名」
    // 「正在播」进度条（IPTVnator 式规范行）：EPG 命中时显示，秒级宽度由 ticker 维护
    const progWrap = document.createElement('div');
    progWrap.className = 'prog';
    progWrap.hidden = true;
    const progFill = document.createElement('div');
    progFill.className = 'prog-fill';
    progWrap.appendChild(progFill);
    col.append(nm, meta, progWrap);

    // 收藏星标
    const fav = isFav(a.cat, a.name);
    const star = document.createElement('span');
    star.className = 'fav' + (fav ? ' on' : '');
    star.textContent = fav ? '★' : '☆';
    star.title = fav ? '取消收藏' : '收藏';
    star.addEventListener('click', (ev) => {
      ev.stopPropagation();
      toggleFav(a.cat, a.name);
    });

    btn.append(img, col, star);
    btn._row = { ch: pick.ch, cat: a.cat, meta, progWrap, progFill, override: !!metaOverride };
    if (state.epg) applyNowProgram(btn);   // EPG 已就绪则渲染时直接填当前节目
    btn.addEventListener('click', () => playChannel(pick.ch, pick.src));
    frag.appendChild(btn);
  };

  rows.forEach((a) => buildRow(a, ''));
  // 节目命中的频道追加在频道名命中之后（同频道不重复：nameHit 已排除）
  for (const { a, hit } of progHits) {
    const on = hit.start <= Date.now();
    buildRow(a, (on ? '正在播 ' : '即将播 ') + hm(hit.start) + ' ' + hit.title);
  }

  box.innerHTML = '';
  box.appendChild(frag);

  // 一条都没有时把原因说清楚。最常见的是「只看收藏」开着、当前分类里一个收藏的台都没有，
  // 光看「显示 0 / 667」完全猜不到为什么（2026-11-30 用户就是这么被卡住的）
  if (!rows.length && settings.favOnly && cat !== FAV_CAT) {
    $('count').textContent = '只看收藏已开，当前分类没有收藏的台 · 共 ' + state.aggregated.length + ' 个频道';
  } else if (!rows.length && q && !progHits.length) {
    $('count').textContent = '没有匹配「' + $('q').value.trim() + '」的频道或节目';
  } else if (q && progHits.length) {
    $('count').textContent = '频道 ' + rows.length + ' · 节目匹配 ' + progHits.length + '（正在播/即将播）';
  } else {
    $('count').textContent =
      '显示 ' + rows.length + ' / ' + state.aggregated.length + ' 个频道';
  }

  const cur = box.querySelector('.chan.on');
  if (cur) cur.scrollIntoView({ block: 'nearest' });

  startProgTicker();   // 频道行「正在播」分钟级刷新（幂等，只起一个）
}

/* ============================================================
   收藏 / 最近观看
   键用「分组+频道名」而不是 tvg-id —— 订阅刷新后 tvg-id 可能变，名称稳定得多
   ============================================================ */
const FAV_KEY = 'kaitai-favs-v1';
const HIS_KEY = 'kaitai-history-v1';
const FAV_CAT = '★ 收藏';
const HIS_CAT = '↺ 最近观看';

/* 收藏 / 最近观看的持久化（2026-11-30 改造）
 *
 * 原来只存 localStorage：WKWebView 的 data store 不在 App 包内，重装 / 换
 * bundle id / 清缓存都会丢，用户反馈「更新应用就没了」。
 * 现在改为**磁盘文件为权威副本**：
 *   ~/Library/Application Support/IPTVWeb/playlists/user-prefs.json
 * 这个目录是 App 明确声明的「用户数据」区（contentRoot 走包内前端，只有
 * playlists/ 作为 overlay 可写），版本更新替换的是包内前端，不会碰它。
 * localStorage 降级为缓存：读盘失败（网页版没有原生桥）时仍可正常工作。
 */
const PREFS_FILE = 'user-prefs.json';

function loadPrefs() {
  try { state.favs = JSON.parse(localStorage.getItem(FAV_KEY) || '[]') || []; } catch (e) { state.favs = []; }
  try { state.history = JSON.parse(localStorage.getItem(HIS_KEY) || '[]') || []; } catch (e) { state.history = []; }
}

/* 落盘：切台会连续触发 recordHistory，用 400ms 节流合并写入 */
let prefsFlushTimer = null;
function flushPrefsToDisk() {
  if (!nativeBridge) return;   // 网页版没有原生桥，保持 localStorage 单轨
  const payload = JSON.stringify({
    v: 1,
    favs: state.favs,
    history: state.history,
    updatedAt: Date.now()
  }, null, 2);
  nativeBridge.postMessage({ action: 'save', file: PREFS_FILE, content: payload }).catch(() => {});
}

function savePrefs() {
  try {
    localStorage.setItem(FAV_KEY, JSON.stringify(state.favs));
    localStorage.setItem(HIS_KEY, JSON.stringify(state.history));
  } catch (e) { /* 隐私模式下忽略 */ }
  clearTimeout(prefsFlushTimer);
  prefsFlushTimer = setTimeout(flushPrefsToDisk, 400);
}

/* 启动时把磁盘副本读回来。
 * - 文件不存在（首次运行新版本）→ 把 localStorage 现有内容写过去，完成迁移
 * - 文件存在 → 以文件为准
 * - 文件里某个数组为空、本地非空 → 认定为异常（被清空），保留本地并回写，避免误删收藏
 */
async function syncPrefsFromDisk() {
  if (!nativeBridge) return false;
  let disk = null;
  try {
    const res = await fetch('./playlists/' + PREFS_FILE, { cache: 'no-store' });
    if (res.ok) disk = await res.json();
  } catch (e) { /* 读不到按不存在处理 */ }

  if (!disk) {
    if (state.favs.length || state.history.length) flushPrefsToDisk();
    return false;
  }

  const diskFavs = Array.isArray(disk.favs) ? disk.favs : [];
  const diskHist = Array.isArray(disk.history) ? disk.history : [];
  let changed = false;
  let needWriteBack = false;

  if (diskFavs.length || !state.favs.length) {
    if (JSON.stringify(diskFavs) !== JSON.stringify(state.favs)) {
      state.favs = diskFavs;
      changed = true;
    }
  } else {
    needWriteBack = true;
  }
  if (diskHist.length || !state.history.length) {
    if (JSON.stringify(diskHist) !== JSON.stringify(state.history)) {
      state.history = diskHist;
      changed = true;
    }
  } else {
    needWriteBack = true;
  }

  if (needWriteBack) flushPrefsToDisk();

  if (changed) {
    try {
      localStorage.setItem(FAV_KEY, JSON.stringify(state.favs));
      localStorage.setItem(HIS_KEY, JSON.stringify(state.history));
    } catch (e) {}
    renderGroups();
    renderList();
  }
  return changed;
}
const favKeyOf = (cat, name) => cat + '::' + name;
const isFav = (cat, name) => state.favs.includes(favKeyOf(cat, name));

function toggleFav(cat, name) {
  const k = favKeyOf(cat, name);
  const i = state.favs.indexOf(k);
  if (i >= 0) state.favs.splice(i, 1); else state.favs.push(k);
  savePrefs();
  renderGroups();
  renderList();
}

function recordHistory(cat, name, url) {
  state.history = state.history.filter((h) => !(h.cat === cat && h.name === name));
  state.history.unshift({ cat, name, url, ts: Date.now() });
  if (state.history.length > 30) state.history.length = 30;
  savePrefs();
}

/* ============================================================
   节目单（EPG）：合并所有启用源清单头 x-tvg-url 指向的 XMLTV，30 分钟内存缓存
   ============================================================ */
const EPG_TTL = 30 * 60 * 1000;
const EPG_FALLBACK_URL = 'https://fastly.jsdelivr.net/gh/fanmingming/live@master/e.xml';

/* http:// EPG 源（老张 epg.51zmt.top，无 CORS 头）在 WebView 里 fetch 会被拦：
   App 内置中继（window.__yspRelay）时代走 /epgrelay?u=；纯网页版直接丢弃该源 */
function epgFetchUrl(u) {
  if (u.startsWith('http://')) {
    return (typeof window.__yspRelay !== 'undefined' && window.__yspRelay)
      ? '/epgrelay?u=' + encodeURIComponent(u) : null;
  }
  return u;
}

/* EPG 地址集合：聚合时收集的所有启用源清单头 x-tvg-url（去重，最多 4 个防拉爆）。
   fanmingming 永远兜底在内——用户源清单头的 EPG 可能失效（http 中继拒绝/域名挂），
   唯一源失败时若不兜底会整份节目单全灭（2026-12-02 用户实测：禁用内置源只留
   WUSI321 后全没节目单——其 EPG 是 http 裸 IP，中继白名单没放行） */
function epgAddresses() {
  const raw = (state.epgUrls && state.epgUrls.length)
    ? state.epgUrls.slice(0, 4)
    : (state.playlistMeta && state.playlistMeta.tvgUrl ? [state.playlistMeta.tvgUrl] : []);
  const urls = [...new Set([EPG_FALLBACK_URL, ...raw.map(epgFetchUrl).filter(Boolean)])];
  return urls.slice(0, 4);
}

/* XMLTV 时间：20261124001500 +0800 → 本地时间戳 */
function epgTime(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(String(s || ''));
  if (!m) return 0;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

/* 拉取并解析单个 EPG 源 → Map<normName(channel), [{start,stop,title,desc}]>
   注意键取 channel 的 display-name 而非 id：老张 EPG 的 id 是纯数字（"1"），
   display-name 才是 "CCTV1"；fanmingming/112114 两者一致，不受影响 */
async function fetchEpgOne(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('EPG HTTP ' + res.status);
  const doc = new DOMParser().parseFromString(await res.text(), 'text/xml');
  const nameOf = new Map();
  doc.querySelectorAll('channel').forEach((c) => {
    const id = c.getAttribute('id');
    const dn = c.querySelector('display-name');
    if (id && dn && dn.textContent.trim()) nameOf.set(id, dn.textContent.trim());
  });
  const map = new Map();
  doc.querySelectorAll('programme').forEach((node) => {
    const ch = nameOf.get(node.getAttribute('channel')) || node.getAttribute('channel');
    const start = epgTime(node.getAttribute('start'));
    const stop = epgTime(node.getAttribute('stop'));
    if (!ch || !start || !stop) return;
    const tn = node.querySelector('title');
    const dn = node.querySelector('desc');
    const k = normName(ch);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push({ start, stop, title: tn ? tn.textContent.trim() : '',
      desc: dn ? dn.textContent.trim() : '' });
  });
  return map;
}

async function loadEpg(force) {
  // 多源合并：单源 EPG 只覆盖自家频道池（fanmingming 112 频道，26 个今天 0 条），
  // 只拉第一个源的 EPG 会让其他分类大面积"没节目单"。合并所有启用源的 XMLTV，
  // 同频道空档还能被其他源的数据互补（2026-12-02 用户实测 CCTV1 下午 4 小时空档）。
  // from 校验：任一源地址变了（清单跟源走）整体重拉
  const urls = epgAddresses();
  const from = urls.join('|');
  if (!force && state.epg && state.epg.from === from &&
      Date.now() - state.epg.fetchedAt < EPG_TTL) return state.epg;
  const stale = state.epg && state.epg.from !== from ? state.epg : null;
  const results = await Promise.allSettled(urls.map(fetchEpgOne));
  const okMaps = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (!okMaps.length) {
    if (stale) state.epg = null;   // 地址已换但全部拉不到：宁可空也不展示别的源的数据
    throw new Error('EPG 全部源加载失败（' + urls.length + ' 个源）');
  }
  // 合并：同键 concat → 排序 → 窗口裁剪 + 相邻去重（多源对同一频道数据常重叠）
  const map = okMaps[0];
  for (let i = 1; i < okMaps.length; i++) {
    okMaps[i].forEach((list, k) => {
      map.set(k, map.has(k) ? map.get(k).concat(list) : list);
    });
  }
  // 内存裁剪：XMLTV 全量约 7 天 × 116 频道，数万条节目对象常驻 JS 堆。
  // 节目单面板（整档渲染 + 已播回看）最多用到现在往前 12 小时，
  // 预约/录制对齐用的也是近几天 → 过滤到 [now-12h, now+6d]，堆减一半以上。
  const keepFrom = Date.now() - 12 * 3600 * 1000;
  const keepTo = Date.now() + 6 * 24 * 3600 * 1000;
  map.forEach((list, key) => {
    list.sort((a, b) => a.start - b.start);
    const seen = new Set();
    const out = [];
    let last = null;
    for (const p of list) {
      if (p.stop <= keepFrom || p.start >= keepTo) continue;
      const sig = p.start + '_' + p.stop + '_' + p.title;
      if (seen.has(sig)) continue;
      seen.add(sig);
      // 多源节目切分边界不一致（主源一条 18:00-19:30，副源切成两条）会产生
      // 部分重叠块，时间轴上块叠块文字叠印（2026-12-02 用户截图实测）——
      // 主源优先：与已保留块重叠的后来块直接剔除，副源只补空档
      if (last && p.start < last.stop - 1000) continue;
      out.push(p);
      last = p;
    }
    map.set(key, out);
  });
  // CCTV 系列别名键：EPG 侧若用长名（CCTV1综合），短 id 频道（CCTV1）也能查到
  const aliasAdd = [];
  map.forEach((list, k) => {
    const a = epgAlias(k);
    if (a && a !== k && !map.has(a)) aliasAdd.push([a, list]);
  });
  aliasAdd.forEach(([a, list]) => map.set(a, list));
  state.epg = { map, fetchedAt: Date.now(), from };
  return state.epg;
}

/* 频道的节目列表（全站统一入口）：先 tvg-id 键，再退频道名键。
   不同源对同一频道的 tvg-id 写法可能不同，两级匹配兜住跨源切换 */
function epgListFor(ch) {
  if (!state.epg) return [];
  return state.epg.map.get(epgKey(ch.tvgId, ch.name)) ||
    state.epg.map.get(normName(ch.name)) || [];
}

const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
const hm = (ts) => { const d = new Date(ts); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };

/* EPG 匹配键（全站统一，之前 8 处各写一遍）：先 tvg-id（清单已对齐 fanmingming
   e.xml 的 id，如 CCTV1综合→CCTV1），再退频道显示名（卫视类两者本就一致；
   4K 后缀会被 normName 归一化掉） */
const epgKey = (tvgId, name) => normName(tvgId) || normName(name);

/* CCTV 系列归一化键：央视频等源频道叫 "CCTV1综合 / CCTV5+体育赛事"，
   而 EPG（fanmingming e.xml）channel 是 "CCTV1 / CCTV5+"——normName 只剥
   4K/高清这类清晰度后缀，剥不掉中文频道后缀，导致央视频分类整类"暂无数据"。
   提取编号归一：cctv1综合→cctv1，cctv5+/cctv5plus→cctv5+（5+ 是独立频道不能并进 5） */
function epgAlias(name) {
  const raw = String(name || '').toLowerCase().replace(/[\s_-·]/g, '');
  let m = /^cctv(\d+)k$/.exec(raw);   // CCTV4K / CCTV8K：独立频道，"4k"不是清晰度后缀
  if (m) return 'cctv' + m[1] + 'k';
  const n = normName(name);
  m = /^cctv(\d+)(\+|plus|p)?/.exec(n);
  if (m) return 'cctv' + m[1] + (m[2] ? '+' : '');
  return n;
}

/* 频道的节目列表（全站统一入口）：tvg-id 键 → 频道名键 → 两者 CCTV 归一化键。
   不同源对同一频道的 tvg-id/名称写法可能不同，多级匹配兜住跨源切换 */
function epgListFor(ch) {
  if (!state.epg) return [];
  return state.epg.map.get(epgKey(ch.tvgId, ch.name)) ||
    state.epg.map.get(normName(ch.name)) ||
    state.epg.map.get(epgAlias(ch.tvgId)) ||
    state.epg.map.get(epgAlias(ch.name)) || [];
}

/* ---------- 频道行「正在播」：当前节目 + 进度条（三件套1，规范学 IPTVnator） ---------- */

/* 频道当前正在播的节目；无 EPG 或无命中返回 null */
function nowProgram(ch) {
  const now = Date.now();
  return epgListFor(ch).find((p) => p.start <= now && p.stop > now) || null;
}

/* 把"当前节目 + 进度条"填进一个频道行（btn._row 由 buildRow 挂上）。
   无命中回退显示分类；节目搜索命中行（override）不被覆盖 */
function applyNowProgram(btn) {
  const r = btn && btn._row;
  if (!r) return;
  const np = nowProgram(r.ch);
  if (np) {
    const now = Date.now();
    const pct = Math.max(0, Math.min(100, ((now - np.start) / (np.stop - np.start)) * 100));
    r.progWrap.hidden = false;
    r.progFill.style.width = pct.toFixed(1) + '%';
    if (!r.override) r.meta.textContent = np.title + '  ' + hm(np.start) + '–' + hm(np.stop);
  } else {
    r.progWrap.hidden = true;
    if (!r.override) r.meta.textContent = r.cat;
  }
}

/* 分钟级刷新：30s 一轮（够准、够省）。只更新已有 DOM 的行，不重建列表；
   EPG 晚到（boot 异步预载）后下一轮自动补上；跨节目边界自动换节目名与进度 */
function startProgTicker() {
  if (window.__progTimer) return;
  const tick = () => {
    document.querySelectorAll('#list .chan').forEach(applyNowProgram);
    window.__progTimer = setTimeout(tick, 30000);
  };
  tick();
}

function catchupTemplate() {
  const t = state.playlistMeta && state.playlistMeta.catchupSource;
  return t || '?playbackbegin=${(b)yyyyMMddHHmmss}&playbackend=${(e)yyyyMMddHHmmss}';
}
function stamp(ts) {
  const d = new Date(ts);
  return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
    pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}
function catchupUrl(ch, start, stop) {
  return ch.url + catchupTemplate()
    .replace(/\$\{\(b\)[^}]*\}/g, stamp(start))
    .replace(/\$\{\(e\)[^}]*\}/g, stamp(stop));
}
/* 频道级 catchup="none" 优先；否则看清单头是否声明了 append 回看 */
function channelSupportsCatchup(ch) {
  if (ch && ch.catchup) return ch.catchup !== 'none';
  return (state.playlistMeta && state.playlistMeta.catchup) === 'append';
}

/* 回看能力探测：清单头声明 append 不代表回放端真支持。
 * 实测 akira relay 会忽略 playbackbegin/playseek，直接回直播清单 —— 用一次请求验证：
 * 返回清单首片时间贴近请求起点（±3 分钟）才算真回看，结果缓存 24 小时 */
const CATCHUP_PROBE_KEY = 'kaitai-catchup-probe-v1';
let catchupProbe = null;

async function probeCatchup(ch) {
  try {
    const c = JSON.parse(localStorage.getItem(CATCHUP_PROBE_KEY) || 'null');
    if (c && typeof c.ok === 'boolean' && Date.now() - c.at < 24 * 3600 * 1000) return c.ok;
  } catch (e) { /* 忽略 */ }
  const start = Date.now() - 10 * 60 * 1000;
  const stop = start + 5 * 60 * 1000;
  let ok = false;
  try {
    const res = await fetch(catchupUrl(ch, start, stop), { cache: 'no-store' });
    if (res.ok) {
      const txt = await res.text();
      const m = /#EXT-X-PROGRAM-DATE-TIME:(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(txt);
      if (m) {
        const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
        ok = Math.abs(t - start) < 3 * 60 * 1000;
      }
    }
  } catch (e) { ok = false; }
  try { localStorage.setItem(CATCHUP_PROBE_KEY, JSON.stringify({ ok, at: Date.now() })); } catch (e) {}
  return ok;
}

async function catchupSupported(ch) {
  if (!channelSupportsCatchup(ch)) return false;
  if (catchupProbe !== null) return catchupProbe;
  catchupProbe = await probeCatchup(ch);
  return catchupProbe;
}

/* 快捷操作小图标（内联 SVG，currentColor 随块配色） */
const IC_CAL = '<svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true"><path fill="currentColor" d="M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 16H5V10h14zM5 8V6h14v2z"/></svg>';
const IC_REC = '<svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true"><circle cx="12" cy="12" r="7" fill="currentColor"/></svg>';

/* 全天横向时间轴（节目单主视图，纯横轴）：当天 0–24h 一条轴，8px/分钟，
   块内两行（时段 + 标题），正在播带红徽标与进度条；
   now/next 块右上角预约/录制快捷图标（hover 显现，点击直接执行）；
   块主体点击：past=回看、now=切台看这个台、next=预约 */
function epgTimelineHtml(list, canReplay, now) {
  const px = 8;
  const d = new Date(now + epgDay * 86400000);
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayEnd = dayStart + 86400000;
  const width = 1440 * px;
  let ticks = '';
  for (let m = 0; m <= 1440; m += 60) {
    const ts = dayStart + m * 60000;
    ticks += '<div class="eg-tick" style="left:' + (m * px) + 'px"><span>' + hm(ts) + '</span></div>';
  }
  let blocks = '';
  for (const p of list) {
    if (p.stop <= dayStart || p.start >= dayEnd) continue;
    const left = Math.max(0, (p.start - dayStart) / 60000 * px);
    const right = Math.min(width, (p.stop - dayStart) / 60000 * px);
    const w = right - left;
    if (w < 8) continue;
    const cls = p.stop <= now ? 'past' : (p.start <= now ? 'now' : 'next');
    const live = cls === 'now' ? '<span class="eg-live">● 正在播放</span>' : '';
    const replayTag = cls === 'past' && canReplay ? '<span class="epg-tag re">回看</span>' : '';
    let bar = '';
    if (cls === 'now') {
      const pct = Math.max(0, Math.min(100, ((now - p.start) / (p.stop - p.start)) * 100));
      bar = '<div class="tl-bar"><i data-s="' + p.start + '" data-e="' + p.stop + '" style="width:' + pct.toFixed(1) + '%"></i></div>';
    }
    const ops = (cls !== 'past' && w > 72) ? '<span class="tl-ops">' +
      '<button class="tl-ic" data-act="book" title="预约：到点自动切台播放">' + IC_CAL + '</button>' +
      (REC_SUPPORT ? '<button class="tl-ic" data-act="rec" title="录制这一档节目">' + IC_REC + '</button>' : '') +
      '</span>' : '';
    blocks += '<div class="eg-block tl-block ' + cls + (ops ? ' has-ops' : '') + '" style="left:' + left.toFixed(0) + 'px;width:' + Math.max(6, w - 3).toFixed(0) + 'px"' +
      ' data-s="' + p.start + '" data-e="' + p.stop + '" data-t="' + escapeHtml(p.title || '') + '"' +
      ' title="' + escapeHtml(hm(p.start) + '–' + hm(p.stop) + ' ' + (p.title || '') + (p.desc ? '\n' + p.desc : '')) + '">' +
      live +
      '<div class="tl-time">' + hm(p.start) + '–' + hm(p.stop) + '</div>' +
      '<div class="tl-title">' + replayTag + escapeHtml(p.title || '—') + '</div>' +
      bar + ops + '</div>';
  }
  let line = '';
  if (now >= dayStart && now < dayEnd) {
    line = '<div class="eg-nowline tl-nowline" style="left:' + ((now - dayStart) / 60000 * px).toFixed(1) + 'px"></div>';
  }
  return '<div class="epg-tl" id="epgTl"><div class="epg-tl-track" style="width:' + width + 'px">' +
    '<div class="epg-tl-scale">' + ticks + '</div>' +
    '<div class="epg-tl-row">' + blocks + '</div>' + line + '</div></div>';
}

function epgTimelineBind(box, ch, canReplay) {
  const tl = box.querySelector('#epgTl');
  if (!tl) return;
  tl.addEventListener('click', async (e) => {
    // 快捷图标：预约 / 录制（直接执行，不弹详情）
    const ic = e.target.closest('.tl-ic');
    if (ic) {
      e.stopPropagation();
      const block = ic.closest('.eg-block');
      const start = +block.dataset.s, stop = +block.dataset.e, title = block.dataset.t || '';
      if (ic.dataset.act === 'book') { bookQuick(ch, { start, stop, title }); return; }
      if (ic.dataset.act === 'rec' && REC_SUPPORT) {
        const url = resolvePlayUrl(ch.url);
        const [, err] = await recCreate(url, ch.name, title, start - 120000, (stop - start) / 1000 + 240);
        toast(err ? '创建失败：' + err : '已创建录制：' + title);
      }
      return;
    }
    const block = e.target.closest('.eg-block');
    if (!block) return;
    const start = +block.dataset.s, stop = +block.dataset.e;
    if (stop <= Date.now()) {
      if (canReplay) {
        playChannel(Object.assign({}, ch, { url: catchupUrl(ch, start, stop) }), state.activeSource, true);
        setOverlay('回看中', hm(start) + '–' + hm(stop) + ' · ' + ch.name, false);
      } else toast('该频道不支持回看');
      return;
    }
    if (start > Date.now()) { bookQuick(ch, { start, stop, title: block.dataset.t || '' }); return; }
    // 正在播：切到这个台
    playChannel(ch, state.activeSource);
  });
}

let epgSeq = 0;
let epgDay = 0;   // 节目单日期偏移：0=今天，1..6=未来几天（XMLTV 预载窗口 6 天）

function epgDayLabel(offset) {
  const d = new Date(Date.now() + offset * 86400000);
  const prefix = offset === 0 ? '今天 ' : offset === 1 ? '明天 ' : '';
  return prefix + d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) +
    ' 周' + '日一二三四五六'[d.getDay()];
}

/* 按日期偏移过滤节目（offset=0 保持整档含过去 12h，回看依赖它） */
function epgDayList(list, offset) {
  if (!offset) return list;
  const d = new Date(Date.now() + offset * 86400000);
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayEnd = dayStart + 86400000;
  return list.filter((p) => p.start < dayEnd && p.stop > dayStart);
}

async function renderEpg() {
  const box = $('epg');
  if (!box || box.hidden) return;
  const cur = state.current;
  if (!cur) { box.innerHTML = '<div class="epg-empty">选择频道后显示节目单</div>'; return; }
  const seq = ++epgSeq;
  box.innerHTML = '<div class="epg-head"><span>节目单 · ' + escapeHtml(cur.name) +
    '</span><span class="epg-sub">加载中…</span></div>';
  let epg;
  try {
    epg = await loadEpg();
  } catch (e) {
    if (seq === epgSeq) {
      box.innerHTML = '<div class="epg-head"><span>节目单</span><span class="epg-sub">加载失败 ' +
        escapeHtml(String(e.message || e)) + '</span></div>';
    }
    return;
  }
  if (seq !== epgSeq) return;
  // 匹配两级：先 tvg-id（清单里已对齐 fanmingming e.xml 的 id，如 CCTV1综合→CCTV1），
  // 再退频道显示名（卫视类两者本就一致；4K 后缀会被 normName 归一化掉）
  const list = epgListFor(cur);
  if (!list.length) {
    box.innerHTML = '<div class="epg-head"><span>节目单 · ' + escapeHtml(cur.name) +
      '</span><span class="epg-sub">暂无数据</span></div>';
    return;
  }
  const now = Date.now();
  const dayListFull = epgDayList(list, epgDay);
  const canReplay = await catchupSupported(cur);
  const declared = channelSupportsCatchup(cur);
  const hint = canReplay ? '· 点历史节目回看 / 正在播点击切台 / 未来节目点击预约'
    : (declared ? '· 该源未实现回看' : '· 该频道不支持回看');
  box.innerHTML = '<div class="epg-head"><span>节目单 · ' + escapeHtml(cur.name) + '</span>' +
    '<span class="epg-sub">' + hint + '</span></div>' +
    '<div class="epg-days">' +
    '<button class="ec-btn day-nav" id="epgDayPrev" title="前一天"' + (epgDay <= 0 ? ' disabled' : '') + '>‹</button>' +
    '<span class="epg-day-label">' + epgDayLabel(epgDay) + '</span>' +
    '<button class="ec-btn day-nav" id="epgDayNext" title="后一天"' + (epgDay >= 6 ? ' disabled' : '') + '>›</button>' +
    (epgDay > 0 ? '<button class="ec-btn day-nav" id="epgDayToday">回到今天</button>' : '') +
    '</div>' +
    epgTimelineHtml(dayListFull, canReplay, now);

  // 日期导航：0..6（XMLTV 预载窗口 [now-12h, now+6d]，未来最多 6 天）
  const nav = (delta) => {
    epgDay = Math.max(0, Math.min(6, epgDay + delta));
    renderEpg();
  };
  const prev = $('epgDayPrev'), next = $('epgDayNext'), todayBtn = $('epgDayToday');
  if (prev) prev.addEventListener('click', () => nav(-1));
  if (next) next.addEventListener('click', () => nav(1));
  if (todayBtn) todayBtn.addEventListener('click', () => { epgDay = 0; renderEpg(); });

  epgTimelineBind(box, cur, canReplay);

  // 打开时把时间轴滚到当前时刻附近（居左 1/3 处）；非今天视图停在轴头
  const tl = $('epgTl');
  if (tl) {
    const anchor = epgDay === 0
      ? (tl.querySelector('.tl-block.now')?.offsetLeft ?? (Date.now() - new Date().setHours(0, 0, 0, 0)) / 60000 * 8)
      : 0;
    tl.scrollLeft = Math.max(0, anchor - tl.clientWidth / 3);
  }

  // 「正在播放」进度条与 now 线 30s 推进（面板关了自动停）
  clearInterval(window.__epgPanelTimer);
  window.__epgPanelTimer = setInterval(() => {
    if (box.hidden || !state.current) { clearInterval(window.__epgPanelTimer); return; }
    const nowTs = Date.now();
    const bar = box.querySelector('.tl-block.now .tl-bar i');
    if (bar) {
      const p = { start: +bar.dataset.s, stop: +bar.dataset.e };
      const pct = Math.max(0, Math.min(100, ((nowTs - p.start) / (p.stop - p.start)) * 100));
      bar.style.width = pct.toFixed(1) + '%';
    }
    const line = box.querySelector('.tl-nowline');
    if (line && epgDay === 0) {
      const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
      if (nowTs >= +dayStart && nowTs < +dayStart + 86400000) {
        line.style.left = ((nowTs - +dayStart) / 60000 * 8).toFixed(1) + 'px';
      }
    }
  }, 30000);
}

/* 节目单面板开关：默认收合，展开状态记在本机 */
const EPG_OPEN_KEY = 'kaitai-epg-open';
function setupEpgPanel() {
  const box = $('epg'), btn = $('epgBtn');
  if (!box || !btn) return;
  const apply = (open) => {
    box.hidden = !open;
    btn.classList.toggle('on', open);
    try { localStorage.setItem(EPG_OPEN_KEY, open ? '1' : '0'); } catch (e) {}
    if (open) renderEpg();
  };
  btn.addEventListener('click', () => apply(box.hidden));
  let open = false;
  try { open = localStorage.getItem(EPG_OPEN_KEY) === '1'; } catch (e) {}
  apply(open);
}
