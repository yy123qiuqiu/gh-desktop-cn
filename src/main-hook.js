/*
 * gh-desktop-cn / main-hook.js
 * 通过 NODE_OPTIONS=--require=<本文件> 在 Electron 主进程启动时加载。
 * 不修改 GitHub Desktop 的 app.asar，客户端升级/重装后启动器仍然有效。
 */
'use strict';

var path = require('path');
var fs = require('fs');
var os = require('os');
var https = require('https');
var Module = require('module');

var PATCH_DIR = __dirname;                 // <补丁目录>/src
var ROOT = path.resolve(PATCH_DIR, '..');  // <补丁目录>
var DATA_DIR = process.env.GH_CN_DATA_DIR ||
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'gh-desktop-cn');
var CONFIG_PATH = path.join(DATA_DIR, 'config.json');
var CACHE_PATH = path.join(DATA_DIR, 'dict-cache.json');
var META_PATH = path.join(DATA_DIR, 'dict-meta.json');
var LOG_PATH = path.join(DATA_DIR, 'hook.log');
var LOCAL_DICT = path.join(ROOT, 'dict', 'zh-CN.json');
var PRELOAD = path.join(PATCH_DIR, 'preload.js');
var TRANSLATOR = path.join(PATCH_DIR, 'translator.js');

var DEFAULTS = {
  enabled: true,
  // 词典放在仓库里，改词典不需要升级补丁、也不需要重装客户端。
  // 主源走 api.github.com：国内网络下 github.com / raw.githubusercontent.com 的
  // TLS 握手常被重置，而 API 域名稳定；其余地址按序作为备用源。
  dictUrl: 'https://api.github.com/repos/yy123qiuqiu/gh-desktop-cn/contents/dict/zh-CN.json?ref=main',
  dictFallbackUrls: [
    'https://raw.githubusercontent.com/yy123qiuqiu/gh-desktop-cn/main/dict/zh-CN.json',
    'https://cdn.jsdelivr.net/gh/yy123qiuqiu/gh-desktop-cn@main/dict/zh-CN.json'
  ],
  checkIntervalHours: 6,
  logLevel: 'warn',          // silent | warn | info
  forceSandboxInjection: false
};

function log(level, msg) {
  if (DEFAULTS.logLevel === 'silent') return;
  if (level === 'info' && DEFAULTS.logLevel !== 'info') return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    var line = new Date().toISOString() + ' [' + level + '] ' + msg + '\n';
    var size = fs.existsSync(LOG_PATH) ? fs.statSync(LOG_PATH).size : 0;
    if (size > 512 * 1024) fs.writeFileSync(LOG_PATH, line);
    else fs.appendFileSync(LOG_PATH, line);
  } catch (e) { /* 写日志失败绝不影响应用 */ }
}

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return fallback; }
}

var config = Object.assign({}, DEFAULTS, readJson(CONFIG_PATH, {}));
DEFAULTS.logLevel = config.logLevel;

// 只作用于目标进程（判断在 bootstrap 内完成），
// 避免 NODE_OPTIONS 外溢时影响别的 Electron 程序。

function versionFromPath() {
  var m = /[\\/]app-([0-9][0-9.]*)[\\/]/i.exec(String(process.execPath || ''));
  if (m) return m[1];
  try { return require('electron').app.getVersion(); } catch (e) { return '0'; }
}

function httpGet(url, headers, redirects) {
  return new Promise(function (resolve, reject) {
    redirects = redirects || 0;
    if (redirects > 3) return reject(new Error('too many redirects'));
    var req = https.get(url, { headers: headers || {}, timeout: 8000 }, function (res) {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return httpGet(new URL(res.headers.location, url).toString(), headers, redirects + 1).then(resolve, reject);
      }
      if (res.statusCode === 304) {
        res.resume();
        return resolve({ body: null, etag: res.headers.etag || '', notModified: true });
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      var chunks = [];
      res.on('data', function (c) {
        chunks.push(c);
        if (Buffer.concat(chunks).length > 8 * 1024 * 1024) req.destroy(new Error('dictionary too large'));
      });
      res.on('end', function () {
        resolve({ body: Buffer.concat(chunks).toString('utf8'), etag: res.headers.etag || '' });
      });
    });
    req.on('timeout', function () { req.destroy(new Error('timeout')); });
    req.on('error', reject);
  });
}

