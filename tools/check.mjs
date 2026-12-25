/**
 * gh-desktop-cn 自检：词典格式 + JS 语法 + 翻译核心冒烟测试
 * 无需安装任何依赖：node tools/check.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';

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
const required = ['src/injector.mjs', 'src/translator.js', 'dict/zh-CN.json', 'dict/schema.md',
  'tools/install.ps1', 'tools/uninstall.ps1', 'tools/push-via-api.mjs', 'README.md', 'LICENSE',
  '.github/workflows/validate.yml'];
for (const f of required) ok('存在 ' + f, fs.existsSync(path.join(root, f)));
for (const f of ['src/injector.mjs', 'src/translator.js']) {
  try { execFileSync(process.execPath, ['--check', path.join(root, f)], { stdio: 'pipe' }); ok('语法 ' + f, true); }
  catch (e) { ok('语法 ' + f, false, String(e.stderr || e.message).slice(0, 300)); }
}
// 旧方案（NODE_OPTIONS --require）在 Electron 打包应用上会被丢弃，不应再留在本仓库
for (const f of ['src/main-hook.js', 'src/preload.js']) {
  ok('旧方案文件已移除 ' + f, !fs.existsSync(path.join(root, f)));
}

console.log('== 1b. CDP 注入器静态检查 ==');
const injector = fs.readFileSync(path.join(root, 'src', 'injector.mjs'), 'utf8');
const install = fs.readFileSync(path.join(root, 'tools', 'install.ps1'), 'utf8');
ok('默认调试端口 9222', /debugPort:\s*9222/.test(injector));
ok('注入器用 CDP 新文档脚本', /Page\.addScriptToEvaluateOnNewDocument/.test(injector));
ok('屏蔽渲染进程的 CommonJS module', /var module;/.test(injector));
ok('定时器间隔已做 32 位溢出钳制', /CHECK_MS/.test(injector) && /Math\.min\(/.test(injector));
ok('词典主源走 api.github.com', /api\.github\.com\/repos\/yy123qiuqiu\/gh-desktop-cn\/contents\//.test(injector));
ok('安装器带 --remote-debugging-port', /--remote-debugging-port/.test(install));
ok('安装器清除 ELECTRON_RUN_AS_NODE', /ELECTRON_RUN_AS_NODE/.test(install));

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
    // file / files 故意译为空串，用于 "1 changed file" -> "1 个文件已更改" 这类拼接文案
    if (typeof v !== 'string' || (!v.trim() && !['file', 'files'].includes(k))) badValues.push(where + '.' + k);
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
    this.children = [];
    this.parentElement = null;
    this.nextSibling = null;
    this.tagName = 'DIV';
    this.attrs = {};
    this.selectors = [];
    this.isContentEditable = false;
  }
  append(child) {
    child.parentElement = this;
    if (this.childNodes.length) this.childNodes[this.childNodes.length - 1].nextSibling = child;
    child.nextSibling = null;
    this.childNodes.push(child);
    if (child.nodeType === 1) this.children.push(child);
    return child;
  }
  appendChild(child) { return this.append(child); }
  get firstChild() { return this.childNodes[0] || null; }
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
    addEventListener() {},
    getElementById() { return null; },
    createElement(tag) { const e = new N(1); e.tagName = String(tag).toUpperCase(); return e; }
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
ok('[data-testid] 不再被误排除', skipped.childNodes[0].nodeValue !== 'History');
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

console.log('== 5. CDP 注入脚本冒烟（模拟 Electron 渲染进程） ==');
// 复现 injector.mjs 的 buildBootstrap：外层 IIFE 用 var module 屏蔽 CommonJS module，
// 再挂翻译核心，最后启动。这里故意给 vm 上下文一个 module 对象，验证 UMD 不会走错分支。
const translatorSrc = fs.readFileSync(path.join(root, 'src', 'translator.js'), 'utf8');
const bootstrap = '(function(){\nvar module;\n' + translatorSrc + '\n;(function(){\n' +
  'var dict = ' + JSON.stringify(dict) + ';\n' +
  'var meta = ' + JSON.stringify({ version: '4.0.1', source: 'test' }) + ';\n' +
  'var t = globalThis.GhCnTranslator.create(dict, meta, document, window);\n' +
  'globalThis.__ghCn = t;\n' +
  'function start(){ try { t.start(); } catch(e) {} }\n' +
  'if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, {once:true});\n' +
  'else start();\n' +
  '})();\n})();\n';
const env5 = makeDom();
env5.body.append(el('div', 'Current Branch'));
env5.body.append(el('div', "Let's get started!"));
let injOk = false, injDetail = '';
try {
  const ctx = {
    document: env5.doc, window: env5.win,
    module: { exports: {} },   // 模拟渲染进程里残留的 CommonJS module
    console, setTimeout, clearTimeout
  };
  vm.createContext(ctx);
  vm.runInContext(bootstrap, ctx, { timeout: 5000 });
  injOk = !!(ctx.GhCnTranslator && ctx.__ghCn);
  const texts = [];
  (function collect(n) { if (n.nodeType === 3) texts.push(n.nodeValue); else for (const c of n.childNodes) collect(c); })(env5.body);
  ok('UMD 被屏蔽，GhCnTranslator 挂到 globalThis', injOk,
    'module.exports=' + JSON.stringify(ctx.module.exports).slice(0, 80));
  ok('注入脚本立即翻译 Current Branch', texts.includes('当前分支'));
  ok('整句词条命中欢迎页文案', texts.includes('开始使用'));
} catch (e) {
  ok('UMD 被屏蔽，GhCnTranslator 挂到 globalThis', false, e.message);
  injDetail = e.message;
}
ok('注入器语法与链路静态检查通过', failed === 0 || !!injOk, injDetail);

console.log('');
if (failed) { console.log('自检失败 ' + failed + ' 项'); process.exit(1); }
console.log('自检全部通过：' + Object.keys(dict.static).length + ' 条静态词条，' +
  (dict.groups || []).length + ' 个版本分组，' + (dict.regex || []).length + ' 条正则规则。');
