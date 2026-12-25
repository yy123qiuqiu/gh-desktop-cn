/**
 * gh-desktop-cn / injector.mjs
 * 运行在用户本机的守护进程：通过 Electron 的 CDP 调试端口注入翻译脚本。
 * 不修改 GitHub Desktop 安装目录，客户端升级后启动器与注入器依然有效。
 * 词典从远程仓库拉取，带缓存与定时刷新，因此也不需要升级补丁本体。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import https from 'node:https';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = process.env.GH_DESKTOP_CN_DATA ||
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'gh-desktop-cn');
const CONFIG = path.join(DATA, 'config.json');
const CACHE = path.join(DATA, 'dict-cache.json');
const META = path.join(DATA, 'dict-meta.json');
const LOG = path.join(DATA, 'injector.log');
const TRANSLATOR = path.join(ROOT, 'src', 'translator.js');
const LOCAL_DICT = path.join(ROOT, 'dict', 'zh-CN.json');

const DEFAULTS = {
  enabled: true,
  debugPort: 9222,
  // 主源走 api.github.com：国内网络下 github.com / raw.githubusercontent.com 的
  // TLS 握手常被重置，而 API 域名稳定；其余地址按序作为备用源。
  dictUrl: 'https://api.github.com/repos/yy123qiuqiu/gh-desktop-cn/contents/dict/zh-CN.json?ref=main',
  dictFallbackUrls: [
    'https://raw.githubusercontent.com/yy123qiuqiu/gh-desktop-cn/main/dict/zh-CN.json',
    'https://cdn.jsdelivr.net/gh/yy123qiuqiu/gh-desktop-cn@main/dict/zh-CN.json'
  ],
  checkIntervalHours: 6,
  logLevel: 'info'
};

function log(level, msg) {
  if (DEFAULTS.logLevel === 'silent') return;
  if (level === 'info' && DEFAULTS.logLevel !== 'info') return;
  try {
    fs.mkdirSync(DATA, { recursive: true });
    const line = new Date().toISOString() + ' [' + level + '] ' + msg + '\n';
    const size = fs.existsSync(LOG) ? fs.statSync(LOG).size : 0;
    if (size > 512 * 1024) fs.writeFileSync(LOG, line);
    else fs.appendFileSync(LOG, line);
  } catch (e) {}
  console.log('[' + level + '] ' + msg);
}

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return fallback; }
}
const config = Object.assign({}, DEFAULTS, readJson(CONFIG, {}));
DEFAULTS.logLevel = config.logLevel;

// setInterval 的延时是 32 位有符号整数，超过约 596 小时会溢出成 1ms，
// 造成疯狂刷新 / HTTP 429 / 缓存被旧词典反复覆盖。这里统一钳制并复用。
const CHECK_MS = Math.min(Math.max(1, Number(config.checkIntervalHours) || 6), 500) * 3600 * 1000;

function clientVersion() {
  try { return fs.readFileSync(path.join(DATA, 'client-version.txt'), 'utf8').trim(); }
  catch (e) { return '0'; }
}

function get(url, headers, redirects) {
  return new Promise((resolve, reject) => {
    redirects = redirects || 0;
    if (redirects > 3) return reject(new Error('too many redirects'));
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { headers: headers || {}, timeout: 8000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return get(new URL(res.headers.location, url).toString(), headers, redirects + 1).then(resolve, reject);
      }
      if (res.statusCode === 304) {
        res.resume();
        return resolve({ body: null, etag: res.headers.etag || '', notModified: true });
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ body: Buffer.concat(chunks).toString('utf8'), etag: res.headers.etag || '' }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function validDict(o) {
  return !!(o && typeof o === 'object' && o.schema === 1 && (o.static || o.groups));
}

let dict = null;
let dictSource = 'none';

// api.github.com 的 contents 端点默认返回 base64 JSON；指定 raw 媒体类型可直接拿到词典原文。
function dictHeaders(url, base) {
  const h = { ...(base || {}) };
  if (/api\.github\.com\/repos\/[^/]+\/[^/]+\/contents\//i.test(url)) {
    h['Accept'] = 'application/vnd.github.raw';
    h['X-GitHub-Api-Version'] = '2022-11-28';
  }
  return h;
}

function dictSources() {
  const extra = Array.isArray(config.dictFallbackUrls) ? config.dictFallbackUrls : [];
  return [config.dictUrl, ...extra].filter((u) => typeof u === 'string' && u);
}

async function loadDict(force) {
  const meta = readJson(META, {});
  const cache = readJson(CACHE, null);
  const fresh = meta.checkedAt && Date.now() - meta.checkedAt < CHECK_MS;
  if (!force && fresh && validDict(cache)) {
    dict = cache; dictSource = 'cache';
    log('info', '词典已加载（cache），' + Object.keys(cache.static || {}).length + ' 条');
    return cache;
  }

  const urls = dictSources();
  let result = null;
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const headers = { 'User-Agent': 'gh-desktop-cn' };
    if (i === 0 && meta.etag) headers['If-None-Match'] = meta.etag;
    try {
      const res = await get(url, dictHeaders(url, headers));
      if (res.notModified && validDict(cache)) {
        result = { obj: cache, etag: meta.etag || res.etag, notModified: true, url };
        break;
      }
      const obj = JSON.parse(res.body);
      if (!validDict(obj)) throw new Error('invalid schema');
      result = { obj, etag: res.etag || '', notModified: false, url };
      break;
    } catch (err) {
      log('warn', '词典源失败 (' + url + ')：' + err.message);
    }
  }

  if (result) {
    try {
      fs.mkdirSync(DATA, { recursive: true });
      if (!result.notModified) fs.writeFileSync(CACHE, JSON.stringify(result.obj), 'utf8');
      fs.writeFileSync(META, JSON.stringify({ checkedAt: Date.now(), etag: result.etag || meta.etag || '' }), 'utf8');
    } catch (e) { log('warn', '缓存写入失败: ' + e.message); }
    dict = result.obj;
    dictSource = result.notModified ? 'cache' : 'remote';
    log('info', '词典已加载（' + result.url + '），' + Object.keys(dict.static || {}).length + ' 条');
    return dict;
  }

  log('warn', '所有远程词典源均失败');
  if (validDict(cache)) {
    dict = cache; dictSource = 'cache-fallback';
    fs.writeFileSync(META, JSON.stringify({ checkedAt: Date.now(), etag: meta.etag || '' }), 'utf8');
    return cache;
  }
  const local = readJson(LOCAL_DICT, null);
  dict = validDict(local) ? local : {};
  dictSource = validDict(local) ? 'builtin' : 'empty';
  return dict;
}

/* 生成要注入渲染进程页面的脚本：翻译核心 + 词典 + 启动逻辑 */
function buildBootstrap() {
  const translator = fs.readFileSync(TRANSLATOR, 'utf8');
  // 外层 IIFE 用 var module 屏蔽 Electron 渲染进程里可能存在的 CommonJS module，
  // 否则 translator.js 的 UMD 分支会把 api 写进 module.exports 而不是 globalThis.GhCnTranslator。
  return '(function(){\nvar module;\n' + translator + '\n;(function(){\n' +
    'var dict = ' + JSON.stringify(dict || {}) + ';\n' +
    'var meta = ' + JSON.stringify({ version: clientVersion(), source: dictSource }) + ';\n' +
    'try { if (globalThis.__ghCn) globalThis.__ghCn.stop(); } catch(e) {}\n' +
    'var t = globalThis.GhCnTranslator.create(dict, meta, document, window);\n' +
    'globalThis.__ghCn = t;\n' +
    'function start(){ try { t.start(); } catch(e) {} }\n' +
    'if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, {once:true});\n' +
    'else start();\n' +
    '})();\n})();\n';
}