function validDict(obj) {
  return !!(obj && typeof obj === 'object' && obj.schema === 1 &&
    (obj.static || obj.groups || obj.attributes));
}

var dictState = { dict: null, source: 'none', updatedAt: null, error: null };

// api.github.com 的 contents 端点默认返回 base64 JSON；指定 raw 媒体类型可直接拿到词典原文。
function dictHeaders(url, base) {
  var h = Object.assign({}, base || {});
  if (/api\.github\.com\/repos\/[^/]+\/[^/]+\/contents\//i.test(url)) {
    h['Accept'] = 'application/vnd.github.raw';
    h['X-GitHub-Api-Version'] = '2022-11-28';
  }
  return h;
}

function dictSources() {
  var extra = Array.isArray(config.dictFallbackUrls) ? config.dictFallbackUrls : [];
  return [config.dictUrl].concat(extra).filter(function (u) { return typeof u === 'string' && u; });
}

function loadDict(force) {
  var meta = readJson(META_PATH, {});
  var cache = readJson(CACHE_PATH, null);
  var fresh = meta.checkedAt && (Date.now() - meta.checkedAt < (config.checkIntervalHours || 6) * 3600 * 1000);
  if (!force && fresh && validDict(cache)) {
    dictState.dict = cache;
    dictState.source = 'cache';
    dictState.updatedAt = meta.checkedAt;
    return Promise.resolve(cache);
  }

  var urls = dictSources();
  function attempt(i) {
    if (i >= urls.length) return Promise.reject(new Error('all dictionary sources failed'));
    var url = urls[i];
    var headers = { 'User-Agent': 'gh-desktop-cn-patch' };
    if (i === 0 && meta.etag) headers['If-None-Match'] = meta.etag;
    return httpGet(url, dictHeaders(url, headers)).then(function (res) {
      if (res.notModified && validDict(cache)) {
        return { obj: cache, etag: meta.etag || res.etag, notModified: true, url: url };
      }
      var obj = JSON.parse(res.body);
      if (!validDict(obj)) throw new Error('invalid dictionary schema');
      return { obj: obj, etag: res.etag || '', notModified: false, url: url };
    }).catch(function (err) {
      log('warn', 'dict source failed (' + url + '): ' + err.message);
      return attempt(i + 1);
    });
  }

  return attempt(0).then(function (res) {
    var obj = res.obj;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      if (!res.notModified) fs.writeFileSync(CACHE_PATH, JSON.stringify(obj), 'utf8');
      fs.writeFileSync(META_PATH, JSON.stringify({ checkedAt: Date.now(), etag: res.etag || meta.etag || '' }), 'utf8');
    } catch (e) { log('warn', 'cache write failed: ' + e.message); }
    dictState.dict = obj;
    dictState.source = res.notModified ? 'cache' : 'remote';
    dictState.updatedAt = res.notModified ? meta.checkedAt : Date.now();
    dictState.error = null;
    log('info', 'dictionary loaded from ' + res.url + ', ' + Object.keys(obj.static || {}).length + ' entries');
    return obj;
  }).catch(function (err) {
    dictState.error = err.message;
    log('warn', 'remote dictionary failed: ' + err.message);
    if (validDict(cache)) {
      dictState.dict = cache; dictState.source = 'cache-fallback';
      try { fs.writeFileSync(META_PATH, JSON.stringify({ checkedAt: Date.now(), etag: meta.etag || '' }), 'utf8'); } catch (e) {}
      return cache;
    }
    var local = readJson(LOCAL_DICT, null);
    if (validDict(local)) { dictState.dict = local; dictState.source = 'builtin'; return local; }
    dictState.dict = {}; dictState.source = 'empty';
    return {};
  });
}

