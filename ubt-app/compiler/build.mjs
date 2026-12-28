// Compiles the native WeChat mini-program (WXML/WXSS/JS) into a single-page
// web bundle that runs inside the Android shell's WebView.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.resolve(ROOT, '../ubt-miniprogram');
const OUT = path.resolve(ROOT, 'www');

const read = (p) => fs.readFileSync(p, 'utf8');
const exists = (p) => fs.existsSync(p);

// ---------------------------------------------------------------- WXML parser

function parseWXML(src) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  let i = 0;
  while (i < src.length) {
    if (src.startsWith('<!--', i)) {
      const e = src.indexOf('-->', i);
      i = e < 0 ? src.length : e + 3;
      continue;
    }
    if (src[i] === '<') {
      if (src[i + 1] === '/') {
        const e = src.indexOf('>', i);
        const name = src.slice(i + 2, e).trim();
        i = e + 1;
        for (let s = stack.length - 1; s > 0; s--) {
          if (stack[s].tag === name) { stack.length = s; break; }
        }
        continue;
      }
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9\-_:.]/.test(src[j])) j++;
      const tag = src.slice(i + 1, j);
      const attrs = {};
      let selfClose = false;
      while (j < src.length) {
        while (j < src.length && /\s/.test(src[j])) j++;
        if (src[j] === '/' && src[j + 1] === '>') { selfClose = true; j += 2; break; }
        if (src[j] === '>') { j++; break; }
        let k = j;
        while (k < src.length && !/[\s=>\/]/.test(src[k])) k++;
        const name = src.slice(j, k);
        j = k;
        while (j < src.length && /\s/.test(src[j])) j++;
        let val = true;
        if (src[j] === '=') {
          j++;
          while (j < src.length && /\s/.test(src[j])) j++;
          const q = src[j];
          if (q === '"' || q === "'") {
            j++;
            let v = '';
            let last = -1;
            while (j < src.length) {
              if (src[j] === q && src[j - 1] !== '\\') break;
              v += src[j];
              last = j;
              j++;
            }
            j++;
            val = v;
            if (last < 0) val = '';
          } else {
            let v = '';
            while (j < src.length && !/[\s>]/.test(src[j])) v += src[j++];
            val = v;
          }
        }
        if (name) attrs[name] = val;
      }
      const node = { tag, attrs, children: [] };
      stack[stack.length - 1].children.push(node);
      i = j;
      if (!selfClose) stack.push(node);
      continue;
    }
    let k = src.indexOf('<', i);
    if (k < 0) k = src.length;
    stack[stack.length - 1].children.push({ tag: '#text', text: src.slice(i, k) });
    i = k;
  }
  return root;
}

// ------------------------------------------------------------ interpolation

function findExprEnd(s, start) {
  let depth = 0;
  let quote = '';
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      if (depth === 0 && s[i + 1] === '}') return i;
      if (depth > 0) depth--;
    }
  }
  return s.length;
}

function parseInterp(v) {
  if (v === true) return { kind: 'bool', parts: [] };
  const parts = [];
  let i = 0;
  while (i <= v.length) {
    const j = v.indexOf('{{', i);
    if (j < 0) { if (i < v.length) parts.push({ s: v.slice(i) }); break; }
    if (j > i) parts.push({ s: v.slice(i, j) });
    const end = findExprEnd(v, j + 2);
    parts.push({ e: v.slice(j + 2, end).trim() });
    i = end + 2;
  }
  return { kind: 'val', parts };
}

// ---------------------------------------------------------------- codegen

const EVENT_MAP = {
  bindtap: 'tap', catchtap: 'tap',
  bindinput: 'input', bindchange: 'change', bindchanging: 'changing',
  bindconfirm: 'confirm', bindchooseavatar: 'chooseavatar',
  binderror: 'error', bindblur: 'blur', bindfocus: 'focus',
  bindscrolltolower: 'scrolllower', bindlongpress: 'longpress',
};

