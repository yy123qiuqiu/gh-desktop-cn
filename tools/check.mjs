/**
 * gh-desktop-cn 自检：词典格式 + JS 语法 + 翻译核心冒烟测试
 * 无需安装任何依赖：node tools/check.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import os from 'node:os';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dictPath = path.join(root, 'dict', 'zh-CN.json');
const T = require(path.join(root, 'src', 'translator.js'));

let failed = 0;
function ok(name, cond, detail) {
  if (cond) console.log('  PASS  ' + name);
  else { failed++; console.log('  FAIL  ' + name + (detail ? ' :: ' + detail : '')); }
}

console.log('== 1. 文件与语法 ==');
const required = ['src/main-hook.js', 'src/preload.js', 'src/translator.js', 'dict/zh-CN.json',
  'tools/install.ps1', 'tools/uninstall.ps1', 'tools/publish.ps1', 'README.md', 'LICENSE'];
for (const f of required) ok('存在 ' + f, fs.existsSync(path.join(root, f)));
for (const f of ['src/main-hook.js', 'src/preload.js', 'src/translator.js']) {
  try { execFileSync(process.execPath, ['--check', path.join(root, f)], { stdio: 'pipe' }); ok('语法 ' + f, true); }
  catch (e) { ok('语法 ' + f, false, String(e.stderr || e.message).slice(0, 300)); }
}

console.log('== 2. 词典格式 ==');
const text = fs.readFileSync(dictPath, 'utf8');
let dict;
try { dict = JSON.parse(text); ok('JSON 可解析', true); }
catch (e) { ok('JSON 可解析', false, e.message); process.exit(1); }

// 重复键扫描（JSON.parse 会静默覆盖重复键，必须单独查）
function duplicateKeys(src) {
  const dup = [];
  const stack = [];
  let inStr = false, str = '', esc = false, i = 0;
  while (i < src.length) {
    const c = src[i];
    if (inStr) {
      if (esc) { str += c; esc = false; }
      else if (c === '\\') esc = true;
      else if (c === '"') {
        inStr = false;
        let j = i + 1;
        while (j < src.length && /\s/.test(src[j])) j++;
        if (src[j] === ':' && stack.length && stack[stack.length - 1].type === 'o') {
          const top = stack[stack.length - 1];
          if (top.keys.has(str)) dup.push(str);
          top.keys.add(str);
        }
        str = '';
      } else str += c;
    } else {
      if (c === '"') { inStr = true; str = ''; }
      else if (c === '{') stack.push({ type: 'o', keys: new Set() });
      else if (c === '[') stack.push({ type: 'a', keys: null });
      else if (c === '}' || c === ']') stack.pop();
    }
    i++;
  }
  return dup;
}
const dup = duplicateKeys(text);
ok('无重复键', dup.length === 0, dup.join(', '));
ok('schema 为 1', dict.schema === 1);
ok('包含中文词条', Object.keys(dict.static || {}).length > 100,
  '当前 ' + Object.keys(dict.static || {}).length + ' 条');
ok('maxTextLength 合理', Number(dict.maxTextLength) > 0);

const badValues = [];
function checkMap(map, where) {
  if (!map) return;
  for (const [k, v] of Object.entries(map)) {
    if (typeof v !== 'string' || !v.trim()) badValues.push(where + '.' + k);
  }
}
checkMap(dict.static, 'static');
checkMap(dict.phrases, 'phrases');
for (const [attr, map] of Object.entries(dict.attributes || {})) checkMap(map, 'attributes.' + attr);
for (const g of dict.groups || []) { checkMap(g.static, 'groups.' + g.name + '.static'); checkMap(g.phrases, 'groups.' + g.name + '.phrases'); }
ok('所有词条值为非空字符串', badValues.length === 0, badValues.slice(0, 5).join(', '));

const badRegex = [];
for (const r of dict.regex || []) {
  try { new RegExp(r.pattern, r.flags || ''); if (typeof r.replace !== 'string') badRegex.push(r.pattern); }
  catch (e) { badRegex.push(r.pattern + ' (' + e.message + ')'); }
}
ok('正则规则合法', badRegex.length === 0, badRegex.join(', '));
ok('属性翻译项合法', ['placeholder', 'aria-label', 'title'].every(a => !dict.attributes || !dict.attributes[a] || typeof dict.attributes[a] === 'object'));
ok('排除选择器为数组', Array.isArray(dict.excludeSelectors || []));
for (const g of dict.groups || []) {
  let good = true;
  try { T.matchesRange('3.4.0', g.versionRange || '*'); T.matchesRange('2.9.0', g.versionRange || '*'); }
  catch (e) { good = false; }
  ok('版本范围 ' + (g.versionRange || '*') + ' 有效', good);
}

console.log('== 3. 版本适配 ==');
ok('>=3.0 匹配 3.4.0', T.matchesRange('3.4.0', '>=3.0'));
ok('>=3.0 不匹配 2.9.0', !T.matchesRange('2.9.0', '>=3.0'));
ok('* 匹配任意版本', T.matchesRange('99.1', '*'));
ok('>=3.0 <4.0 范围', T.matchesRange('3.9', '>=3.0 <4.0') && !T.matchesRange('4.0', '>=3.0 <4.0'));
ok('3.4.x 前缀', T.matchesRange('3.4.12', '3.4.x') && !T.matchesRange('3.5.0', '3.4.x'));

console.log('== 4. 翻译核心冒烟（模拟 DOM） ==');
class N {
  constructor(type, value) {
    this.nodeType = type;
    this.nodeValue = type === 3 ? String(value) : null;
    this.childNodes = [];
    this.parentElement = null;
    this.tagName = 'DIV';
    this.attrs = {};
    this.selectors = [];
    this.isContentEditable = false;
  }
  append(child) { child.parentElement = this; this.childNodes.push(child); return child; }
  getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
  setAttribute(n, v) { this.attrs[n] = v; }
  matches(sel) { return this.selectors.includes(sel); }
  querySelectorAll() {
    const out = [];
    const walk = (n) => {
      if (n.nodeType === 1 && (n.attrs.placeholder || n.attrs['aria-label'] || n.attrs.title)) out.push(n);
      for (const c of n.childNodes) walk(c);
    };
    walk(this);
    return out;
  }
}
function el(tag, text, attrs, selectors) {
  const e = new N(1);
  e.tagName = tag.toUpperCase();
  if (attrs) e.attrs = Object.assign({}, attrs);
  if (selectors) e.selectors = selectors;
  if (text != null) e.append(new N(3, text));
  return e;
}
function makeDom() {
  const html = new N(1), body = new N(1);
  html.append(body);
  const documentElement = html;
  const doc = {
    documentElement, body, readyState: 'complete',
    createTreeWalker(node) {
      const list = [];
      const walk = (n) => { if (n.nodeType === 3) list.push(n); else for (const c of n.childNodes) walk(c); };
      walk(node);
      let i = -1;
      return { nextNode() { i++; return i < list.length ? list[i] : null; } };
    },
    addEventListener() {}
  };
  const observers = [];
  class MutationObserver { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} disconnect() {} }
  const win = { MutationObserver, requestAnimationFrame: (fn) => fn() };
  return { doc, win, body, observers };
}

const env = makeDom();
env.body.append(el('div', 'Current Branch'));
env.body.append(el('button', 'Commit', { 'aria-label': 'Close' }));
env.body.append(el('div', 'Changes', null, ['.diff-content']));
env.body.append(el('div', 'Filter', { placeholder: 'Filter' }));
const pre = el('pre', 'Changes');
env.body.append(pre);
const input = el('input', 'Changes');
env.body.append(input);
const skipped = el('div', 'History', null, ['[data-testid]']);
env.body.append(skipped);
const chinese = el('div', '已经是中文');
env.body.append(chinese);
const longText = el('div', 'This is a very long commit message that should never be translated by the phrase layer at all');
env.body.append(longText);

const t = T.create(dict, { version: '3.4.0' }, env.doc, env.win);
t.start();
const all = [];
(function collect(n) { if (n.nodeType === 3) all.push(n); else for (const c of n.childNodes) collect(c); })(env.body);
const find = (v) => all.find(n => n.nodeValue === v);

ok('精确匹配 Current Branch -> 当前分支', !!find('当前分支'));
ok('属性 aria-label Close -> 关闭', env.body.childNodes[1].getAttribute('aria-label') === '关闭');
ok('属性 placeholder Filter -> 筛选', env.body.childNodes[3].getAttribute('placeholder') === '筛选');
ok('排除 .diff-content 未翻译', env.body.childNodes[2].childNodes[0].nodeValue === 'Changes');
ok('排除 pre 未翻译', pre.childNodes[0].nodeValue === 'Changes');
ok('排除 input 未翻译', input.childNodes[0].nodeValue === 'Changes');
ok('排除 [data-testid] 未翻译', skipped.childNodes[0].nodeValue === 'History');
ok('中文文本保持不变', chinese.childNodes[0].nodeValue === '已经是中文');
ok('长文本不被短语层改写', longText.childNodes[0].nodeValue.startsWith('This is a very long'));
ok('MutationObserver 已挂载', env.observers.length === 1);

// 模拟 React 局部刷新：新增节点、文本回退、属性变化
const added = el('span', 'Preview');
env.body.append(added);
const relapsed = env.body.childNodes[0].childNodes[0];
relapsed.nodeValue = 'Current Branch';
env.observers[0].cb([
  { type: 'childList', addedNodes: [added], target: env.body },
  { type: 'characterData', target: relapsed },
  { type: 'attributes', target: env.body.childNodes[1], attributeName: 'aria-label' }
]);
ok('动态新增节点被翻译 (>=3.0 组)', added.childNodes[0].nodeValue === '预览');
ok('React 重渲染回英文后自动再翻', relapsed.nodeValue === '当前分支');

ok('正则 3 days ago -> 3 天前', t.translateText('3 days ago').value === '3 天前');
ok('正则 5 changed files -> 5 个文件已更改', t.translateText('5 changed files').value === '5 个文件已更改');
const t2 = T.create(dict, { version: '2.9.0' }, env.doc, env.win);
ok('低版本不加载 3.x 词条', t2.translateText('Preview').value === 'Preview');
ok('统计已记录命中', t.stats.text > 0 && t.stats.attribute > 0,
  'text=' + t.stats.text + ' attr=' + t.stats.attribute);

console.log('== 5. 启动注入链路（隔离子进程模拟 Electron） ==');
let hookOk = false, hookDetail = '';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ghcn-hook-'));
try {
  fs.writeFileSync(path.join(tmp, 'dict-cache.json'), JSON.stringify(dict));
  fs.writeFileSync(path.join(tmp, 'dict-meta.json'), JSON.stringify({ checkedAt: Date.now(), etag: '' }));
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({
    enabled: true, dictUrl: 'https://example.invalid/dict.json', checkIntervalHours: 6, logLevel: 'silent'
  }));
  const mock = path.join(tmp, 'mock.js');
  fs.writeFileSync(mock, `
    const Module = require('module');
    const orig = Module._load;
    const handlers = {};
    const fake = {
      ipcMain: { handle: (n, fn) => { handlers[n] = fn; } },
      BrowserWindow: class { constructor(o) { this.o = o; this.webContents = { on(){}, executeJavaScript(){ return Promise.resolve(); } }; } }
    };
    Module._load = function (r) { if (r === 'electron') return fake; return orig.apply(this, arguments); };
    globalThis.__handlers = handlers;
  `);
  const probe = path.join(tmp, 'probe.js');
  fs.writeFileSync(probe, `
    const assert = require('assert');
    require(${JSON.stringify(mock)});
    require(${JSON.stringify(path.join(root, 'src', 'main-hook.js'))});
    const electron = require('electron');
    assert(electron.__ghCnHooked, 'BrowserWindow 未被代理');
    for (const n of ['gh-cn:dict','gh-cn:meta','gh-cn:reload','gh-cn:inject-fallback']) {
      assert(globalThis.__handlers[n], '缺少 IPC handler ' + n);
    }
    const win = new electron.BrowserWindow({ webPreferences: { preload: '/orig/preload.js' } });
    const p = win.o.webPreferences.preload;
    assert(/src[\\\\/]preload\\.js$/.test(p), 'preload 未注入: ' + p);
    assert(process.env.GH_CN_ORIGINAL_PRELOAD === '/orig/preload.js', '原 preload 未保留');
    console.log('HOOK_OK');
  `);
  const out = execFileSync(process.execPath, [probe], {
    env: Object.assign({}, process.env, { GH_CN_FORCE: '1', GH_CN_DATA_DIR: tmp }),
    encoding: 'utf8', timeout: 20000
  });
  hookOk = out.includes('HOOK_OK');
  hookDetail = out.trim().slice(0, 200);
} catch (e) {
  hookDetail = String(e.stderr || e.message).trim().slice(0, 300);
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
}
ok('NODE_OPTIONS 注入 / IPC / preload 代理', hookOk, hookDetail);

console.log('');
if (failed) { console.log('自检失败 ' + failed + ' 项'); process.exit(1); }
console.log('自检全部通过：' + Object.keys(dict.static).length + ' 条静态词条，' +
  (dict.groups || []).length + ' 个版本分组，' + (dict.regex || []).length + ' 条正则规则。');