function bootstrapSource(dict, version) {
  var translator = '';
  try { translator = fs.readFileSync(TRANSLATOR, 'utf8'); } catch (e) { return ''; }
  return translator + '\n;(function(){\n' +
    'var dict = ' + JSON.stringify(dict) + ';\n' +
    'var meta = ' + JSON.stringify({ version: version, source: dictState.source }) + ';\n' +
    'var t = globalThis.GhCnTranslator.create(dict, meta, document, window);\n' +
    'globalThis.__ghCn = t;\n' +
    'if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function(){ t.start(); });\n' +
    'else t.start();\n' +
    '})();\n';
}

function hookElectron(electron) {
  if (electron.__ghCnHooked) return electron;
  try {
    var ipcMain = electron.ipcMain;
    if (ipcMain && ipcMain.handle) {
      ipcMain.handle('gh-cn:dict', function () { return loadDict(false); });
      ipcMain.handle('gh-cn:meta', function () {
        return { version: versionFromPath(), source: dictState.source, updatedAt: dictState.updatedAt,
                 error: dictState.error, patchDir: ROOT, injector: 'node-options' };
      });
      ipcMain.handle('gh-cn:reload', function () { return loadDict(true); });
      ipcMain.handle('gh-cn:inject-fallback', function (event) {
        loadDict(false).then(function (dict) {
          var src = bootstrapSource(dict, versionFromPath());
          if (src && event.sender && event.sender.executeJavaScript) {
            event.sender.executeJavaScript(src).catch(function () {});
          }
        });
        return true;
      });
    }
    var Original = electron.BrowserWindow;
    if (!Original) return electron;
    var Patched = new Proxy(Original, {
      construct: function (target, args) {
        var opts = args[0] || {};
        var wp = opts.webPreferences || (opts.webPreferences = {});
        var sandbox = !!wp.sandbox || !!config.forceSandboxInjection;
        var originalPreload = wp.preload;
        if (!sandbox) {
          if (originalPreload) process.env.GH_CN_ORIGINAL_PRELOAD = originalPreload;
          else delete process.env.GH_CN_ORIGINAL_PRELOAD;
          wp.preload = PRELOAD;
        }
        var win = Reflect.construct(target, args);
        if (sandbox) {
          // sandbox 模式 preload 没有 Node 权限：改为 dom-ready 时向页面注入翻译器
          win.webContents.on('dom-ready', function () {
            loadDict(false).then(function (dict) {
              var src = bootstrapSource(dict, versionFromPath());
              if (src) win.webContents.executeJavaScript(src).catch(function () {});
            });
          });
        }
        return win;
      }
    });
    try {
      electron.BrowserWindow = Patched;
      Object.defineProperty(electron, '__ghCnHooked', { value: true, configurable: true });
    } catch (e) {
      // electron 导出不可写时，用 Module._load 返回代理对象
      electron = Object.assign({}, electron, { BrowserWindow: Patched, __ghCnHooked: true });
    }
    log('info', 'BrowserWindow hooked; version=' + versionFromPath());
  } catch (e) {
    log('warn', 'hook failed: ' + e.message);
  }
  return electron;
}

function bootstrap() {
  if (!config.enabled) return;
  var exe = String(process.execPath || '').toLowerCase();
  var argv = String((process.argv || []).join(' ')).toLowerCase();
  if (process.env.GH_CN_FORCE !== '1' &&
      exe.indexOf('githubdesktop') === -1 && argv.indexOf('githubdesktop') === -1) return;

  loadDict(false);
  var originalLoad = Module._load;
  Module._load = function (request) {
    var exported = originalLoad.apply(this, arguments);
    if (request === 'electron' && exported && exported.BrowserWindow && !exported.__ghCnHooked) {
      return hookElectron(exported);
    }
    return exported;
  };
  // 有些构建在 _load 之前就缓存了 electron
  try {
    var cached = require.cache[require.resolve('electron')];
    if (cached && cached.exports && cached.exports.BrowserWindow) hookElectron(cached.exports);
  } catch (e) {}
}

bootstrap();

module.exports = { loadDict: loadDict, hookElectron: hookElectron, config: config };
