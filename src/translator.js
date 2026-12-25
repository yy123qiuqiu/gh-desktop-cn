/*
 * gh-desktop-cn / translator.js
 * 纯翻译逻辑，不依赖 Electron，也不依赖构建工具。
 * 三种加载方式：
 *   1. Node（自检/工具）：const T = require('./translator.js')
 *   2. Electron preload ：const T = require('./translator.js')
 *   3. 注入页面 world  ：直接把本文件源码注入，使用 globalThis.GhCnTranslator
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GhCnTranslator = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var ATTRS = ['placeholder', 'aria-label', 'title'];
  var SKIP_TAGS = {
    SCRIPT: 1, STYLE: 1, CODE: 1, PRE: 1, TEXTAREA: 1, INPUT: 1,
    SELECT: 1, OPTION: 1, SVG: 1, MATH: 1, NOSCRIPT: 1, TEMPLATE: 1,
    IFRAME: 1, CANVAS: 1
  };
  var DEFAULT_EXCLUDE = [
    '[contenteditable="true"]',
    '[data-gh-cn-skip]',
    '.markdown-body',
    '.cm-editor',
    '.monaco-editor',
    'pre', 'code'
  ];

  function parseVersion(v) {
    return String(v || '0').replace(/[^0-9.].*$/, '').split('.')
      .map(function (n) { return parseInt(n, 10) || 0; });
  }

  function compareVersion(a, b) {
    var x = parseVersion(a), y = parseVersion(b);
    for (var i = 0; i < Math.max(x.length, y.length); i++) {
      var d = (x[i] || 0) - (y[i] || 0);
      if (d !== 0) return d > 0 ? 1 : -1;
    }
    return 0;
  }

  // 支持 "*"、">=3.4"、"<4.0"、">=3.4 <4.0"、"3.4.x"
  function matchesRange(version, range) {
    if (!range || range === '*') return true;
    var parts = String(range).trim().split(/\s+/);
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      var m = /^(>=|<=|>|<|=)?([0-9][0-9.]*x?)$/.exec(p);
      if (!m) return false;
      var op = m[1] || '=';
      var target = m[2];
      if (/x$/i.test(target)) {
        var prefix = target.replace(/x$/i, '').replace(/\.$/, '');
        if (String(version).indexOf(prefix + '.') !== 0) return false;
        continue;
      }
      var c = compareVersion(version, target);
      if (op === '>=' && c < 0) return false;
      if (op === '<=' && c > 0) return false;
      if (op === '>' && c <= 0) return false;
      if (op === '<' && c >= 0) return false;
      if (op === '=' && c !== 0) return false;
    }
    return true;
  }

  function compileRegex(list) {
    var out = [];
    (list || []).forEach(function (item) {
      try {
        out.push({
          re: new RegExp(item.pattern, item.flags || ''),
          replace: item.replace,
          scope: item.scope || 'text'
        });
      } catch (e) { /* 词典里的坏正则直接忽略，不影响应用 */ }
    });
    return out;
  }

  /**
   * 把词典按客户端版本合并成运行时规则。
   * 词典结构见 dict/schema.md。
   */
  function buildRules(dict, version) {
    var exact = Object.create(null);
    var phrases = [];
    var attributes = Object.create(null);
    var excludes = DEFAULT_EXCLUDE.slice();
    ATTRS.forEach(function (a) { attributes[a] = Object.create(null); });

    function absorb(entry) {
      if (!entry) return;
      if (entry.static) Object.assign(exact, entry.static);
      if (entry.phrases) {
        Object.keys(entry.phrases).forEach(function (k) {
          phrases.push([k, entry.phrases[k]]);
        });
      }
      if (entry.attributes) {
        ATTRS.forEach(function (a) {
          if (entry.attributes[a]) Object.assign(attributes[a], entry.attributes[a]);
        });
      }
      if (entry.excludeSelectors) {
        entry.excludeSelectors.forEach(function (s) { if (excludes.indexOf(s) < 0) excludes.push(s); });
      }
    }

    absorb(dict);
    (dict.groups || []).forEach(function (g) {
      if (matchesRange(version, g.versionRange || '*')) absorb(g);
    });
    // 长词优先，避免短词先命中导致长句被截断
    phrases.sort(function (a, b) { return b[0].length - a[0].length; });

    return {
      version: version,
      exact: exact,
      phrases: phrases,
      attributes: attributes,
      excludeSelectors: excludes,
      regex: compileRegex(dict.regex),
      maxTextLength: dict.maxTextLength || 120,
      phraseMaxLength: dict.phraseMaxLength || 60,
      translateAttributes: dict.translateAttributes !== false
    };
  }

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function applyRegex(text, regex) {
    var changed = false;
    for (var i = 0; i < regex.length; i++) {
      var r = regex[i];
      if (r.scope !== 'text') continue;
      if (r.re.test(text)) {
        text = text.replace(r.re, r.replace);
        changed = true;
      }
      r.re.lastIndex = 0;
    }
    return { value: text, changed: changed };
  }

  /** 翻译一段纯文本，返回 {value, changed, hit} */
  function translateText(raw, rules) {
    if (raw == null) return { value: raw, changed: false, hit: null };
    var text = String(raw);
    var trimmed = text.trim();
    if (!trimmed || trimmed.length > rules.maxTextLength) {
      return { value: text, changed: false, hit: null };
    }
    // 已含中文则不再处理，避免重复替换
    if (/[\u3400-\u9fff]/.test(trimmed)) {
      var rx = applyRegex(text, rules.regex);
      return { value: rx.value, changed: rx.changed, hit: null };
    }
    if (Object.prototype.hasOwnProperty.call(rules.exact, trimmed)) {
      return {
        value: text.replace(trimmed, rules.exact[trimmed]),
        changed: true,
        hit: trimmed
      };
    }
    var result = text, changed = false, hit = null;
    // 短语替换只作用于短界面文案，长文本（提交信息等用户内容）不动
    if (trimmed.length > rules.phraseMaxLength) {
      var longRx = applyRegex(result, rules.regex);
      return { value: longRx.value, changed: longRx.changed, hit: null };
    }
    for (var i = 0; i < rules.phrases.length; i++) {
      var p = rules.phrases[i];
      var re = new RegExp('(^|\\b)' + escapeRegExp(p[0]) + '($|\\b)', 'g');
      if (re.test(result)) {
        result = result.replace(re, function (m, a, b) { return a + p[1] + b; });
        changed = true;
        hit = hit || p[0];
      }
    }
    if (!changed) {
      var rx2 = applyRegex(result, rules.regex);
      result = rx2.value;
      changed = rx2.changed;
    }
    return { value: result, changed: changed, hit: hit };
  }

  function isCjk(s) { return /[\u3400-\u9fff]/.test(String(s || '')); }

  /**
   * 创建翻译器。doc 为 Document 对象，win 为对应的 Window（可选）。
   */
  function create(dict, meta, doc, win) {
    meta = meta || {};
    var rules = buildRules(dict || {}, meta.version || '0');
    var w = win || (typeof window !== 'undefined' ? window : null);
    var nodeCache = new WeakMap();
    var attrCache = new WeakMap();
    var stats = { text: 0, attribute: 0, skipped: 0, hits: Object.create(null) };
    var queue = [];
    var scheduled = false;
    var stopped = false;

    function isSkipped(node) {
      var el = node && node.nodeType === 1 ? node : (node && node.parentElement);
      while (el && el.nodeType === 1) {
        if (SKIP_TAGS[el.tagName]) { stats.skipped++; return true; }
        if (el.isContentEditable) { stats.skipped++; return true; }
        for (var i = 0; i < rules.excludeSelectors.length; i++) {
          try { if (el.matches(rules.excludeSelectors[i])) { stats.skipped++; return true; } }
          catch (e) { /* 选择器不合法就忽略 */ }
        }
        el = el.parentElement;
      }
      return false;
    }

    function translateNode(node) {
      if (!node || node.nodeType !== 3) return;
      if (nodeCache.get(node) === node.nodeValue) return;
      if (isSkipped(node)) return;
      var r = translateText(node.nodeValue, rules);
      if (r.changed && r.value !== node.nodeValue) {
        node.nodeValue = r.value;
        stats.text++;
        if (r.hit) stats.hits[r.hit] = (stats.hits[r.hit] || 0) + 1;
      }
      nodeCache.set(node, node.nodeValue);
    }

    function translateAttributes(el) {
      if (!rules.translateAttributes || !el || el.nodeType !== 1) return;
      if (isSkipped(el)) return;
      ATTRS.forEach(function (name) {
        var map = rules.attributes[name];
        if (!map) return;
        var value = el.getAttribute(name);
        if (!value || isCjk(value)) return;
        var cache = attrCache.get(el) || {};
        if (cache[name] === value) return;
        var key = value.trim();
        var next = Object.prototype.hasOwnProperty.call(map, key)
          ? value.replace(key, map[key])
          : translateText(value, rules).value;
        if (next !== value) {
          el.setAttribute(name, next);
          stats.attribute++;
        }
        cache[name] = el.getAttribute(name);
        attrCache.set(el, cache);
      });
    }

    function walk(node) {
      if (!node) return;
      if (node.nodeType === 3) { translateNode(node); return; }
      if (node.nodeType !== 1) return;
      translateAttributes(node);
      var walker = doc.createTreeWalker(node, 4 /* NodeFilter.SHOW_TEXT */, null, false);
      var n;
      while ((n = walker.nextNode())) translateNode(n);
      // 子树里的属性也要处理
      if (node.querySelectorAll) {
        var els = node.querySelectorAll('[' + ATTRS.join('],[') + ']');
        for (var i = 0; i < els.length; i++) translateAttributes(els[i]);
      }
    }

    function flush() {
      scheduled = false;
      var batch = queue;
      queue = [];
      for (var i = 0; i < batch.length; i++) walk(batch[i]);
    }

    function schedule(node) {
      if (stopped) return;
      if (queue.length < 4000) queue.push(node);
      if (!scheduled) {
        scheduled = true;
        var defer = w && w.requestAnimationFrame
          ? w.requestAnimationFrame.bind(w)
          : function (fn) { return setTimeout(fn, 16); };
        defer(flush);
      }
    }

    function onMutations(list) {
      for (var i = 0; i < list.length; i++) {
        var m = list[i];
        if (m.type === 'characterData') schedule(m.target);
        else if (m.type === 'childList') {
          for (var j = 0; j < m.addedNodes.length; j++) schedule(m.addedNodes[j]);
        } else if (m.type === 'attributes') {
          translateAttributes(m.target);
        }
      }
    }

    var observer = null;
    function start() {
      if (observer || !doc || !doc.documentElement) return;
      observer = new (w ? w.MutationObserver : MutationObserver)(onMutations);
      observer.observe(doc.documentElement, {
        childList: true, subtree: true, characterData: true,
        attributes: true, attributeFilter: ATTRS
      });
      walk(doc.body || doc.documentElement);
    }
    function stop() { stopped = true; if (observer) { observer.disconnect(); observer = null; } }
    function rescan() { if (doc && doc.body) walk(doc.body); }

    return {
      start: start,
      stop: stop,
      rescan: rescan,
      translateText: function (s) { return translateText(s, rules); },
      rules: rules,
      stats: stats
    };
  }

  return {
    create: create,
    buildRules: buildRules,
    translateText: translateText,
    matchesRange: matchesRange,
    compareVersion: compareVersion
  };
});
