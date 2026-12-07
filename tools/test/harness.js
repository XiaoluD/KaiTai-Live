'use strict';
/* 单测沙箱：把 web/js 下的全局脚本按顺序载入一个 vm 上下文。
 *
 * 为什么不 require：项目是「零构建 + 全局脚本顺序加载」，没有模块导出。
 * 为了不改源码结构就能测纯函数，这里用 vm 造一个最小浏览器环境，
 * 只注入脚本真正碰到的全局（DOM / localStorage / navigator）。
 * 好处是测的就是 App 实际跑的那份代码，不是另抄一份。
 *
 * 约定：只加载「无顶层副作用」的文件。新增文件若在顶层直接操作 DOM，
 * 要么改成惰性执行，要么在该文件里加进 LAZY_ONLY 名单。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '../..');
const JS_DIR = path.join(ROOT, 'web/js');

/** 内存版 localStorage：隐私模式拒写的场景也能在测试里复现 */
function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); },
    clear: () => map.clear(),
    get length() { return map.size; },
    key: (i) => Array.from(map.keys())[i] ?? null,
    _dump: () => Object.fromEntries(map),
  };
}

/** 最小 DOM：脚本顶层只做定义，运行时才取元素；这里给空壳即可 */
function makeElement(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    children: [], childNodes: [], attributes: {},
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; },
    insertBefore(c) { this.children.push(c); return c; },
    remove() {}, setAttribute() {}, getAttribute: () => null, removeAttribute() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0 }),
    focus() {}, blur() {}, click() {},
    offsetParent: null, offsetWidth: 0, offsetHeight: 0,
    textContent: '', innerHTML: '', value: '', hidden: false, disabled: false,
  };
  return el;
}

function makeDocument() {
  const body = makeElement('body');
  const head = makeElement('head');
  const doc = {
    body, head,
    documentElement: makeElement('html'),
    getElementById: () => null,          // 单测不测 DOM 渲染
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeElement(tag),
    createTextNode: (t) => ({ textContent: t }),
    addEventListener() {}, removeEventListener() {},
    readyState: 'complete',
    cookie: '',
    hidden: false,
    visibilityState: 'visible',
  };
  return doc;
}

/** 默认加载顺序与 index.html 一致（只列无顶层副作用的） */
const DEFAULT_FILES = [
  '00-store.js', '05-bus.js', '00-core.js',
  '30-sources-domain.js', '31-sources-ui.js',
  '40-playback.js',
];

function load(files = DEFAULT_FILES) {
  const storage = makeStorage();
  const sandbox = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    Date, Math, JSON, Promise, Map, Set, Array, Object, String, Number, Boolean,
    RegExp, Error, TypeError, parseInt, parseFloat, isNaN, isFinite,
    TextEncoder, TextDecoder, URL, URLSearchParams, Buffer,
    document: makeDocument(),
    localStorage: storage,
    navigator: { userAgent: 'node-test', mediaDevices: {}, language: 'zh-CN', onLine: true },
    location: { origin: 'http://127.0.0.1:39107', href: 'http://127.0.0.1:39107/', protocol: 'http:', host: '127.0.0.1:39107' },
    fetch: async () => { throw new Error('net disabled in unit test'); },
    nativeBridge: null,
    IS_IOS: false, IS_TOUCH: false,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);

  for (const f of files) {
    const p = path.join(JS_DIR, f);
    if (!fs.existsSync(p)) throw new Error('脚本不存在: ' + f);
    const code = fs.readFileSync(p, 'utf8');
    try {
      vm.runInContext(code, sandbox, { filename: f });
    } catch (e) {
      throw new Error('加载 ' + f + ' 失败: ' + e.message);
    }
  }
  // const/let 声明落在全局词法环境里，不会变成 sandbox 的属性；
  // 用 get() 在上下文内求值才能取到（store/bus/state 这类都是 const）。
  const get = (name) => vm.runInContext(name, sandbox);
  const evalIn = (code) => vm.runInContext(code, sandbox);
  sandbox.__get = get;
  return { sandbox, get, evalIn };
}

module.exports = { load, makeStorage, makeDocument, makeElement, ROOT, JS_DIR, DEFAULT_FILES };