const PROP_MAP = {
  'scroll-y': 'scrollY', 'scroll-x': 'scrollX',
  'scroll-into-view': 'scrollIntoView', 'scroll-with-animation': 'scrollWithAnimation',
  'scroll-top': 'scrollTop',
  'range-key': 'rangeKey', 'active-color': 'activeColor', 'background-color': 'backgroundColor',
  'block-size': 'blockSize', 'confirm-type': 'confirmType', 'auto-height': 'autoHeight',
  'open-type': 'openType', 'placeholder-class': 'placeholderClass',
  'lazy-load': 'lazyLoad', 'maxlength': 'maxlength', 'max-length': 'maxlength',
};

function propKey(name) {
  if (PROP_MAP[name]) return PROP_MAP[name];
  if (name.startsWith('data-')) return name;
  if (name === 'hidden') return 'hidden';
  return name.replace(/-([a-z])/g, (m, c) => c.toUpperCase());
}

function isIdent(name) { return /^[A-Za-z_$][\w$]*$/.test(name); }

function makeCtx() {
  return { exprs: new Map(), placeholderClasses: new Set(), scopeSeq: 0 };
}

function exprId(ctx, src) {
  if (ctx.exprs.has(src)) return ctx.exprs.get(src);
  const id = ctx.exprs.size;
  ctx.exprs.set(src, id);
  return id;
}

function genValue(raw, ctx, scopeExpr) {
  if (raw === true) return 'true';
  const p = parseInterp(raw);
  if (p.kind === 'bool') return 'true';
  const single = p.parts.length === 1 && p.parts[0].e !== undefined;
  if (single) {
    return `__x[${exprId(ctx, p.parts[0].e)}](__d,${scopeExpr})`;
  }
  const segs = [];
  p.parts.forEach((part, idx) => {
    if (part.s !== undefined) {
      let s = part.s;
      if (idx === 0 && s.startsWith('/')) s = s.slice(1);
      if (s) segs.push(JSON.stringify(s));
    } else {
      segs.push(`__s(__x[${exprId(ctx, part.e)}](__d,${scopeExpr}))`);
    }
  });
  return segs.length ? segs.join(' + ') : '""';
}

function genProps(node, ctx, scopeExpr) {
  const ents = [];
  for (const [name, raw] of Object.entries(node.attrs)) {
    if (name.startsWith('wx:')) continue;
    if (EVENT_MAP[name]) {
      const handler = typeof raw === 'string' ? raw.trim() : '';
      if (!handler) continue;
      const ev = EVENT_MAP[name];
      const key = 'on' + ev[0].toUpperCase() + ev.slice(1);
      ents.push(`${JSON.stringify(key)}:${JSON.stringify(handler)}`);
      if (name.startsWith('catch')) ents.push('stop:true');
      continue;
    }
    if (name === 'placeholder-class' && typeof raw === 'string' && raw.trim()) {
      ctx.placeholderClasses.add(raw.trim());
    }
    let val = raw;
    if ((name === 'style' || name === 'class') && typeof raw === 'string') {
      val = raw.replace(/(-?\d*\.?\d+)rpx/g, (m, n) => `calc(var(--rpx) * ${n})`);
    }
    const key = propKey(name);
    if (!isIdent(key)) {
      // data-* and odd names stay as literal attribute names
      ents.push(`${JSON.stringify(key)}:${genValue(val, ctx, scopeExpr)}`);
      continue;
    }
    ents.push(`${key}:${genValue(val, ctx, scopeExpr)}`);
  }
  return `{${ents.join(',')}}`;
}

function textNode(node, ctx, scopeExpr) {
  const p = parseInterp(node.text);
  const hasExpr = p.parts.some((x) => x.e !== undefined);
  if (!hasExpr) return JSON.stringify(node.text);
  const segs = [];
  for (const part of p.parts) {
    if (part.s !== undefined) { if (part.s) segs.push(JSON.stringify(part.s)); }
    else segs.push(`__s(__x[${exprId(ctx, part.e)}](__d,${scopeExpr}))`);
  }
  return segs.length ? `(${segs.join(' + ')})` : '""';
}

function keyExpr(node, ctx, itemVar, indexVar, scopeExpr) {
  let k = node.attrs['wx:key'];
  if (k === undefined) return 'null';
  if (typeof k !== 'string') return 'null';
  k = k.trim();
  if (k === '*this') return `String(${itemVar})`;
  if (k.includes('{{')) return genValue(k, ctx, scopeExpr);
  return `String(${itemVar}[${JSON.stringify(k)}])`;
}