class Cdp {
  constructor(url) {
    if (typeof WebSocket === 'undefined') throw new Error('需要 Node.js 20+（内置 WebSocket）');
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
  }
  open() {
    return new Promise((resolve, reject) => {
      this.ws.onopen = () => {
        this.ws.onmessage = (ev) => {
          let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
          if (m.id && this.pending.has(m.id)) {
            const p = this.pending.get(m.id);
            this.pending.delete(m.id);
            m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
          }
        };
        resolve();
      };
      this.ws.onerror = (e) => reject(new Error('websocket error'));
    });
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error('CDP timeout: ' + method));
      }, 10000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

async function listTargets() {
  const res = await get('http://127.0.0.1:' + config.debugPort + '/json/list');
  const all = JSON.parse(res.body);
  return all.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
}

async function waitForTargets(timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < (timeoutMs || 60000)) {
    try {
      const targets = await listTargets();
      if (targets.length) return targets;
    } catch (e) { /* 应用还没起来 */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('等待 CDP 调试端口超时：请确认是用 launch.vbs 启动的 GitHub Desktop');
}

const attached = new Map(); // targetId -> {cdp, identifier}

async function attach(target) {
  if (attached.has(target.id)) {
    const a = attached.get(target.id);
    if (a.cdp.ws.readyState === 1) return;
    attached.delete(target.id);
  }
  try {
    const cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    const source = buildBootstrap();
    const added = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source });
    await cdp.send('Runtime.evaluate', { expression: source });
    attached.set(target.id, { cdp, identifier: added && added.identifier });
    log('info', '已注入页面: ' + (target.title || target.url || target.id));
  } catch (e) {
    log('warn', '注入失败 (' + (target.url || target.id) + '): ' + e.message);
  }
}

async function refresh() {
  if (!config.enabled) return;
  const before = dictSource;
  await loadDict(true);
  const source = buildBootstrap();
  for (const [id, a] of attached) {
    try {
      if (a.cdp.ws.readyState !== 1) { attached.delete(id); continue; }
      if (a.identifier) await a.cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: a.identifier });
      const added = await a.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source });
      a.identifier = added && added.identifier;
      await cdpRuntimeEvaluate(a.cdp, source);
    } catch (e) { log('warn', '刷新页面失败: ' + e.message); }
  }
  log('info', '词典刷新完成（' + before + ' -> ' + dictSource + '）');
}

function cdpRuntimeEvaluate(cdp, expression) {
  return cdp.send('Runtime.evaluate', { expression });
}

async function main() {
  if (!config.enabled) { log('warn', '补丁已禁用（config.json: enabled=false）'); return; }
  log('info', '注入器启动，端口 ' + config.debugPort + '，客户端版本 ' + clientVersion());
  await loadDict(false);
  const targets = await waitForTargets();
  await Promise.all(targets.map(attach));
  setInterval(async () => {
    try { await Promise.all((await listTargets()).map(attach)); } catch (e) {}
  }, 15000);
  setInterval(() => { refresh().catch((e) => log('warn', '刷新异常: ' + e.message)); }, CHECK_MS);
}

main().catch((e) => { log('warn', '启动失败: ' + e.message); process.exitCode = 1; });
