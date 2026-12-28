/* Mini-program runtime for the ubt-Companion Android shell. */
(function () {
  var CFG = window.__APP_CFG;
  var MODS = window.__MODS;
  var PAGE_DEFS = window.__PAGES;
  var NATIVE = window.Android && window.Android.isNative ? window.Android : null;
  window.__NATIVE_APP = !!NATIVE;

  var ROOT = document.getElementById('root');
  var VERSION = CFG.version || '0.0.0';
  var TAB_ROUTES = (CFG.tabBar && CFG.tabBar.list ? CFG.tabBar.list.map(function (t) { return t.pagePath; }) : []);

  function log() { try { console.log.apply(console, arguments); } catch (e) {} }
  function warn() { try { console.warn.apply(console, arguments); } catch (e) {} }

  // ------------------------------------------------------------- utilities

  function str(v) {
    if (v === null || v === undefined || v === false) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'object') { try { return JSON.stringify(v); } catch (e) { return String(v); } }
    return String(v);
  }
  window.__s = str;

  function flat(arr, out) {
    out = out || [];
    for (var i = 0; i < arr.length; i++) {
      var v = arr[i];
      if (v === null || v === undefined || v === false) continue;
      if (Array.isArray(v)) flat(v, out);
      else out.push(v);
    }
    return out;
  }
  window.__fl = flat;

  window.__h = function (tag, props, children, key) {
    return { tag: tag, p: props || {}, c: children || [], k: key === undefined ? null : key };
  };
  window.__each = function (list, fn, keyFn, scope, itemName, indexName) {
    var out = [];
    if (!list) return out;
    itemName = itemName || 'item';
    indexName = indexName || 'index';
    if (Array.isArray(list)) {
      for (var i = 0; i < list.length; i++) {
        var s = Object.create(scope || null);
        s[itemName] = list[i];
        s[indexName] = i;
        var r = fn(list[i], i, s);
        if (r !== null && r !== undefined && r !== false) out.push(r);
      }
    } else if (typeof list === 'object') {
      var keys = Object.keys(list);
      for (var k = 0; k < keys.length; k++) {
        var s2 = Object.create(scope || null);
        s2[itemName] = list[keys[k]];
        s2[indexName] = keys[k];
        var r2 = fn(list[keys[k]], keys[k], s2);
        if (r2 !== null && r2 !== undefined && r2 !== false) out.push(r2);
      }
    }
    return out;
  };

  function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
  }

  function setPath(obj, key, val) {
    if (key.indexOf('.') < 0 && key.indexOf('[') < 0) { obj[key] = val; return; }
    var parts = String(key).replace(/\[(\d+)\]/g, '.$1').split('.');
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) {
      var p = parts[i];
      if (!p) continue;
      if (cur[p] === undefined || cur[p] === null) cur[p] = /^\d+$/.test(parts[i + 1]) ? [] : {};
      cur = cur[p];
    }
    cur[parts[parts.length - 1]] = val;
  }

  // ------------------------------------------------------------- modules

  var modCache = {};
  function normalizeId(id) {
    var parts = id.split('/');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p || p === '.') continue;
      if (p === '..') out.pop();
      else out.push(p);
    }
    var res = out.join('/');
    if (!/\.[a-z]+$/.test(res)) res += '.js';
    return res;
  }
  function resolveId(from, path) {
    if (path.charAt(0) !== '.') return normalizeId(path);
    var dir = from.split('/').slice(0, -1).join('/');
    return normalizeId(dir + '/' + path);
  }
  function requireModule(id) {
    id = normalizeId(id);
    if (modCache[id]) return modCache[id].exports;
    var fn = MODS[id];
    if (!fn) throw new Error('module not found: ' + id);
    var mod = { exports: {} };
    modCache[id] = mod;
    fn(mod, mod.exports, function (p) { return requireModule(resolveId(id, p)); });
    return mod.exports;
  }

  // ------------------------------------------------------------- app/page API

  var appInstance = null;
  var pendingPage = null;
  window.App = function (cfg) { appInstance = cfg; };
  window.Page = function (cfg) { pendingPage = cfg; };
  window.getApp = function () { return appInstance; };
  window.getCurrentPages = function () { return stack.slice(); };
  window.require = function (p) { return requireModule(p); };

  // ------------------------------------------------------------- vdom

  var TAG_MAP = {
    view: 'div', text: 'span', image: 'img',
    'scroll-view': 'div', picker: 'div', switch: 'div', slider: 'div',
    input: 'input', textarea: 'textarea', button: 'button',
    canvas: 'canvas',
  };

  var WXFILE = 'wxfile://';
  var blobCache = {};

  function mimeOf(path) {
    var ext = String(path).split('.').pop().toLowerCase();
    if (ext === 'mp3') return 'audio/mpeg';
    if (ext === 'wav') return 'audio/wav';
    if (ext === 'm4a') return 'audio/mp4';
    if (ext === 'png') return 'image/png';
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'gif') return 'image/gif';
    if (ext === 'webp') return 'image/webp';
    if (ext === 'pdf') return 'application/pdf';
    if (ext === 'mp4') return 'video/mp4';
    if (ext === 'json') return 'application/json';
    if (ext === 'txt') return 'text/plain';
    return 'application/octet-stream';
  }

  function extOfBytes(buf) {
    var u = new Uint8Array(buf);
    var n = u.length;
    if (n > 3 && u[0] === 0xFF && u[1] === 0xD8 && u[2] === 0xFF) return '.jpg';
    if (n > 7 && u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4E && u[3] === 0x47) return '.png';
    if (n > 3 && u[0] === 0x47 && u[1] === 0x49 && u[2] === 0x46) return '.gif';
    if (n > 11 && u[0] === 0x52 && u[1] === 0x49 && u[2] === 0x46 && u[3] === 0x46 &&
        u[8] === 0x57 && u[9] === 0x45 && u[10] === 0x42 && u[11] === 0x50) return '.webp';
    if (n > 3 && u[0] === 0x25 && u[1] === 0x50 && u[2] === 0x44 && u[3] === 0x46) return '.pdf';
    if (n > 3 && u[0] === 0x52 && u[1] === 0x49 && u[2] === 0x46 && u[3] === 0x46) return '.wav';
    if (n > 3 && u[0] === 0x49 && u[1] === 0x44 && u[2] === 0x33) return '.mp3';
    return '.bin';
  }

  function fileUrl(path) {
    if (typeof path !== 'string' || path.indexOf(WXFILE) !== 0) return path;
    var entry = VFS[path];
    if (!entry) return '';
    if (blobCache[path] && blobCache[path].entry === entry) return blobCache[path].url;
    var blob = new Blob([entry.bytes], { type: mimeOf(path) });
    var url = URL.createObjectURL(blob);
    blobCache[path] = { url: url, entry: entry };
    return url;
  }

  function makeEl(tag) {
    var dom = TAG_MAP[tag] || 'div';
    var el;
    var base = '';
    if (tag === 'scroll-view') { el = document.createElement('div'); base = 'wx-scrollview'; }
    else if (tag === 'picker') { el = document.createElement('div'); base = 'wx-picker'; }
    else if (tag === 'switch') { el = document.createElement('div'); base = 'wx-switch'; el.innerHTML = '<span class="wx-switch-knob"></span>'; }
    else if (tag === 'slider') { el = document.createElement('div'); base = 'wx-slider'; }
    else if (tag === 'button') { el = document.createElement('button'); el.type = 'button'; }
    else el = document.createElement(dom);
    el.__tag = tag;
    el.__baseClass = base;
    if (base) el.className = base;
    return el;
  }

  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function sameVNode(a, b) {
    if (typeof a === 'string' || typeof b === 'string' || typeof a === 'number' || typeof b === 'number') {
      return (typeof a === 'string' || typeof a === 'number') && (typeof b === 'string' || typeof b === 'number');
    }
    if (!a || !b) return false;
    return a.tag === b.tag && a.k === b.k;
  }

  function setStyle(el, style) {
    if (el.__style === style) return;
    el.__style = style;
    el.setAttribute('style', style || '');
  }

  function applyProps(el, p, oldP) {
    var key;
    var ds = null;
    var ev = {};
    for (key in p) {
      if (!Object.prototype.hasOwnProperty.call(p, key)) continue;
      var v = p[key];
      if (key.indexOf('data-') === 0) {
        ds = ds || {};
        var camel = key.slice(5).replace(/-([a-z])/g, function (m, c) { return c.toUpperCase(); });
        ds[camel] = v;
        continue;
      }
      if (key === 'class') { el.className = str(v).replace(/\s+/g, ' ').trim(); continue; }
      if (key === 'style') { setStyle(el, str(v)); continue; }
      if (key === 'id') { if (v) el.id = str(v); else el.removeAttribute('id'); continue; }
      if (key === 'hidden') { if (v === true || v === 'true') el.setAttribute('hidden', ''); else el.removeAttribute('hidden'); continue; }
      if (key.slice(0, 2) === 'on' && typeof v === 'string') {
        ev[key.slice(2).charAt(0).toLowerCase() + key.slice(3)] = v;
        if (p.stop) ev.stop = true;
        continue;
      }
      if (key === 'stop') continue;
      if (key === 'src') {
        var url = fileUrl(v);
        if (el.__src !== url) { el.__src = url; if (url) el.setAttribute('src', url); else el.removeAttribute('src'); }
        continue;
      }
      if (el.__tag === 'image') {
        if (key === 'mode') {
          el.style.objectFit = v === 'aspectFill' ? 'cover' : v === 'aspectFit' ? 'contain' : 'fill';
          continue;
        }
      }
      if (el.__tag === 'input' || el.__tag === 'textarea') {
        if (key === 'value') {
          var sv = str(v);
          if (document.activeElement !== el && el.value !== sv) el.value = sv;
          el.__val = sv;
          continue;
        }
        if (key === 'placeholder') { el.placeholder = str(v); continue; }
        if (key === 'password') { el.type = (v === true || v === 'true') ? 'password' : (el.__inputType || 'text'); continue; }
        if (key === 'type') {
          var it = str(v);
          el.__inputType = it === 'number' || it === 'digit' ? 'number' : it === 'idcard' ? 'text' : 'text';
          if (el.getAttribute('type') !== 'password') el.type = el.__inputType;
          continue;
        }
        if (key === 'maxlength') { if (v !== undefined && v !== '') el.maxLength = Number(v); continue; }
        if (key === 'disabled') { el.disabled = (v === true || v === 'true'); continue; }
        if (key === 'confirmType') { el.setAttribute('enterkeyhint', str(v) === 'send' ? 'send' : str(v) === 'search' ? 'search' : 'done'); continue; }
        if (key === 'autoHeight') { el.__autoHeight = (v === true || v === 'true'); continue; }
        continue;
      }
      if (el.__tag === 'switch') {
        if (key === 'checked') { el.__checked = (v === true || v === 'true'); el.setAttribute('data-on', el.__checked ? '1' : '0'); continue; }
        if (key === 'color') { el.__color = str(v); continue; }
        if (key === 'disabled') { el.__disabled = (v === true || v === 'true'); continue; }
        continue;
      }
      if (el.__tag === 'slider') {
        if (key === 'value') { el.__value = Number(v) || 0; continue; }
        if (key === 'min') { el.__min = Number(v) || 0; continue; }
        if (key === 'max') { el.__max = v === undefined ? 100 : Number(v); continue; }
        if (key === 'step') { el.__step = Number(v) || 1; continue; }
        if (key === 'activeColor') { el.__active = str(v); continue; }
        if (key === 'backgroundColor') { el.__bg = str(v); continue; }
        if (key === 'disabled') { el.__disabled = (v === true || v === 'true'); continue; }
        continue;
      }
      if (el.__tag === 'picker') {
        el.__cfg = el.__cfg || {};
        if (key === 'mode') { el.__cfg.mode = str(v) || 'selector'; continue; }
        if (key === 'range') { el.__cfg.range = v || []; continue; }
        if (key === 'rangeKey') { el.__cfg.rangeKey = str(v); continue; }
        if (key === 'start') { el.__cfg.start = str(v); continue; }
        if (key === 'end') { el.__cfg.end = str(v); continue; }
        if (key === 'value') { el.__cfg.value = v; continue; }
        if (key === 'disabled') { el.__disabled = (v === true || v === 'true'); continue; }
        continue;
      }
      if (el.__tag === 'scroll-view') {
        if (key === 'scrollY') { el.__scrollY = (v === true || v === 'true'); continue; }
        if (key === 'scrollX') { el.__scrollX = (v === true || v === 'true'); continue; }
        if (key === 'scrollIntoView') { el.__intoView = str(v); continue; }
        if (key === 'scrollWithAnimation') { el.__anim = (v === true || v === 'true'); continue; }
        if (key === 'scrollTop') { el.__scrollTop = v; continue; }
        continue;
      }
      if (el.__tag === 'button') {
        if (key === 'openType') { el.__openType = str(v); continue; }
        if (key === 'loading') { el.classList.toggle('wx-btn-loading', v === true || v === 'true'); continue; }
        if (key === 'disabled') { el.disabled = (v === true || v === 'true'); continue; }
        continue;
      }
      if (key === 'disabled') { el.disabled = (v === true || v === 'true'); continue; }
      if (v === true) { el.setAttribute(key, ''); continue; }
      if (v === false || v === null || v === undefined) { el.removeAttribute(key); continue; }
      if (typeof v === 'string' || typeof v === 'number') el.setAttribute(key, String(v));
    }
    if (!hasOwn(p, 'class')) el.className = el.__baseClass || '';
    if (!hasOwn(p, 'style')) setStyle(el, '');
    if (!hasOwn(p, 'id')) el.removeAttribute('id');
    if (!hasOwn(p, 'hidden')) el.removeAttribute('hidden');
    if (el.__tag === 'image') {
      if (!hasOwn(p, 'src')) { el.__src = ''; el.removeAttribute('src'); }
      if (!hasOwn(p, 'mode')) el.style.objectFit = '';
    }
    el.__ds = ds || {};
    el.__ev = ev;
    el.__p = p;
  }

  function syncComposite(el) {
    if (el.__tag === 'switch') {
      el.setAttribute('data-on', el.__checked ? '1' : '0');
      if (el.__color) el.style.setProperty('--sw-color', el.__color);
      el.classList.toggle('is-disabled', !!el.__disabled);
    }
    if (el.__tag === 'slider') {
      var range = el.firstChild;
      if (!range) {
        range = document.createElement('input');
        range.type = 'range';
        el.appendChild(range);
        range.addEventListener('input', function () {
          var page = currentPage();
          if (!el.__ev || !el.__ev.changing || !page) return;
          callHandler(page, el.__ev.changing, { type: 'changing', detail: { value: Number(range.value) }, currentTarget: { dataset: el.__ds || {} } });
        });
        range.addEventListener('change', function () {
          var page = currentPage();
          el.__value = Number(range.value);
          if (!el.__ev || !el.__ev.change || !page) return;
          callHandler(page, el.__ev.change, { type: 'change', detail: { value: Number(range.value) }, currentTarget: { dataset: el.__ds || {} } });
        });
      }
      if (range.min !== String(el.__min === undefined ? 0 : el.__min)) range.min = el.__min === undefined ? 0 : el.__min;
      if (range.max !== String(el.__max === undefined ? 100 : el.__max)) range.max = el.__max === undefined ? 100 : el.__max;
      if (range.step !== String(el.__step === undefined ? 1 : el.__step)) range.step = el.__step === undefined ? 1 : el.__step;
      if (document.activeElement !== range && Number(range.value) !== el.__value) range.value = el.__value || 0;
      if (el.__active) range.style.accentColor = el.__active;
      el.classList.toggle('is-disabled', !!el.__disabled);
      range.disabled = !!el.__disabled;
    }
    if (el.__tag === 'scroll-view') {
      el.style.overflowY = el.__scrollY ? 'auto' : '';
      el.style.overflowX = el.__scrollX ? 'auto' : '';
    }
    if (el.__tag === 'button' && el.__openType === 'chooseAvatar' && !el.__boundAvatar) {
      el.__boundAvatar = true;
      el.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        pickAvatar(el);
      });
    }
  }

  function pickAvatar(el) {
    var page = currentPage();
    if (!page) return;
    var handler = el.__ev && el.__ev.chooseavatar;
    if (!NATIVE) { if (handler) callHandler(page, handler, { detail: { avatarUrl: '' }, currentTarget: { dataset: el.__ds || {} } }); return; }
    var id = 'av' + (++cbSeq);
    bridgeCallbacks[id] = function (dataUrl) {
      if (!dataUrl) return;
      if (handler) callHandler(page, handler, { detail: { avatarUrl: dataUrl }, currentTarget: { dataset: el.__ds || {} } });
      clearAvatarPick(page);
    };
    NATIVE.pickImage(id);
  }
  function clearAvatarPick() { var el = document.querySelector('.avatar-img'); if (el) el.style.display = ''; }

  function createNode(v) {
    if (v === null || v === undefined || v === false) return null;
    if (typeof v === 'string' || typeof v === 'number') {
      var t = document.createTextNode(String(v));
      return t;
    }
    var el = makeEl(v.tag);
    el.__v = v;
    applyProps(el, v.p, {});
    syncComposite(el);
    var kids = v.c || [];
    for (var i = 0; i < kids.length; i++) {
      var k = createNode(kids[i]);
      if (k) el.appendChild(k);
    }
    v.el = el;
    bindSpecial(el);
    return el;
  }

  function bindSpecial(el) {
    if (el.__specialBound) return;
    el.__specialBound = true;
    if (el.__tag === 'switch') {
      el.addEventListener('click', function (e) {
        e.stopPropagation();
        if (el.__disabled) return;
        el.__checked = !el.__checked;
        el.setAttribute('data-on', el.__checked ? '1' : '0');
        var page = currentPage();
        if (el.__ev && el.__ev.change && page) {
          callHandler(page, el.__ev.change, { type: 'change', detail: { value: el.__checked }, currentTarget: { dataset: el.__ds || {} } });
        }
      });
    }
    if (el.__tag === 'picker') {
      el.addEventListener('click', function (e) {
        e.stopPropagation();
        if (el.__disabled) return;
        openPicker(el);
      });
    }
    if (el.__tag === 'image') {
      el.addEventListener('error', function () {
        if (el.__src) { el.style.visibility = 'hidden'; }
      });
      el.addEventListener('load', function () { el.style.visibility = ''; });
    }
    if (el.__tag === 'scroll-view' && el.__ev && el.__ev.scrolllower) {
      el.addEventListener('scroll', function () {
        if (el.__lowerFired) return;
        if (el.scrollTop + el.clientHeight >= el.scrollHeight - 24) {
          el.__lowerFired = true;
          var page = currentPage();
          if (page) callHandler(page, el.__ev.scrolllower, { type: 'scrolltolower', detail: {}, currentTarget: { dataset: el.__ds || {} } });
          setTimeout(function () { el.__lowerFired = false; }, 400);
        }
      });
    }
  }

  function updateNode(el, nv, ov) {
    if (typeof nv === 'string' || typeof nv === 'number') {
      if (el.nodeValue !== String(nv)) el.nodeValue = String(nv);
      return;
    }
    nv.el = el;
    el.__v = nv;
    applyProps(el, nv.p, ov ? ov.p : {});
    syncComposite(el);
    patchChildren(el, (ov && ov.c) || [], nv.c || []);
    bindSpecial(el);
  }

  function patchChildren(container, olds, news) {
    var dom = Array.prototype.slice.call(container.childNodes);
    var keyMap = {};
    var i;
    for (i = 0; i < olds.length; i++) {
      var ok = olds[i] && typeof olds[i] === 'object' ? olds[i].k : null;
      if (ok !== null && ok !== undefined) keyMap[ok] = olds[i];
    }
    var used = {};
    var out = [];
    for (i = 0; i < news.length; i++) {
      var nv = news[i];
      var nk = nv && typeof nv === 'object' ? nv.k : null;
      var match = null;
      if (nk !== null && nk !== undefined && keyMap[nk] && !used['k:' + nk]) {
        match = keyMap[nk];
        used['k:' + nk] = true;
      } else if (olds[i] && !used[i] && sameVNode(olds[i], nv)) {
        match = olds[i];
        used[i] = true;
        if (match && typeof match === 'object' && match.k !== null && match.k !== undefined) used['k:' + match.k] = true;
      }
      if (match) {
        var el = match.el;
        if (!el && typeof match === 'string') el = dom[i];
        if (el) { updateNode(el, nv, match); out.push(el); continue; }
      }
      var created = createNode(nv);
      if (created) out.push(created);
    }
    for (i = 0; i < out.length; i++) {
      if (container.childNodes[i] !== out[i]) container.insertBefore(out[i], container.childNodes[i] || null);
    }
    while (container.childNodes.length > out.length) container.removeChild(container.lastChild);
  }

  // ------------------------------------------------------------- events

  function callHandler(page, name, e) {
    var fn = page[name];
    if (typeof fn !== 'function') { warn('missing handler', name); return; }
    try { return fn.call(page, e); } catch (err) { console.error('handler ' + name + ' failed', err); }
  }

  function findEventEl(target, root, type) {
    var el = target;
    while (el && el !== root) {
      if (el.__ev && el.__ev[type]) return el;
      el = el.parentElement;
    }
    return null;
  }

  function fireTap(e) {
    var page = currentPage();
    if (!page || !page.__root) return;
    var el = e.target;
    while (el && el !== page.__root) {
      if (el.__ev && el.__ev.tap) {
        var disabled = (el.disabled === true) || el.__disabled;
        if (!disabled) {
          var cur = { dataset: el.__ds || {}, id: el.id || '' };
          callHandler(page, el.__ev.tap, { type: 'tap', detail: {}, currentTarget: cur, target: { dataset: (e.target.__ds || {}), id: e.target.id || '' } });
        }
        if (el.__ev.stop) { e.stopPropagation(); break; }
      }
      el = el.parentElement;
    }
  }

  function onRootInput(e) {
    var page = currentPage();
    if (!page) return;
    var el = e.target;
    if (!el || !el.__ev) return;
    if (el.__ev.input && (el.__tag === 'input' || el.__tag === 'textarea')) {
      callHandler(page, el.__ev.input, { type: 'input', detail: { value: el.value }, currentTarget: { dataset: el.__ds || {} } });
    }
    if (el.__tag === 'textarea' && el.__autoHeight) {
      el.style.height = 'auto';
      el.style.height = el.scrollHeight + 'px';
    }
  }

  function onRootKeydown(e) {
    if (e.key !== 'Enter') return;
    var page = currentPage();
    var el = e.target;
    if (!page || !el || !el.__ev || !el.__ev.confirm) return;
    if (el.__tag === 'input') callHandler(page, el.__ev.confirm, { type: 'confirm', detail: { value: el.value }, currentTarget: { dataset: el.__ds || {} } });
  }

  function onRootFocus(e) {
    var page = currentPage();
    var el = e.target;
    if (!page || !el || !el.__ev || !el.__ev.focus) return;
    callHandler(page, el.__ev.focus, { type: 'focus', detail: { value: el.value }, currentTarget: { dataset: el.__ds || {} } });
  }
  function onRootBlur(e) {
    var page = currentPage();
    var el = e.target;
    if (!page || !el || !el.__ev || !el.__ev.blur) return;
    callHandler(page, el.__ev.blur, { type: 'blur', detail: { value: el.value }, currentTarget: { dataset: el.__ds || {} } });
  }

  // ------------------------------------------------------------- UI kit

  var UI = {};

  function uiRoot() {
    var el = document.getElementById('wx-ui');
    if (!el) { el = document.createElement('div'); el.id = 'wx-ui'; document.body.appendChild(el); }
    return el;
  }

  function toast(opts) {
    var el = document.createElement('div');
    el.className = 'wx-toast' + (opts.icon === 'success' || opts.icon === 'error' ? ' has-icon' : '') + (opts.mask ? ' mask' : '');
    var icon = opts.icon === 'success' ? '<div class="wx-toast-icon ok">✓</div>' : opts.icon === 'error' ? '<div class="wx-toast-icon err">!</div>' : '';
    el.innerHTML = icon + '<div class="wx-toast-text">' + esc(opts.title || '') + '</div>';
    uiRoot().appendChild(el);
    setTimeout(function () { el.classList.add('out'); setTimeout(function () { el.remove(); }, 220); }, opts.duration || 1500);
  }

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  var loadingEl = null;
  function showLoading(opts) {
    hideLoading();
    loadingEl = document.createElement('div');
    loadingEl.className = 'wx-loading mask';
    loadingEl.innerHTML = '<div class="wx-loading-box"><div class="wx-spinner"></div><div class="wx-loading-text">' + esc(opts.title || '') + '</div></div>';
    uiRoot().appendChild(loadingEl);
  }
  function hideLoading() { if (loadingEl) { loadingEl.remove(); loadingEl = null; } }

  function modal(opts) {
    var el = document.createElement('div');
    el.className = 'wx-modal mask';
    var showCancel = opts.showCancel !== false;
    el.innerHTML = '<div class="wx-modal-box">' +
      '<div class="wx-modal-title">' + esc(opts.title || '') + '</div>' +
      (opts.content ? '<div class="wx-modal-content">' + esc(opts.content) + '</div>' : '') +
      '<div class="wx-modal-actions">' +
      (showCancel ? '<button class="wx-modal-btn cancel">' + esc(opts.cancelText || '取消') + '</button>' : '') +
      '<button class="wx-modal-btn confirm" style="color:' + esc(opts.confirmColor || '#2f6b57') + '">' + esc(opts.confirmText || '确定') + '</button>' +
      '</div></div>';
    uiRoot().appendChild(el);
    var done = false;
    function finish(ok) {
      if (done) return;
      done = true;
      el.remove();
      var res = { confirm: ok, cancel: !ok };
      if (ok) { opts.success && opts.success(res); } else { opts.fail && opts.fail(res); }
      opts.complete && opts.complete(res);
    }
    el.querySelector('.confirm').addEventListener('click', function () { finish(true); });
    if (showCancel) el.querySelector('.cancel').addEventListener('click', function () { finish(false); });
    else el.addEventListener('click', function (e) { if (e.target === el) finish(true); });
  }

  function actionSheet(opts) {
    var list = opts.itemList || [];
    var el = document.createElement('div');
    el.className = 'wx-sheet-wrap';
    var items = list.map(function (t, i) { return '<button class="wx-sheet-item" data-i="' + i + '"' + (opts.itemColor ? ' style="color:' + esc(opts.itemColor) + '"' : '') + '>' + esc(t) + '</button>'; }).join('');
    el.innerHTML = '<div class="wx-sheet-mask"></div><div class="wx-sheet"><div class="wx-sheet-list">' + items + '</div><button class="wx-sheet-item cancel">取消</button></div>';
    uiRoot().appendChild(el);
    function close() { el.remove(); }
    el.querySelector('.wx-sheet-mask').addEventListener('click', close);
    el.querySelector('.cancel').addEventListener('click', function () { close(); opts.fail && opts.fail({ errMsg: 'showActionSheet:fail cancel' }); });
    Array.prototype.forEach.call(el.querySelectorAll('.wx-sheet-item[data-i]'), function (b) {
      b.addEventListener('click', function () {
        close();
        opts.success && opts.success({ tapIndex: Number(b.getAttribute('data-i')) });
      });
    });
  }

  function imagePreview(opts) {
    var urls = (opts.urls || []).map(function (u) { return fileUrl(u); }).filter(Boolean);
    if (!urls.length) return;
    var curUrl = fileUrl(opts.current);
    var idx = urls.indexOf(curUrl);
    if (idx < 0) idx = 0;
    var el = document.createElement('div');
    el.className = 'wx-preview';
    el.innerHTML = '<div class="wx-preview-stage"><img class="wx-preview-img" alt=""></div>' +
      '<div class="wx-preview-count"></div>' +
      (urls.length > 1 ? '<button class="wx-preview-nav prev">‹</button><button class="wx-preview-nav next">›</button>' : '');
    uiRoot().appendChild(el);
    var img = el.querySelector('.wx-preview-img');
    var count = el.querySelector('.wx-preview-count');
    function render() {
      img.src = urls[idx];
      count.textContent = (idx + 1) + ' / ' + urls.length;
    }
    function close() { el.remove(); opts.complete && opts.complete({}); }
    render();
    el.addEventListener('click', function (e) {
      var t = e.target;
      if (t.classList && t.classList.contains('prev')) { idx = (idx - 1 + urls.length) % urls.length; render(); return; }
      if (t.classList && t.classList.contains('next')) { idx = (idx + 1) % urls.length; render(); return; }
      close();
    });
    var sx = 0;
    el.addEventListener('touchstart', function (e) { sx = e.touches[0].clientX; }, { passive: true });
    el.addEventListener('touchend', function (e) {
      var dx = e.changedTouches[0].clientX - sx;
      if (urls.length > 1 && Math.abs(dx) > 50) {
        idx = (idx + (dx < 0 ? 1 : -1) + urls.length) % urls.length;
        render();
      }
    }, { passive: true });
  }

  function openPicker(el) {
    var cfg = el.__cfg || {};
    if (cfg.mode === 'date' || cfg.mode === 'time') { nativePicker(el, cfg); return; }
    var range = cfg.range || [];
    var labels = range.map(function (r) { return cfg.rangeKey ? str(r[cfg.rangeKey]) : str(r); });
    var cur = Number(cfg.value) || 0;
    var layer = document.createElement('div');
    layer.className = 'wx-sheet-wrap';
    var items = labels.map(function (t, i) { return '<button class="wx-sheet-item' + (i === cur ? ' active' : '') + '" data-i="' + i + '">' + esc(t) + '</button>'; }).join('');
    layer.innerHTML = '<div class="wx-sheet-mask"></div><div class="wx-sheet"><div class="wx-sheet-title">请选择</div><div class="wx-sheet-list scroll">' + items + '</div><button class="wx-sheet-item cancel">取消</button></div>';
    uiRoot().appendChild(layer);
    layer.querySelector('.wx-sheet-mask').addEventListener('click', function () { layer.remove(); });
    layer.querySelector('.cancel').addEventListener('click', function () { layer.remove(); });
    Array.prototype.forEach.call(layer.querySelectorAll('.wx-sheet-item[data-i]'), function (b) {
      b.addEventListener('click', function () {
        layer.remove();
        var page = currentPage();
        if (el.__ev && el.__ev.change && page) {
          callHandler(page, el.__ev.change, { type: 'change', detail: { value: Number(b.getAttribute('data-i')) }, currentTarget: { dataset: el.__ds || {} } });
        }
      });
    });
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function opts(values, selected, labelFn) {
    return values.map(function (v) {
      return '<option value="' + v + '"' + (String(v) === String(selected) ? ' selected' : '') + '>' + (labelFn ? labelFn(v) : v) + '</option>';
    }).join('');
  }

  function nativePicker(el, cfg) {
    var page = currentPage();
    var mode = cfg.mode;
    var val = String(cfg.value || '');
    var now = new Date();
    var y = now.getFullYear();
    var m = now.getMonth() + 1;
    var d = now.getDate();
    var hh = now.getHours();
    var mm = now.getMinutes();
    if (mode === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
      y = Number(val.slice(0, 4)); m = Number(val.slice(5, 7)); d = Number(val.slice(8, 10));
    }
    if (mode === 'time' && /^\d{1,2}:\d{2}$/.test(val)) {
      hh = Number(val.split(':')[0]); mm = Number(val.split(':')[1]);
    }
    var minDate = cfg.start || '';
    var maxDate = cfg.end || '';
    var years = [];
    var startY = minDate ? Number(minDate.slice(0, 4)) : y - 6;
    var endY = maxDate ? Number(maxDate.slice(0, 4)) : y + 6;
    for (var yy = Math.max(2000, startY); yy <= Math.min(2100, endY); yy++) years.push(yy);
    var months = []; for (var i = 1; i <= 12; i++) months.push(i);
    var hours = []; for (var h = 0; h <= 23; h++) hours.push(h);
    var mins = []; for (var mi = 0; mi <= 59; mi++) mins.push(mi);

    var layer = document.createElement('div');
    layer.className = 'wx-sheet-wrap';
    var rowHtml = mode === 'date'
      ? '<div class="wx-picker-row">' +
        '<select class="wx-picker-select" data-role="y">' + opts(years, y, function (v) { return v + '年'; }) + '</select>' +
        '<select class="wx-picker-select" data-role="m">' + opts(months, m, function (v) { return v + '月'; }) + '</select>' +
        '<select class="wx-picker-select" data-role="d"></select>' +
        '</div>'
      : '<div class="wx-picker-row">' +
        '<select class="wx-picker-select" data-role="h">' + opts(hours, hh, function (v) { return pad2(v) + '时'; }) + '</select>' +
        '<select class="wx-picker-select" data-role="mi">' + opts(mins, mm, function (v) { return pad2(v) + '分'; }) + '</select>' +
        '</div>';
    layer.innerHTML = '<div class="wx-sheet-mask"></div><div class="wx-sheet">' +
      '<div class="wx-sheet-title">' + (mode === 'date' ? '选择日期' : '选择时间') + '</div>' +
      rowHtml +
      '<div class="wx-picker-actions">' +
      '<button class="wx-picker-btn cancel">取消</button>' +
      '<button class="wx-picker-btn confirm">确定</button>' +
      '</div></div>';
    uiRoot().appendChild(layer);
    layer.querySelector('.wx-sheet-mask').addEventListener('click', function () { layer.remove(); });
    layer.querySelector('.cancel').addEventListener('click', function () { layer.remove(); });

    var selY = layer.querySelector('[data-role="y"]');
    var selM = layer.querySelector('[data-role="m"]');
    var selD = layer.querySelector('[data-role="d"]');
    function daysIn(yv, mv) { return new Date(yv, mv, 0).getDate(); }
    function refreshDays() {
      var yv = Number(selY.value);
      var mv = Number(selM.value);
      var max = daysIn(yv, mv);
      var cur = Math.min(Number(selD.value) || d, max);
      var list = [];
      for (var dd = 1; dd <= max; dd++) list.push(dd);
      selD.innerHTML = opts(list, cur, function (v) { return v + '日'; });
    }
    if (mode === 'date') {
      selY.addEventListener('change', refreshDays);
      selM.addEventListener('change', refreshDays);
      selD.innerHTML = opts(Array.from({ length: daysIn(y, m) }, function (_, i) { return i + 1; }), d, function (v) { return v + '日'; });
    }

    layer.querySelector('.confirm').addEventListener('click', function () {
      var out = '';
      if (mode === 'date') {
        out = selY.value + '-' + pad2(Number(selM.value)) + '-' + pad2(Number(selD.value));
        if (minDate && out < minDate) out = minDate;
        if (maxDate && out > maxDate) out = maxDate;
      } else {
        out = pad2(Number(layer.querySelector('[data-role="h"]').value)) + ':' + pad2(Number(layer.querySelector('[data-role="mi"]').value));
      }
      layer.remove();
      if (el.__ev && el.__ev.change && page) {
        callHandler(page, el.__ev.change, { type: 'change', detail: { value: out }, currentTarget: { dataset: el.__ds || {} } });
      }
    });
  }

  // ------------------------------------------------------------- virtual fs

  var VFS = {};
  var tmpSeq = 0;

  function b64ToBytes(b64) {
    var bin = atob(String(b64).replace(/^data:[^,]+,/, ''));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function utf8ToBytes(s) { return new TextEncoder().encode(s); }
  function bytesToUtf8(b) { return new TextDecoder('utf-8').decode(b); }

  var FS = {
    writeFile: function (opts) {
      try {
        var data = opts.data;
        var bytes;
        if (opts.encoding === 'base64') bytes = b64ToBytes(data);
        else if (opts.encoding === 'utf8' || typeof data === 'string') bytes = utf8ToBytes(String(data));
        else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
        else if (data && data.buffer instanceof ArrayBuffer) bytes = new Uint8Array(data.buffer);
        else bytes = utf8ToBytes(String(data));
        VFS[opts.filePath] = { bytes: bytes };
        delete blobCache[opts.filePath];
        opts.success && opts.success({});
        opts.complete && opts.complete({});
      } catch (e) {
        opts.fail && opts.fail({ errMsg: 'writeFile:fail ' + e.message });
        opts.complete && opts.complete({});
      }
    },
    readFile: function (opts) {
      var entry = VFS[opts.filePath];
      if (!entry) { opts.fail && opts.fail({ errMsg: 'readFile:fail no such file' }); return; }
      try {
        var data = opts.encoding === 'base64' ? bytesToB64(entry.bytes) : opts.encoding === 'utf8' ? bytesToUtf8(entry.bytes) : entry.bytes.buffer;
        opts.success && opts.success({ data: data });
        opts.complete && opts.complete({});
      } catch (e) {
        opts.fail && opts.fail({ errMsg: 'readFile:fail ' + e.message });
      }
    },
    access: function (opts) {
      if (VFS[opts.path]) opts.success && opts.success({});
      else opts.fail && opts.fail({ errMsg: 'access:fail no such file' });
    },
    unlink: function (opts) {
      delete VFS[opts.filePath];
      opts.success && opts.success({});
    },
    mkdir: function (opts) { opts.success && opts.success({}); },
  };

  // ------------------------------------------------------------- recorder

  var RecorderManager = function () {
    this._h = {};
  };
  RecorderManager.prototype.onStart = function (cb) { this._h.start = cb; };
  RecorderManager.prototype.onStop = function (cb) { this._h.stop = cb; };
  RecorderManager.prototype.onError = function (cb) { this._h.error = cb; };
  RecorderManager.prototype.onPause = function () {};
  RecorderManager.prototype.onResume = function () {};
  RecorderManager.prototype.start = function (opts) {
    var self = this;
    self.__opts = opts || {};
    if (!NATIVE) {
      setTimeout(function () { self._h.error && self._h.error({ errMsg: 'recorder unavailable' }); }, 50);
      return;
    }
    if (self.__active) return;
    self.__active = true;
    NATIVE.startRecord(Number(opts.sampleRate) || 16000, Number(opts.duration) || 60000);
  };
  RecorderManager.prototype.stop = function () {
    if (!NATIVE) return;
    NATIVE.stopRecord();
  };
  RecorderManager.prototype.pause = function () {};
  RecorderManager.prototype.resume = function () {};

  var recorderManager = new RecorderManager();

  window.__recEvent = function (type, base64, duration, msg) {
    if (type === 'start') {
      recorderManager._h.start && recorderManager._h.start({});
    } else if (type === 'stop') {
      var path = WXFILE + 'tmp/rec-' + (++tmpSeq) + '.wav';
      VFS[path] = { bytes: b64ToBytes(base64) };
      recorderManager.__active = false;
      recorderManager._h.stop && recorderManager._h.stop({ tempFilePath: path, duration: duration || 0, fileSize: 0 });
    } else if (type === 'error') {
      recorderManager.__active = false;
      recorderManager._h.error && recorderManager._h.error({ errMsg: msg || 'record fail' });
    }
  };

  // ------------------------------------------------------------- audio

  function InnerAudioContext() {
    this._h = {};
    this._volume = 1;
    this._el = null;
  }
  InnerAudioContext.prototype._ensure = function () {
    if (this._el) return this._el;
    var self = this;
    var a = new Audio();
    a.preload = 'auto';
    a.addEventListener('ended', function () { self._h.ended && self._h.ended({}); self._playing = false; });
    a.addEventListener('error', function () { self._h.error && self._h.error({ errMsg: 'audio error' }); self._playing = false; });
    a.addEventListener('play', function () { self._h.play && self._h.play({}); });
    a.addEventListener('stop', function () { self._h.stop && self._h.stop({}); });
    a.volume = self._volume;
    this._el = a;
    return a;
  };
  Object.defineProperty(InnerAudioContext.prototype, 'src', {
    get: function () { return this._src; },
    set: function (v) {
      this._src = v;
      var a = this._ensure();
      a.src = fileUrl(v);
      a.load();
    },
  });
  Object.defineProperty(InnerAudioContext.prototype, 'volume', {
    get: function () { return this._volume; },
    set: function (v) { this._volume = v; if (this._el) this._el.volume = v; },
  });
  InnerAudioContext.prototype.play = function () {
    var a = this._ensure();
    var p = a.play();
    if (p && p.catch) p.catch(function () {});
  };
  InnerAudioContext.prototype.pause = function () { if (this._el) this._el.pause(); };
  InnerAudioContext.prototype.stop = function () { if (this._el) { this._el.pause(); try { this._el.currentTime = 0; } catch (e) {} this._h.stop && this._h.stop({}); } };
  InnerAudioContext.prototype.seek = function (s) { if (this._el) this._el.currentTime = s; };
  InnerAudioContext.prototype.destroy = function () { if (this._el) { try { this._el.pause(); } catch (e) {} this._el = null; } };
  InnerAudioContext.prototype.onEnded = function (cb) { this._h.ended = cb; };
  InnerAudioContext.prototype.onError = function (cb) { this._h.error = cb; };
  InnerAudioContext.prototype.onPlay = function (cb) { this._h.play = cb; };
  InnerAudioContext.prototype.onStop = function (cb) { this._h.stop = cb; };

  // ------------------------------------------------------------- http bridge

  var httpSeq = 0;
  var bridgeCallbacks = {};
  var cbSeq = 0;

  window.__httpCb = function (id, status, isBin, body, err) {
    var cb = bridgeCallbacks[id];
    if (!cb) return;
    delete bridgeCallbacks[id];
    if (err) { cb.fail && cb.fail({ errMsg: 'request:fail ' + err }); return; }
    var data = body;
    if (isBin) {
      try { data = b64ToBytes(body).buffer; } catch (e) { data = new ArrayBuffer(0); }
    } else if (typeof body === 'string') {
      try { data = JSON.parse(body); } catch (e) { data = body; }
    }
    cb.success && cb.success({ statusCode: status, data: data, header: {} });
  };

  window.__imgPicked = function (id, dataUrl) {
    var cb = bridgeCallbacks[id];
    if (!cb) return;
    delete bridgeCallbacks[id];
    cb(dataUrl);
  };

  window.__micCb = function (id, granted) {
    var cb = bridgeCallbacks[id];
    if (!cb) return;
    delete bridgeCallbacks[id];
    cb(granted);
  };

  // The native recorder produces 16k mono PCM WAV; pages label message audio
  // as mp3. Correct the label so the backend stores/plays it as WAV.
  function normalizeBody(body) {
    if (!body || typeof body !== 'object') return body;
    var b64 = body.audioBase64;
    if (typeof b64 === 'string' && b64.replace(/^data:[^,]+,/, '').slice(0, 5) === 'UklGR') {
      return Object.assign({}, body, { audioFormat: 'wav' });
    }
    return body;
  }

  function nativeRequest(opts) {
    var id = 'r' + (++httpSeq);
    var headers = opts.header || {};
    var payload = {
      method: String(opts.method || 'GET').toUpperCase(),
      url: opts.url,
      headers: headers,
      timeout: opts.timeout || 20000,
      binary: opts.responseType === 'arraybuffer',
    };
    var body = normalizeBody(opts.data);
    if (body !== undefined && body !== null) {
      if (typeof body === 'string') payload.body = body;
      else payload.body = JSON.stringify(body);
    }
    bridgeCallbacks[id] = { success: opts.success, fail: opts.fail, complete: opts.complete };
    try {
      NATIVE.http(id, JSON.stringify(payload));
    } catch (e) {
      delete bridgeCallbacks[id];
      opts.fail && opts.fail({ errMsg: 'request:fail ' + e.message });
    }
  }

  function webRequest(opts) {
    var init = { method: String(opts.method || 'GET').toUpperCase(), headers: opts.header || {} };
    var body = normalizeBody(opts.data);
    if (body !== undefined && init.method !== 'GET') init.body = typeof body === 'string' ? body : JSON.stringify(body);
    fetch(opts.url, init).then(function (res) {
      var isBin = opts.responseType === 'arraybuffer';
      return (isBin ? res.arrayBuffer() : res.text()).then(function (body) {
        var data = body;
        if (!isBin) { try { data = JSON.parse(body); } catch (e) {} }
        opts.success && opts.success({ statusCode: res.status, data: data, header: {} });
        opts.complete && opts.complete({});
      });
    }).catch(function (err) {
      opts.fail && opts.fail({ errMsg: 'request:fail ' + (err && err.message ? err.message : 'network') });
      opts.complete && opts.complete({});
    });
  }

  // ------------------------------------------------------------- wx shim

  var STORE_PREFIX = 'wx:';
  function storeGet(key) {
    var raw = null;
    try { raw = localStorage.getItem(STORE_PREFIX + key); } catch (e) {}
    if (raw === null) return '';
    try { return JSON.parse(raw); } catch (e) { return raw; }
  }
  function storeSet(key, val) { try { localStorage.setItem(STORE_PREFIX + key, JSON.stringify(val === undefined ? null : val)); } catch (e) {} }

  function navTo(route, query, opts, mode) {
    router.open(route, query, mode, opts);
  }

  var wx = {
    env: { USER_DATA_PATH: WXFILE + 'usr' },
    request: function (opts) {
      if (NATIVE) nativeRequest(opts);
      else webRequest(opts);
    },
    getStorageSync: function (key) { return storeGet(key); },
    setStorageSync: function (key, val) { storeSet(key, val); },
    removeStorageSync: function (key) { try { localStorage.removeItem(STORE_PREFIX + key); } catch (e) {} },
    clearStorageSync: function () { try { localStorage.clear(); } catch (e) {} },
    getStorageInfoSync: function () { return { keys: Object.keys(localStorage), currentSize: 0, limitSize: 10240 }; },

    showToast: function (opts) { toast(opts || {}); opts && opts.success && opts.success({ errMsg: 'showToast:ok' }); },
    hideToast: function () {},
    showLoading: function (opts) { showLoading(opts || {}); },
    hideLoading: function () { hideLoading(); },
    showModal: function (opts) { modal(opts || {}); },
    showActionSheet: function (opts) { actionSheet(opts || {}); },

    navigateTo: function (opts) {
      router.navigate(opts.url, 'push', opts);
    },
    redirectTo: function (opts) {
      router.navigate(opts.url, 'replace', opts);
    },
    navigateBack: function (opts) {
      router.back(opts && opts.delta ? opts.delta : 1, opts);
    },
    reLaunch: function (opts) {
      router.navigate(opts.url, 'relaunch', opts);
    },
    switchTab: function (opts) {
      router.navigate(opts.url, 'tab', opts);
    },

    setNavigationBarTitle: function (opts) {
      applyChrome(currentPage(), opts && opts.title);
    },
    pageScrollTo: function (opts) {
      var top = Number(opts.scrollTop) || 0;
      if (opts.duration === 0) window.scrollTo(0, top);
      else window.scrollTo({ top: top, behavior: 'smooth' });
    },
    stopPullDownRefresh: function () { pull.stop(); },
    setClipboardData: function (opts) {
      if (NATIVE) NATIVE.clipboard(String(opts.data || ''));
      else if (navigator.clipboard) navigator.clipboard.writeText(String(opts.data || '')).catch(function () {});
      opts && opts.success && opts.success({});
    },

    getAccountInfoSync: function () {
      return { miniProgram: { appId: 'wx28b5da3b22f0fd23', envVersion: 'release', version: VERSION } };
    },
    getSystemInfoSync: function () {
      return {
        platform: 'android', system: 'Android ' + (NATIVE ? (NATIVE.androidVersion ? NATIVE.androidVersion() : '') : ''),
        windowWidth: window.innerWidth, windowHeight: window.innerHeight,
        screenWidth: window.innerWidth, screenHeight: window.innerHeight,
        pixelRatio: window.devicePixelRatio || 2, statusBarHeight: 24, version: VERSION,
      };
    },

    getWindowInfo: function () {
      return {
        pixelRatio: window.devicePixelRatio || 2,
        windowWidth: window.innerWidth, windowHeight: window.innerHeight,
        screenWidth: window.screen ? window.screen.width : window.innerWidth,
        screenHeight: window.screen ? window.screen.height : window.innerHeight,
        statusBarHeight: 24, screenTop: 0,
        safeArea: { left: 0, top: 24, right: window.innerWidth, bottom: window.innerHeight, width: window.innerWidth, height: Math.max(0, window.innerHeight - 24) },
      };
    },

    getSetting: function (opts) {
      if (!NATIVE) { opts.success && opts.success({ authSetting: {} }); return; }
      var id = 'm' + (++cbSeq);
      bridgeCallbacks[id] = function (granted) {
        var auth = {};
        if (granted) auth['scope.record'] = true;
        opts.success && opts.success({ authSetting: auth });
        opts.complete && opts.complete({});
      };
      NATIVE.checkMic(id);
    },
    openSetting: function (opts) {
      if (!NATIVE) { opts.success && opts.success({ authSetting: {} }); return; }
      var id = 'm' + (++cbSeq);
      bridgeCallbacks[id] = function (granted) {
        var auth = {};
        if (granted) auth['scope.record'] = true;
        opts.success && opts.success({ authSetting: auth });
      };
      NATIVE.requestMic(id);
    },

    getFileSystemManager: function () { return FS; },
    getRecorderManager: function () { return recorderManager; },
    createInnerAudioContext: function () { return new InnerAudioContext(); },

    previewImage: function (opts) { imagePreview(opts || {}); },

    downloadFile: function (opts) {
      opts = opts || {};
      wx.request({
        url: opts.url,
        method: 'GET',
        header: opts.header || {},
        timeout: opts.timeout || 60000,
        responseType: 'arraybuffer',
        success: function (res) {
          var data = res.data;
          if (res.statusCode >= 200 && res.statusCode < 300 && data && data.byteLength) {
            var path = WXFILE + 'tmp/dl-' + (++tmpSeq) + extOfBytes(data);
            VFS[path] = { bytes: new Uint8Array(data) };
            delete blobCache[path];
            opts.success && opts.success({ statusCode: res.statusCode, tempFilePath: path });
          } else {
            opts.success && opts.success({ statusCode: res.statusCode, tempFilePath: '' });
          }
          opts.complete && opts.complete({});
        },
        fail: function (err) {
          opts.fail && opts.fail({ errMsg: (err && err.errMsg) || 'downloadFile:fail' });
          opts.complete && opts.complete({});
        },
      });
    },

    shareFileMessage: function (opts) {
      var entry = VFS[opts.filePath];
      if (!entry || !NATIVE) { opts.fail && opts.fail({ errMsg: 'share:fail unsupported' }); return; }
      NATIVE.share(bytesToB64(entry.bytes), String(opts.fileName || 'file'), mimeOf(opts.filePath));
      opts.success && opts.success({});
    },

    login: function (opts) {
      setTimeout(function () {
        opts.fail && opts.fail({ errMsg: '微信登录在 App 内暂未开放，请使用账号密码登录' });
        opts.complete && opts.complete({});
      }, 30);
    },
    exitMiniProgram: function () { if (NATIVE) NATIVE.exitApp(); },

    createSelectorQuery: function () {
      var ops = [];
      function describe(el, op) {
        if (!el) return null;
        var f = op.fields || {};
        var r = null;
        function rect() { if (!r) r = el.getBoundingClientRect(); return r; }
        if (op.rect) {
          var b = rect();
          return { id: el.id || '', dataset: el.__ds || {}, left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
        }
        if (op.scroll) {
          return { scrollTop: el.scrollTop || 0, scrollLeft: el.scrollLeft || 0, scrollHeight: el.scrollHeight || 0, scrollWidth: el.scrollWidth || 0 };
        }
        var out = {};
        if (f.id) out.id = el.id || '';
        if (f.dataset) out.dataset = el.__ds || {};
        if (f.node) out.node = el;
        if (f.size) { var b2 = rect(); out.width = b2.width; out.height = b2.height; }
        if (f.rect) { var b3 = rect(); out.left = b3.left; out.right = b3.right; out.top = b3.top; out.bottom = b3.bottom; out.width = b3.width; out.height = b3.height; }
        if (f.scrollOffset) { out.scrollTop = el.scrollTop || 0; out.scrollLeft = el.scrollLeft || 0; out.scrollHeight = el.scrollHeight || 0; out.scrollWidth = el.scrollWidth || 0; }
        if (f.properties) out.properties = el.__p || {};
        if (f.context) { try { out.context = el.getContext ? el.getContext('2d') : null; } catch (e) { out.context = null; } }
        if (f.computedStyle && Array.isArray(f.computedStyle)) {
          try {
            var cs = getComputedStyle(el); out.computedStyle = {};
            f.computedStyle.forEach(function (k) { out.computedStyle[k] = cs.getPropertyValue(k) || cs[k]; });
          } catch (e) { out.computedStyle = {}; }
        }
        return out;
      }
      var api = {
        in: function () { return api; },
        select: function (sel) { ops.push({ all: false, sel: sel, fields: null, rect: false, scroll: false, cb: null }); return api; },
        selectAll: function (sel) { ops.push({ all: true, sel: sel, fields: null, rect: false, scroll: false, cb: null }); return api; },
        selectViewport: function () { ops.push({ all: false, viewport: true, fields: null, rect: false, scroll: false, cb: null }); return api; },
        fields: function (f, cb) { var op = ops[ops.length - 1]; if (op) { op.fields = f || {}; if (cb) op.cb = cb; } return api; },
        boundingClientRect: function (cb) { var op = ops[ops.length - 1]; if (op) { op.rect = true; if (cb) op.cb = cb; } return api; },
        scrollOffset: function (cb) { var op = ops[ops.length - 1]; if (op) { op.scroll = true; if (cb) op.cb = cb; } return api; },
        exec: function (cb) {
          var page = currentPage();
          var root = (page && page.__root) || document;
          var res = ops.map(function (op) {
            if (op.viewport) {
              if (op.rect) return { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight, width: window.innerWidth, height: window.innerHeight };
              return { scrollTop: window.scrollY || 0, scrollLeft: window.scrollX || 0, scrollHeight: document.documentElement.scrollHeight, scrollWidth: document.documentElement.scrollWidth };
            }
            var nodes = [];
            try {
              if (op.all) nodes = Array.prototype.slice.call(root.querySelectorAll(op.sel));
              else { var one = root.querySelector(op.sel); nodes = one ? [one] : []; }
            } catch (e) { nodes = []; }
            var items = nodes.map(function (el) { return describe(el, op); });
            if (op.all) return items;
            return items.length ? items[0] : null;
          });
          for (var i = 0; i < ops.length; i++) {
            if (ops[i].cb) { try { ops[i].cb(res[i]); } catch (e) {} }
          }
          cb && cb(res);
        },
      };
      return api;
    },
    nextTick: function (fn) { Promise.resolve().then(fn); },
    setEnableDebug: function () {},
  };
  window.wx = wx;

  // ------------------------------------------------------------- chrome

  function luminance(hex) {
    var h = String(hex || '').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var r = parseInt(h.slice(0, 2), 16) || 0;
    var g = parseInt(h.slice(2, 4), 16) || 0;
    var b = parseInt(h.slice(4, 6), 16) || 0;
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }

  function applyChrome(page, titleOverride) {
    if (!NATIVE) return;
    var cfg = page ? page.__cfg || {} : {};
    var win = CFG.window || {};
    var bg = cfg.navigationBarBackgroundColor || win.navigationBarBackgroundColor || '#12241f';
    var fg = cfg.navigationBarTextStyle || win.navigationBarTextStyle || 'white';
    var title = titleOverride || cfg.navigationBarTitleText || win.navigationBarTitleText || '云班长';
    var canBack = stack.length > 1;
    NATIVE.setChrome(JSON.stringify({
      title: title,
      bg: bg,
      fg: fg,
      back: canBack,
      lightStatusBar: luminance(bg) > 0.6 || fg === 'black',
    }));
  }

  var tabsSent = false;
  function initTabs() {
    if (!NATIVE || !CFG.tabBar || !CFG.tabBar.list) return;
    if (tabsSent) return;
    tabsSent = true;
    try {
      NATIVE.setTabs(JSON.stringify(CFG.tabBar.list.map(function (t) {
        return { pagePath: t.pagePath, text: t.text, icon: t.iconPath, sel: t.selectedIconPath };
      })));
    } catch (e) { warn('setTabs failed', e); }
  }

  function updateTabs() {
    if (!NATIVE) return;
    initTabs();
    var route = currentPage() ? currentPage().route : '';
    NATIVE.setTab(TAB_ROUTES.indexOf(route));
  }

  window.__appBack = function () {
    if (stack.length > 1) { router.back(1); return true; }
    return false;
  };

  window.__appResume = function () {
    var p = currentPage();
    if (p && p.__mounted && typeof p.onShow === 'function') {
      try { p.onShow(); } catch (e) { console.error(e); }
    }
  };

  // ------------------------------------------------------------- pull down

  var pull = { active: false, startY: 0, dist: 0, el: null, page: null, busy: false,
    stop: function () {
      this.busy = false;
      if (this.el) {
        this.el.classList.remove('spin');
        this.el.style.transition = 'transform .22s, opacity .22s';
        this.el.style.transform = 'translateY(0)';
        var self = this;
        setTimeout(function () {
          if (!self.busy && self.el) { self.el.classList.remove('show'); self.el.style.opacity = '0'; }
        }, 240);
      }
    },
  };

  function setupPull(page, rootEl) {
    if (pull.el) { pull.el.remove(); pull.el = null; }
    if (!page.__cfg || !page.__cfg.enablePullDownRefresh) return;
    var ind = document.createElement('div');
    ind.className = 'wx-pulldown';
    ind.innerHTML = '<div class="wx-pulldown-spin"></div>';
    uiRoot().appendChild(ind);
    pull.el = ind;
    pull.page = page;
    var touchStart = function (e) {
      if (pull.busy || window.scrollY > 0) return;
      pull.startY = e.touches[0].clientY;
      pull.dist = 0;
    };
    var touchMove = function (e) {
      if (pull.busy || !pull.startY || window.scrollY > 0) return;
      pull.dist = e.touches[0].clientY - pull.startY;
      if (pull.dist > 0 && pull.dist < 140) {
        ind.classList.add('show');
        ind.style.opacity = '1';
        ind.style.transition = 'none';
        ind.style.transform = 'translateY(' + Math.min(pull.dist * 0.5, 60) + 'px)';
      }
    };
    var touchEnd = function () {
      if (pull.busy) return;
      if (pull.dist > 80) {
        pull.busy = true;
        ind.classList.add('spin');
        ind.style.transition = 'transform .2s';
        ind.style.transform = 'translateY(48px)';
        var p = pull.page;
        if (p && typeof p.onPullDownRefresh === 'function') {
          try { p.onPullDownRefresh(); } catch (e) { console.error(e); }
          setTimeout(function () { if (pull.busy) pull.stop(); }, 8000);
        } else pull.stop();
      } else {
        pull.stop();
      }
      pull.startY = 0;
      pull.dist = 0;
    };
    rootEl.addEventListener('touchstart', touchStart, { passive: true });
    rootEl.addEventListener('touchmove', touchMove, { passive: true });
    rootEl.addEventListener('touchend', touchEnd, { passive: true });
  }

  // ------------------------------------------------------------- router

  var stack = [];
  var tabCache = {};
  var navLock = false;
  var deferredNav = [];

  function currentPage() { return stack.length ? stack[stack.length - 1] : null; }

  function parseUrl(url) {
    var s = String(url || '');
    var qi = s.indexOf('?');
    var route = qi < 0 ? s : s.slice(0, qi);
    var query = {};
    if (qi >= 0) {
      s.slice(qi + 1).split('&').forEach(function (kv) {
        if (!kv) return;
        var i = kv.indexOf('=');
        var k = i < 0 ? kv : kv.slice(0, i);
        var v = i < 0 ? '' : kv.slice(i + 1);
        try { query[decodeURIComponent(k)] = decodeURIComponent(v); } catch (e) { query[k] = v; }
      });
    }
    route = route.replace(/^\//, '');
    return { route: route, query: query };
  }

  function loadPageDef(route) {
    if (!PAGE_DEFS[route]) throw new Error('page not found: ' + route);
    if (!PAGE_DEFS[route].cfgInstance) {
      pendingPage = null;
      try { requireModule(route + '.js'); } catch (e) { console.error('page module failed: ' + route, e); }
      PAGE_DEFS[route].cfgInstance = pendingPage || {};
    }
    return PAGE_DEFS[route];
  }

  function instantiate(route, query) {
    var def = loadPageDef(route);
    var cfg = def.cfgInstance;
    var page = {};
    for (var k in cfg) { if (Object.prototype.hasOwnProperty.call(cfg, k)) page[k] = cfg[k]; }
    page.route = route;
    page.options = query || {};
    page.data = deepClone(cfg.data || {});
    if (route === 'pages/mine/index' && page.data.version) page.data.version = VERSION;
    page.__def = def;
    page.__cfg = def.cfg || {};
    page.__mounted = false;
    page.setData = function (obj, cb) {
      if (!obj) { if (cb) Promise.resolve().then(cb); return; }
      for (var key in obj) {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
        setPath(page.data, key, obj[key]);
      }
      page.__dirty = true;
      if (page.__pending) { page.__cb = cb || page.__cb; return; }
      page.__pending = true;
      Promise.resolve().then(function () {
        page.__pending = false;
        flush(page);
        var f = page.__cb; page.__cb = null;
        if (cb) cb();
        if (f) f();
      });
    };
    return page;
  }

  function flush(page) {
    if (!page.__mounted || !page.__root || !page.__def) return;
    window.__x = page.__def.x || [];
    var v;
    try { v = page.__def.render(page.data); } catch (e) { console.error('render failed: ' + page.route, e); return; }
    var olds = page.__vnode || [];
    patchChildren(page.__root, olds, v);
    page.__vnode = v;
    postPatch(page);
  }

  function postPatch(page) {
    var rootEl = page.__root;
    var scrollers = rootEl.querySelectorAll('.wx-scrollview');
    for (var i = 0; i < scrollers.length; i++) {
      var el = scrollers[i];
      if (el.__intoView && el.__intoView !== el.__lastInto) {
        el.__lastInto = el.__intoView;
        var target = el.querySelector('#' + cssEscape(el.__intoView));
        if (target) {
          if (el.__anim) target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          else target.scrollIntoView({ block: 'nearest' });
        }
      }
      if (el.__scrollTop !== undefined && el.__scrollTop !== el.__lastTop) {
        el.__lastTop = el.__scrollTop;
        el.scrollTop = Number(el.__scrollTop) || 0;
      }
    }
  }

  function cssEscape(s) {
    if (window.CSS && CSS.escape) return CSS.escape(s);
    return String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  }

  function mount(page) {
    var def = page.__def;
    var style = document.getElementById('page-css');
    if (!style) { style = document.createElement('style'); style.id = 'page-css'; document.head.appendChild(style); }
    style.textContent = def.css || '';
    var rootEl = document.createElement('div');
    rootEl.className = 'page-scope';
    ROOT.innerHTML = '';
    ROOT.appendChild(rootEl);
    page.__root = rootEl;
    page.__vnode = [];
    page.__mounted = true;
    rootEl.addEventListener('click', fireTap);
    rootEl.addEventListener('input', onRootInput);
    rootEl.addEventListener('keydown', onRootKeydown);
    rootEl.addEventListener('focusin', onRootFocus);
    rootEl.addEventListener('focusout', onRootBlur);
    setupPull(page, rootEl);
    flush(page);
    window.scrollTo(0, page.__scrollY || 0);
    if (page.__scrollY) { setTimeout(function () { window.scrollTo(0, page.__scrollY || 0); }, 30); }
  }

  function unmount(page) {
    page.__mounted = false;
    page.__scrollY = window.scrollY;
    if (page.__root) {
      page.__root.removeEventListener('click', fireTap);
      page.__root.removeEventListener('input', onRootInput);
      page.__root.removeEventListener('keydown', onRootKeydown);
      page.__root.removeEventListener('focusin', onRootFocus);
      page.__root.removeEventListener('focusout', onRootBlur);
    }
    ROOT.innerHTML = '';
    page.__root = null;
    page.__vnode = [];
    if (pull.el) { pull.el.remove(); pull.el = null; }
    hideLoading();
  }

  function call(page, name) {
    if (page && typeof page[name] === 'function') {
      try { page[name].apply(page, Array.prototype.slice.call(arguments, 2)); } catch (e) { console.error(name + ' failed', e); }
    }
  }

  function runNav(fn) {
    if (navLock) { deferredNav.push(fn); return; }
    navLock = true;
    try { fn(); } catch (e) { console.error('navigation failed', e); } finally { navLock = false; }
    var q = deferredNav;
    deferredNav = [];
    for (var i = 0; i < q.length; i++) runNav(q[i]);
  }

  function pushPage(route, query) {
    var cur = currentPage();
    if (cur) {
      cur.__scrollY = window.scrollY;
      call(cur, 'onHide');
      if (cur.__mounted) unmount(cur);
    }
    var page = instantiate(route, query || {});
    if (TAB_ROUTES.indexOf(route) >= 0) tabCache[route] = page;
    stack.push(page);
    applyChrome(page);
    updateTabs();
    call(page, 'onLoad', query || {});
    mount(page);
    call(page, 'onShow');
    applyChrome(page);
    updateTabs();
  }

  function popPages(count) {
    for (var i = 0; i < count && stack.length > 1; i++) {
      var p = stack.pop();
      if (p.__mounted) unmount(p);
      call(p, 'onUnload');
      hideLoading();
    }
    var top = currentPage();
    if (top) {
      if (!top.__mounted) mount(top);
      call(top, 'onShow');
      applyChrome(top);
      updateTabs();
    }
  }

  function relaunch(route, query) {
    while (stack.length) {
      var p = stack.pop();
      if (p.__mounted) unmount(p);
      call(p, 'onUnload');
    }
    pushPage(route, query);
  }

  function replaceTop(route, query) {
    if (stack.length) {
      var p = stack.pop();
      if (p.__mounted) unmount(p);
      call(p, 'onUnload');
    }
    pushPage(route, query);
  }

  function switchTab(route, query) {
    var cur = currentPage();
    if (cur) {
      cur.__scrollY = window.scrollY;
      call(cur, 'onHide');
      if (cur.__mounted) unmount(cur);
    }
    while (stack.length) {
      var p = stack.pop();
      if (TAB_ROUTES.indexOf(p.route) >= 0) tabCache[p.route] = p;
      else call(p, 'onUnload');
    }
    var page = tabCache[route];
    if (!page) {
      page = instantiate(route, query || {});
      tabCache[route] = page;
      stack.push(page);
      applyChrome(page);
      updateTabs();
      call(page, 'onLoad', query || {});
      mount(page);
    } else {
      stack.push(page);
      if (!page.__mounted) mount(page);
    }
    call(page, 'onShow');
    applyChrome(page);
    updateTabs();
  }

  var router = {
    navigate: function (url, mode, opts) {
      var parsed = parseUrl(url);
      if (!PAGE_DEFS[parsed.route]) {
        opts && opts.fail && opts.fail({ errMsg: 'page not found: ' + parsed.route });
        return;
      }
      runNav(function () {
        if (mode === 'relaunch') relaunch(parsed.route, parsed.query);
        else if (mode === 'tab') switchTab(parsed.route, parsed.query);
        else if (mode === 'replace') replaceTop(parsed.route, parsed.query);
        else pushPage(parsed.route, parsed.query);
        opts && opts.success && opts.success({});
      });
    },
    back: function (delta, opts) {
      if (stack.length <= 1) { opts && opts.fail && opts.fail({ errMsg: 'navigateBack:fail already first' }); return; }
      runNav(function () { popPages(delta || 1); });
      opts && opts.success && opts.success({});
    },
    start: function (route, query) {
      runNav(function () { pushPage(route, query); });
    },
  };

  // Expose for diagnostics
  window.__router = router;

  // ------------------------------------------------------------- boot

  function boot() {
    var pages = CFG.pages || [];
    // The shell follows the compiled API base; no user-editable server address.
    if (NATIVE) { try { wx.removeStorageSync('apiBase'); } catch (e) {} }
    requireModule('app.js');
    if (appInstance && typeof appInstance.onLaunch === 'function') {
      try { appInstance.onLaunch.call(appInstance); } catch (e) { console.error('onLaunch failed', e); }
    }
    var start = pages[0] || 'pages/home/index';
    router.start(start, {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  log('ubt-Companion shell runtime ' + VERSION);
})();
