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
      maxTextLength: dict.maxTextLength || 400,
      phraseMaxLength: dict.phraseMaxLength || 60,
      translateAttributes: dict.translateAttributes !== false,
      // 默认关闭“短语局部替换”：把 "Clone repository…" 拆成 "克隆 repository…"
      // 这类半中半英的效果比不翻更糟。整句匹配走 static，动态文案走 regex。
      // 确有需要时可在词典里显式写 "allowPartialPhrases": true 打开。
      allowPartialPhrases: dict.allowPartialPhrases === true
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

  /** 翻译一段纯文本，返回 {value, changed, hit}；opts.phrases=false 强制禁用局部替换 */
  function translateText(raw, rules, opts) {
    if (raw == null) return { value: raw, changed: false, hit: null };
    var text = String(raw);
    var trimmed = text.trim();
    if (!trimmed || trimmed.length > rules.maxTextLength) {
      return { value: text, changed: false, hit: null };
    }
    // 正则一律在 trim 后的文本上跑（DOM 文本常带缩进/换行），再补回两侧空白
    var lead = text.slice(0, text.indexOf(trimmed));
    var trail = text.slice(lead.length + trimmed.length);
    // 已含中文则不再处理，避免重复替换
    if (/[\u3400-\u9fff]/.test(trimmed)) {
      var rx = applyRegex(trimmed, rules.regex);
      return { value: lead + rx.value + trail, changed: rx.changed, hit: null };
    }
    if (Object.prototype.hasOwnProperty.call(rules.exact, trimmed)) {
      return {
        value: text.replace(trimmed, rules.exact[trimmed]),
        changed: true,
        hit: trimmed
      };
    }
    var result = text, changed = false, hit = null;
    // 整句未命中时先尝试正则（计数、时间、动态模板等）
    var onlyRegex = function () {
      var rx1 = applyRegex(trimmed, rules.regex);
      return { value: lead + rx1.value + trail, changed: rx1.changed, hit: null };
    };
    var usePhrases = rules.allowPartialPhrases && !(opts && opts.phrases === false);
    // 短语替换只作用于短界面文案，长文本（提交信息等用户内容）不动
    if (!usePhrases || trimmed.length > rules.phraseMaxLength) {
      return onlyRegex();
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

    function isSkipped(node, forAttr) {
      var el = node && node.nodeType === 1 ? node : (node && node.parentElement);
      while (el && el.nodeType === 1) {
        // 输入框里的文字不翻，但它的 placeholder / aria-label / title 属性要翻
        var allowFormControl = forAttr && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'OPTION' || el.tagName === 'SELECT');
        if (SKIP_TAGS[el.tagName] && !allowFormControl) { stats.skipped++; return true; }
        if (el.isContentEditable) { stats.skipped++; return true; }
        for (var i = 0; i < rules.excludeSelectors.length; i++) {
          try { if (el.matches(rules.excludeSelectors[i])) { stats.skipped++; return true; } }
          catch (e) { /* 选择器不合法就忽略 */ }
        }
        el = el.parentElement;
      }
      return false;
    }

    // AccessText 组件把 "&File" 拆成 sr-only("File") + aria-hidden 的 access-key("F") + aria-hidden("ile")。
    // 只翻 sr-only 不改可见部分就会出现“读屏是中文、眼睛看是英文”。这里识别这种结构，
    // 给外层打标记并由注入的样式隐藏 aria-hidden 片段、把 sr-only 文字直接显示出来。
    function hasClass(el, name) {
      return !!(el && el.classList && el.classList.contains(name));
    }

    function accessKeyWrapper(parent) {
      if (!hasClass(parent, 'sr-only')) return null;
      var w = parent.parentElement;
      if (!w) return null;
      for (var c = w.firstElementChild; c; c = c.nextElementSibling) {
        if (hasClass(c, 'access-key')) return w;
      }
      return null;
    }

    function isAccessKeyFragment(parent) {
      var hidden = parent && parent.closest ? parent.closest('[aria-hidden="true"]') : null;
      if (!hidden || !hidden.parentElement) return false;
      var hasSr = false, hasAk = false;
      for (var c = hidden.parentElement.firstElementChild; c; c = c.nextElementSibling) {
        if (hasClass(c, 'sr-only')) hasSr = true;
        if (hasClass(c, 'access-key')) hasAk = true;
      }
      return hasSr && hasAk;
    }

    function translateNode(node) {
      if (!node || node.nodeType !== 3) return;
      if (nodeCache.get(node) === node.nodeValue) return;
      var parent = node.parentElement;
      var wrapper = accessKeyWrapper(parent);
      if (wrapper) {
        // 菜单/按钮的无障碍完整文本：整句翻译（或按正则），并切到可见
        if (wrapper.getAttribute('data-gh-cn-keyed') !== '1') {
          wrapper.setAttribute('data-gh-cn-keyed', '1');
        }
        if (isSkipped(node)) return;
        var rk = translateText(node.nodeValue, rules, { phrases: false });
        if (rk.changed && rk.value !== node.nodeValue) {
          node.nodeValue = rk.value;
          stats.text++;
          if (rk.hit) stats.hits[rk.hit] = (stats.hits[rk.hit] || 0) + 1;
        }
        nodeCache.set(node, node.nodeValue);
        return;
      }
      // 可见的快捷键拆分片段不再单独翻译，统一显示上面的完整译文
      if (isAccessKeyFragment(parent)) return;
      // 普通段落：若整段（可能由多个相邻文本节点拼成）能整句命中词典，直接整体替换
      if (parent && parent.children.length === 0 && translateWholeTextElement(parent)) return;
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
      if (isSkipped(el, true)) return;
      ATTRS.forEach(function (name) {
        var map = rules.attributes[name];
        if (!map) return;
        var value = el.getAttribute(name);
        if (!value || isCjk(value)) return;
        var cache = attrCache.get(el) || {};
        if (cache[name] === value) return;
        var key = value.trim();
        // 属性只认整句/正则，不做局部短语替换，避免出现 “Refresh the list of 仓库”
        var next = Object.prototype.hasOwnProperty.call(map, key)
          ? value.replace(key, map[key])
          : translateText(value, rules, { phrases: false }).value;
        if (next !== value) {
          el.setAttribute(name, next);
          stats.attribute++;
        }
        cache[name] = el.getAttribute(name);
        attrCache.set(el, cache);
      });
    }

    // React / 模板会把一句完整文案拆成多个相邻文本节点（例如 "Show ... the " + "system tray" + "."）。
    // 对只含文本子节点的元素先按“整段文本”查一次词典，命中就整体替换，避免逐节点翻译漏句。
    var wholeState = new WeakMap();

    function translateWholeTextElement(el) {
      if (!el || el.nodeType !== 1 || el.children.length !== 0) return false;
      // 只收集文本子节点（children 为空时可能还夹着注释节点）
      var texts = [];
      for (var c = el.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) texts.push(c);
      }
      if (!texts.length) return false;
      var raw = '';
      for (var ti = 0; ti < texts.length; ti++) raw += texts[ti].nodeValue;
      if (!raw) return false;
      var trimmed = raw.trim();
      if (!trimmed || trimmed.length > rules.maxTextLength) return false;
      var st = wholeState.get(el);
      if (st) {
        var sameNodes = st.nodes.length === texts.length;
        for (var k = 0; sameNodes && k < texts.length; k++) {
          if (st.nodes[k] !== texts[k]) sameNodes = false;
        }
        if (!sameNodes) {
          wholeState.delete(el);
          st = null;
        } else if (raw === st.value) {
          return true; // 仍是我们的译文，无需再动
        } else {
          // React 有时会把原始片段写回尾节点（首个节点仍是我们的译文），
          // 这时把尾节点清空即可，不能让“中文译文 + 原文尾巴”同时显示。
          var tailOk = true, tailNow = '';
          for (var ti2 = 1; ti2 < texts.length; ti2++) {
            var tv = texts[ti2].nodeValue;
            tailNow += tv;
            if (tv !== '' && tv !== st.orig[ti2]) tailOk = false;
          }
          if (tailOk && raw === st.value + tailNow) {
            texts[0].nodeValue = st.value;
            nodeCache.set(texts[0], st.value);
            for (var rj = 1; rj < texts.length; rj++) {
              texts[rj].nodeValue = '';
              nodeCache.set(texts[rj], '');
            }
            return true;
          }
          // 否则把被它写回的片段还原成原文再判断
          var cand = '';
          for (var ci = 0; ci < texts.length; ci++) {
            var cv = texts[ci].nodeValue;
            cand += (cv === '' || cv === st.orig[ci]) ? st.orig[ci] : cv;
          }
          if (cand === st.orig.join('')) {
            // 只是被写回了原文：把译文重新放回去，避免“半句中文半句英文”
            texts[0].nodeValue = st.value;
            nodeCache.set(texts[0], st.value);
            for (var ri = 1; ri < texts.length; ri++) {
              texts[ri].nodeValue = '';
              nodeCache.set(texts[ri], '');
            }
            return true;
          }
          wholeState.delete(el);
          st = null;
          raw = cand;
          trimmed = raw.trim();
          if (!trimmed || trimmed.length > rules.maxTextLength) return false;
        }
      }
      if (!Object.prototype.hasOwnProperty.call(rules.exact, trimmed)) return false;
      if (isSkipped(el)) return false;
      var r = translateText(raw, rules, { phrases: false });
      if (!r.changed || r.value === raw) return false;
      // 必须原地改 nodeValue，不能 el.textContent = ...：
      // 1) 替换文本节点会让正在遍历的 TreeWalker 提前终止，后面的文案全都漏掉；
      // 2) React 持有原文本节点引用，节点被移除后它的后续更新会写到已脱离文档的节点上，
      //    界面就会退回英文。
      var orig = [];
      for (var oi = 0; oi < texts.length; oi++) orig.push(texts[oi].nodeValue);
      wholeState.set(el, { nodes: texts.slice(), orig: orig, value: r.value });
      texts[0].nodeValue = r.value;
      nodeCache.set(texts[0], r.value);
      for (var tj = 1; tj < texts.length; tj++) {
        texts[tj].nodeValue = '';
        nodeCache.set(texts[tj], '');
      }
      stats.text++;
      if (r.hit) stats.hits[r.hit] = (stats.hits[r.hit] || 0) + 1;
      return true;
    }

    function walk(node) {
      if (!node) return;
      if (node.nodeType === 3) { translateNode(node); return; }
      if (node.nodeType !== 1) return;
      translateAttributes(node);
      if (translateWholeTextElement(node)) return;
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
        if (m.type === 'characterData') {
          schedule(m.target);
          var pe = m.target.parentElement;
          if (pe && pe.children.length === 0) schedule(pe);
        } else if (m.type === 'childList') {
          for (var j = 0; j < m.addedNodes.length; j++) schedule(m.addedNodes[j]);
        } else if (m.type === 'attributes') {
          translateAttributes(m.target);
        }
      }
    }

    var STYLE_ID = 'gh-cn-keyed-style';
    function injectStyle() {
      if (!doc || doc.getElementById(STYLE_ID)) return;
      var host = doc.head || doc.documentElement;
      if (!host) return;
      var style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent =
        '[data-gh-cn-keyed]>.sr-only{position:static!important;width:auto!important;height:auto!important;' +
        'margin:0!important;padding:0!important;overflow:visible!important;clip:auto!important;' +
        'clip-path:none!important;white-space:normal!important}' +
        '[data-gh-cn-keyed]>[aria-hidden=\"true\"]{display:none!important}';
      host.appendChild(style);
    }

    var observer = null;
    function start() {
      if (observer || !doc || !doc.documentElement) return;
      injectStyle();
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