function genChildren(children, ctx, scopeExpr) {
  const list = [];
  let i = 0;
  while (i < children.length) {
    const node = children[i];
    if (node.tag === '#text') {
      if (!node.text.trim()) { i++; continue; }
      list.push(textNode(node, ctx, scopeExpr));
      i++;
      continue;
    }
    if (node.attrs['wx:if'] !== undefined) {
      const chain = [];
      let cur = node;
      let j = i;
      while (true) {
        const cond = cur.attrs['wx:if'] !== undefined
          ? genValue(cur.attrs['wx:if'], ctx, scopeExpr)
          : cur.attrs['wx:elif'] !== undefined
            ? genValue(cur.attrs['wx:elif'], ctx, scopeExpr)
            : null;
        chain.push({ node: cur, cond });
        j++;
        while (children[j] && children[j].tag === '#text' && !children[j].text.trim()) j++;
        const next = children[j];
        if (next && next.tag !== '#text' && next.attrs && (next.attrs['wx:elif'] !== undefined || next.attrs['wx:else'] !== undefined)) {
          cur = next;
        } else break;
      }
      let expr = 'null';
      for (let c = chain.length - 1; c >= 0; c--) {
        const item = chain[c];
        const body = genElement(item.node, ctx, scopeExpr);
        if (item.cond === null) expr = body;
        else expr = `((${item.cond}) ? ${body} : ${expr})`;
      }
      list.push(`__fl([${expr}])`);
      i = j;
      continue;
    }
    if (node.attrs['wx:elif'] !== undefined || node.attrs['wx:else'] !== undefined) { i++; continue; }
    list.push(genElement(node, ctx, scopeExpr));
    i++;
  }
  return `__fl([${list.join(',')}])`;
}

function genElement(node, ctx, scopeExpr) {
  const forExpr = node.attrs['wx:for'];
  if (forExpr !== undefined) {
    const itemName = isIdent(String(node.attrs['wx:for-item'] || 'item')) ? String(node.attrs['wx:for-item'] || 'item') : 'item';
    const indexName = isIdent(String(node.attrs['wx:for-index'] || 'index')) ? String(node.attrs['wx:for-index'] || 'index') : 'index';
    const listExpr = genValue(forExpr, ctx, scopeExpr);
    ctx.scopeSeq += 1;
    const innerScope = `__s${ctx.scopeSeq}`;
    const key = keyExpr(node, ctx, itemName, indexName, innerScope);
    let body = genBare(node, ctx, innerScope, key, itemName);
    if (node.attrs['wx:if'] !== undefined) {
      const cond = genValue(node.attrs['wx:if'], ctx, innerScope);
      body = `((${cond}) ? ${body} : null)`;
    }
    return `__each(${listExpr},function(${itemName},${indexName},${innerScope}){return ${body};},function(${itemName},${indexName},${innerScope}){return ${key};},${scopeExpr},${JSON.stringify(itemName)},${JSON.stringify(indexName)})`;
  }
  return genBare(node, ctx, scopeExpr, 'null');
}

function genBare(node, ctx, scopeExpr, key, itemName) {
  if (node.tag === 'block') return genChildren(node.children, ctx, scopeExpr);
  if (node.tag === '#text') return textNode(node, ctx, scopeExpr);
  const props = genProps(node, ctx, scopeExpr);
  const kids = genChildren(node.children, ctx, scopeExpr);
  return `__h(${JSON.stringify(node.tag)},${props},${kids},${key})`;
}

function classOf(n) {
  return n && n.attrs && typeof n.attrs.class === 'string' ? n.attrs.class : '';
}

function walkNodes(children, fn) {
  for (const n of children) {
    if (!n || n.tag === '#text') continue;
    fn(n);
    if (n.children && n.children.length) walkNodes(n.children, fn);
  }
}

