/*
 * gh-desktop-cn / preload.js
 * 由 main-hook.js 注入到 GitHub Desktop 的 BrowserWindow.webPreferences.preload。
 * 只使用 Electron 提供的有限 API 与 DOM，不改动业务代码。
 */
'use strict';

(function () {
  var electron = require('electron');
  var ipcRenderer = electron.ipcRenderer;
  var contextBridge = electron.contextBridge;

  // 保留 GitHub Desktop 自带的 preload，避免破坏原有功能
  try {
    if (typeof process !== 'undefined' && process.env && process.env.GH_CN_ORIGINAL_PRELOAD) {
      require(process.env.GH_CN_ORIGINAL_PRELOAD);
    }
  } catch (e) { /* 原 preload 加载失败也不能阻断窗口 */ }

  var Translator = null;
  try { Translator = require('./translator'); } catch (e) { Translator = null; }

  function init() {
    return Promise.all([
      ipcRenderer.invoke('gh-cn:dict'),
      ipcRenderer.invoke('gh-cn:meta')
    ]).then(function (values) {
      var dict = values[0] || {};
      var meta = values[1] || {};
      if (!Translator) {
        // sandbox / 受限 preload：让主进程改为向页面注入翻译器
        return ipcRenderer.invoke('gh-cn:inject-fallback');
      }
      var t = Translator.create(dict, meta, document, window);
      globalThis.__ghCn = t;
      var start = function () {
        try { t.start(); } catch (e) { /* 单个页面失败不影响应用 */ }
      };
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
      } else start();

      try {
        contextBridge.exposeInMainWorld('ghCn', {
          version: meta.version,
          dictSource: meta.source,
          rescan: function () { return t.rescan(); },
          reload: function () { return ipcRenderer.invoke('gh-cn:reload'); },
          stats: function () { return JSON.parse(JSON.stringify(t.stats)); }
        });
      } catch (e) { /* 页面已有同名对象时忽略 */ }
    }).catch(function () {
      // 词典或 IPC 异常时保持英文界面，绝不影响 GitHub Desktop 启动
    });
  }

  init();
})();