function removeNodes(children, pred) {
  for (let i = children.length - 1; i >= 0; i--) {
    const n = children[i];
    if (!n || n.tag === '#text') continue;
    if (pred(n)) { children.splice(i, 1); continue; }
    if (n.children && n.children.length) removeNodes(n.children, pred);
  }
}

function insertAfterNode(children, pred, node) {
  for (let i = 0; i < children.length; i++) {
    const n = children[i];
    if (n && n.tag !== '#text') {
      if (pred(n)) { children.splice(i + 1, 0, node); return true; }
      if (n.children && insertAfterNode(n.children, pred, node)) return true;
    }
  }
  return false;
}

function unwrapElse(children) {
  for (let i = 0; i < children.length; i++) {
    const n = children[i];
    if (!n || n.tag === '#text') continue;
    if (n.tag === 'block' && n.attrs && n.attrs['wx:else'] !== undefined) {
      children.splice(i, 1, ...n.children);
      return true;
    }
    if (n.children && unwrapElse(n.children)) return true;
  }
  return false;
}

// Android shell variants of the login page: password-first, one-tap WeChat,
// app logo, no server switcher and no WeChat profile form.
function patchLogin(ast) {
  const kids = ast.children;
  removeNodes(kids, (n) => classOf(n).indexOf('login-tabs') >= 0);
  removeNodes(kids, (n) => n.tag === 'block' && typeof n.attrs['wx:if'] === 'string' && n.attrs['wx:if'].indexOf("mode === 'wechat'") >= 0);
  unwrapElse(kids);
  removeNodes(kids, (n) => classOf(n).indexOf('server-toggle') >= 0 || classOf(n).indexOf('server-box') >= 0);
  walkNodes(kids, (n) => {
    if (classOf(n) === 'login-help') {
      n.children = [{ tag: '#text', text: '忘记密码？可在“账号与安全”中重置，或联系服务站协助。' }];
    }
    if (classOf(n) === 'brand-mark') {
      n.tag = 'image';
      n.attrs = { class: 'brand-mark-logo', src: '/assets/app-logo.png', mode: 'aspectFill' };
      n.children = [];
    }
  });
  insertAfterNode(kids, (n) => n.tag === 'button' && n.attrs && n.attrs.bindtap === 'doPasswordLogin', {
    tag: 'view',
    attrs: { class: 'wx-login-alt', bindtap: 'doWechatLogin' },
    children: [{ tag: '#text', text: '微信一键登录' }],
  });
}

const LOGIN_EXTRA_CSS = `
.brand-mark-logo{width:136rpx;height:136rpx;border-radius:34rpx;box-shadow:0 16rpx 34rpx rgba(0,0,0,.28);}
.wx-login-alt{margin-top:22rpx;height:86rpx;border-radius:16rpx;border:1rpx solid rgba(47,107,87,.32);background:rgba(255,255,255,.72);display:flex;align-items:center;justify-content:center;font-size:28rpx;color:#2f6b57;font-weight:600;}
.wx-login-alt:active{opacity:.8;}
`;

function compilePage(route, wxml) {
  const ctx = makeCtx();
  const ast = parseWXML(wxml);
  if (route === 'pages/login/index') patchLogin(ast);
  const body = genChildren(ast.children, ctx, '{}');
  const exprs = [];
  ctx.exprs.forEach((id, src) => { exprs[id] = src; });
  const fnSrc = `function(__d){return ${body};}`;
  const exprSrc = exprs.map((e) => `function(__d,__s){try{with(__d||{}){with(__s||{}){return (${e});}}}catch(err){return '';}}`).join(',');
  return { fnSrc, exprSrc, exprs, placeholderClasses: [...ctx.placeholderClasses] };
}

// ---------------------------------------------------------------- CSS

function compileCss(css, placeholderClasses) {
  let out = css.replace(/(-?\d*\.?\d+)rpx/g, (m, n) => `calc(var(--rpx) * ${n})`);
  out = out.replace(/(^|})\s*page\s*\{/g, '$1\n.page-scope{');
  out = out.replace(/url\(\s*\/assets\//g, 'url(assets/');
  out = out.replace(/url\(\s*['"]\/assets\//g, "url('assets/");
  for (const cls of placeholderClasses) {
    if (!cls || !/^[A-Za-z0-9_-]+$/.test(cls)) continue;
    const re = new RegExp(`(^|})\\s*\\.${cls}\\s*\\{([^}]*)\\}`, 'g');
    out = out.replace(re, (m, pre, body) => `${pre}\n.${cls}::placeholder{${body}}`);
  }
  return out;
}

// ---------------------------------------------------------------- modules

function wrapModule(id, code) {
  return `__def(${JSON.stringify(id)},function(module,exports,require){\n${code}\n});`;
}

function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }

function copyDir(from, to, filter) {
  if (!exists(from)) return;
  ensureDir(to);
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, ent.name);
    const b = path.join(to, ent.name);
    if (ent.isDirectory()) copyDir(a, b, filter);
    else if (!filter || filter(a)) fs.copyFileSync(a, b);
  }
}

function stripJsonComments(s) {
  return s.replace(/^\uFEFF/, '');
}

// ---------------------------------------------------------------- main

const appJson = JSON.parse(stripJsonComments(read(path.join(SRC, 'app.json'))));
const pages = appJson.pages;
const version = (() => {
  const vf = path.join(ROOT, 'VERSION');
  if (exists(vf)) {
    const v = read(vf).trim();
    if (/^\d+\.\d+\.\d+$/.test(v)) return v;
  }
  const m = read(path.join(SRC, 'pages/mine/index.js')).match(/version:\s*'([^']+)'/);
  return m ? m[1] : '0.0.0';
})();

ensureDir(OUT);
const mods = [];
const pageReg = [];

mods.push(wrapModule('app.js', read(path.join(SRC, 'app.js'))));
for (const f of fs.readdirSync(path.join(SRC, 'utils'))) {
  if (f.endsWith('.js')) mods.push(wrapModule('utils/' + f, read(path.join(SRC, 'utils', f))));
}

let appCss = compileCss(read(path.join(SRC, 'app.wxss')), []);

const pageCfg = {};
for (const route of pages) {
  const base = path.join(SRC, route);
  const js = read(base + '.js');
  const wxml = read(base + '.wxml');
  const wxss = exists(base + '.wxss') ? read(base + '.wxss') : '';
  const cfg = exists(base + '.json') ? JSON.parse(stripJsonComments(read(base + '.json'))) : {};
  const compiled = compilePage(route, wxml);
  const css = compileCss(wxss + (route === 'pages/login/index' ? LOGIN_EXTRA_CSS : ''), compiled.placeholderClasses);
  mods.push(wrapModule(route + '.js', js));
  pageCfg[route] = Object.assign({}, cfg);
  pageReg.push(`__page(${JSON.stringify(route)},{
cfg:${JSON.stringify(Object.assign({}, cfg))},
css:${JSON.stringify(css)},
render:${compiled.fnSrc},
x:[${compiled.exprSrc}]
});`);
}

const windowCfg = appJson.window || {};
const tabCfg = appJson.tabBar || null;

const bundle = `window.__APP_CFG=${JSON.stringify({
  pages: pages.map((p) => p),
  window: windowCfg,
  tabBar: tabCfg,
  version,
})};
window.__MODS={};
window.__PAGES={};
var __def=function(id,fn){window.__MODS[id]=fn;};
var __page=function(route,def){window.__PAGES[route]=def;};

${mods.join('\n')}

${pageReg.join('\n')}
`;
fs.writeFileSync(path.join(OUT, 'bundle.js'), bundle);
fs.writeFileSync(path.join(OUT, 'app.css'), appCss);

// static runtime files
for (const f of ['runtime.js', 'chrome.css', 'index.html']) {
  fs.copyFileSync(path.join(ROOT, 'src', f), path.join(OUT, f));
}

// assets referenced by WXML/CSS, plus shell-only brand assets
copyDir(path.join(SRC, 'assets'), path.join(OUT, 'assets'));
copyDir(path.join(ROOT, 'src', 'assets'), path.join(OUT, 'assets'));

const size = (fs.statSync(path.join(OUT, 'bundle.js')).size / 1024).toFixed(0);
console.log(`compiled ${pages.length} pages, bundle ${size} KB, version ${version}`);
