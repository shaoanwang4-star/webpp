/* 漫库 app.js —— 上传/阅读/弹幕/好友/防盗 一体（纯前端，无构建，可直接双击 index.html）
 * 视图：#/home 书库（游客可读） #/book/:id 阅读器 #/new + /#/edit/:id 发布与编辑（仅发布者）
 *      #/mine 我的漫画（含删除） #/friends 好友 #/login 登录/游客
 */
(function () {
'use strict';
const MH = (window.MH = window.MH || {});
const NS = 'mh1.';

/* ============ 1. 小工具 ============ */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html != null) n.innerHTML = html; return n; };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = (p) => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const now = () => Date.now();
const fmtBytes = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
const fmtDate = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const hex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
MH.$ = $; MH.$$ = $$; MH.el = el; MH.esc = esc; MH.uid = uid; MH.clamp = clamp; MH.now = now;
MH.fmtBytes = fmtBytes; MH.fmtDate = fmtDate;

MH.toast = function (msg, kind) {
  const t = el('div', 'toast' + (kind ? ' ' + kind : ''), esc(msg));
  $('#toasts').appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 320); }, kind === 'bad' ? 3200 : 2000);
};

/* 通用弹窗：返回 Promise，resolve 点击的按钮索引（-1 = 关闭） */
MH.dialog = function (opt) {
  const o = Object.assign({ title: '', body: '', buttons: [{ text: '好' }], html: false }, opt);
  const mask = $('#modal'), box = $('.modal-box', mask);
  $('[data-el=modal-title]', box).textContent = o.title;
  const body = $('[data-el=modal-body]', box);
  body.innerHTML = '';
  if (typeof o.body === 'string') body[o.html ? 'innerHTML' : 'textContent'] = o.body;
  else body.appendChild(o.body);
  const foot = $('[data-el=modal-foot]', box);
  foot.innerHTML = '';
  return new Promise((resolve) => {
    const done = (i) => { mask.classList.add('hidden'); document.removeEventListener('keydown', onKey); resolve(i); };
    o.buttons.forEach((b, i) => {
      const btn = el('button', 'btn ' + (b.kind || 'ghost'), esc(b.text));
      btn.onclick = () => done(i);
      foot.appendChild(btn);
    });
    const onKey = (e) => { if (e.key === 'Escape') done(-1); };
    document.addEventListener('keydown', onKey);
    $('.x', box).onclick = () => done(-1);
    mask.classList.remove('hidden');
  });
};
MH.confirm = (text, title) => MH.dialog({ title: title || '请确认', body: text, buttons: [{ text: '取消' }, { text: '确定', kind: 'red' }] }).then((i) => i === 1);
MH.prompt = (title, val, ph) => {
  const inp = el('input'); inp.style.width = '100%'; inp.value = val || ''; inp.placeholder = ph || '';
  return MH.dialog({ title, body: inp, buttons: [{ text: '取消' }, { text: '确定', kind: 'blue' }] }).then((i) => (i === 1 ? inp.value.trim() : null));
};

/* ============ 2. 存储层 ============ */
MH.store = {
  get(k, def) {
    try { const s = localStorage.getItem(NS + k); return s == null ? def : JSON.parse(s); }
    catch (e) { return def; }
  },
  set(k, v) {
    try { localStorage.setItem(NS + k, JSON.stringify(v)); return true; }
    catch (e) { MH.toast('本机存储空间已满，请删除部分漫画图片', 'bad'); return false; }
  },
  del(k) { localStorage.removeItem(NS + k); },
  allKeys() { return Object.keys(localStorage).filter((k) => k.startsWith(NS)); },
};
MH.prefs = Object.assign({
  volumeKeys: true, wasd: true, tapFlip: true, swipe: true, longStrip: false, autoPage: false, autoSec: 8,
  sepia: false, fitWidth: true, secBlur: true, dmSpeed: 8, dmOpacity: 90, dmDensity: 6, dmFriends: false,
}, MH.store.get('prefs', {}));
MH.savePrefs = () => MH.store.set('prefs', MH.prefs);

/* IndexedDB 存图片二进制；不可用时退回 localStorage dataURL */
MH.blobs = (function () {
  const DB = 'mh-images', STORE = 'blobs';
  let p = null;
  function open() {
    if (p) return p;
    p = new Promise((res, rej) => {
      if (!window.indexedDB) return rej(new Error('no idb'));
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error || new Error('idb fail'));
    });
    return p;
  }
  async function tx(mode, fn) {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      let out;
      if (req && 'result' in req) req.onsuccess = () => { out = req.result; };
      t.oncomplete = () => res(out);
      t.onerror = t.onabort = () => rej(t.error || new Error('tx fail'));
    });
  }
  return {
    async put(id, blob) {
      try { await tx('readwrite', (s) => s.put(blob, id)); return 'idb'; }
      catch (e) {
        const dataUrl = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
        if (!MH.store.set('fb_' + id, dataUrl)) throw new Error('图片保存失败：浏览器存储不可用');
        return 'ls';
      }
    },
    async get(id) {
      try { const r = await tx('readonly', (s) => s.get(id)); if (r) return r; } catch (e) {}
      const d = MH.store.get('fb_' + id, null);
      if (!d) return null;
      const bin = await (await fetch(d)).blob();
      return bin;
    },
    async del(id) {
      try { await tx('readwrite', (s) => s.delete(id)); } catch (e) {}
      MH.store.del('fb_' + id);
    },
    async clear() { try { await tx('readwrite', (s) => s.clear()); } catch (e) {} },
  };
})();

/* ============ 3. 图片：本地优先 + 可选 Firebase 镜像 ============ */
MH.cloud = (function () {
  // 沿用原项目的 Firebase 配置；离线、file:// 或未开 Storage 时自动失败并退回本机 IndexedDB，不影响使用
  const CONFIG = {
    apiKey: 'AIzaSyAq3yaKRBjjEDNFZL3R6GpBg_Yu8jWAucE', authDomain: 'mh78-37fe8.firebaseapp.com',
    projectId: 'mh78-37fe8', storageBucket: 'mh78-37fe8.firebasestorage.app',
    messagingSenderId: '111337754088', appId: '1:111337754088:web:c726e6f4555ff9ef82e85d',
  };
  let mod = null;
  async function sdk() {
    if (mod) return mod;
    const [a, s] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.12.0/firebase-storage.js'),
    ]);
    if (!a.getApps || !a.getApps()) a.initializeApp(CONFIG);
    mod = { s, storage: s.getStorage() };
    return mod;
  }
  return {
    enabled: true,
    async push(id, blob, user) {
      if (!this.enabled || !blob) return '';
      try {
        const { s, storage } = await sdk();
        const r = s.ref(storage, `uploads/${user || 'guest'}/${id}`);
        await s.uploadBytes(r, blob, { contentType: blob.type || 'image/jpeg' });
        return await s.getDownloadURL(r);
      } catch (e) { this.enabled = false; return ''; }
    },
    async remove(id, user) {
      if (!this.enabled) return;
      try { const { s, storage } = await sdk(); await s.deleteObject(s.ref(storage, `uploads/${user || 'guest'}/${id}`)); } catch (e) {}
    },
  };
})();

MH.images = (function () {
  const urls = new Map();
  function dims(blob) {
    return new Promise((res) => {
      const url = URL.createObjectURL(blob), im = new Image();
      im.onload = () => { res({ w: im.naturalWidth, h: im.naturalHeight }); URL.revokeObjectURL(url); };
      im.onerror = () => { res({ w: 0, h: 0 }); URL.revokeObjectURL(url); };
      im.src = url;
    });
  }
  async function toBlob(src) {
    if (src instanceof Blob) return src;
    if (typeof src === 'string' && src.startsWith('data:')) return await (await fetch(src)).blob();
    const r = await fetch(src); return await r.blob();
  }
  return {
    dims,
    /* 新增图片：写入本机 IndexedDB（可选云镜像），返回页面引用 */
    async add(file, user) {
      const blob = await toBlob(file);
      if (!/^image\//.test(blob.type || '') ) throw new Error('只能上传图片文件');
      const id = uid('img');
      await MH.blobs.put(id, blob);
      const d = await dims(blob);
      const ref = { id, w: d.w, h: d.h, bytes: blob.size, type: blob.type };
      MH.cloud.push(id, blob, user).then((u) => { if (u) ref.remote = u; });
      return ref;
    },
    /* 覆盖保存（修图后替换本页图） */
    async replace(ref, file, user) {
      const blob = await toBlob(file);
      await MH.blobs.put(ref.id, blob);
      const d = await dims(blob);
      ref.w = d.w; ref.h = d.h; ref.bytes = blob.size; ref.type = blob.type;
      if (MH.cloud.enabled) MH.cloud.push(ref.id, blob, user).then((u) => { if (u) ref.remote = u; });
      urls.delete(ref.id);
      return ref;
    },
    async urlOf(ref) {
      if (!ref) return '';
      if (typeof ref === 'string') return ref;
      if (urls.has(ref.id)) return urls.get(ref.id);
      const blob = await MH.blobs.get(ref.id);
      if (blob) { const u = URL.createObjectURL(blob); urls.set(ref.id, u); return u; }
      if (ref.remote) { urls.set(ref.id, ref.remote); return ref.remote; }
      throw new Error('图片已丢失（可能被清理过本机数据）');
    },
    async drop(ref) {
      if (!ref || !ref.id) return;
      await MH.blobs.del(ref.id);
      MH.cloud.remove(ref.id, MH.auth.keyName());
      if (urls.has(ref.id)) { URL.revokeObjectURL(urls.get(ref.id)); urls.delete(ref.id); }
    },
    dropAll() { urls.forEach((u) => { if (u.startsWith('blob:')) URL.revokeObjectURL(u); }); urls.clear(); },
  };
})();

function loadImg(src) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.decoding = 'async';
    if (/^https?:/i.test(src)) im.crossOrigin = 'anonymous';
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('图片解码失败'));
    im.src = src;
  });
}
MH.loadImg = loadImg;

/* ============ 4. HTML 白名单过滤（文字页支持少量标签，堵住原版的 XSS） ============ */
const ALLOW = { P: [], BR: [], DIV: [], SPAN: ['style'], B: [], STRONG: [], I: [], EM: [], U: [], S: [], H2: [], H3: [], H4: [], UL: [], OL: [], LI: [], BLOCKQUOTE: [], PRE: [], CODE: [], HR: [] };
const STYLE_OK = /^(color|background-color|font-weight|font-style|text-align|font-size):/i;
MH.sanitize = function (html) {
  const doc = new DOMParser().parseFromString('<body><div>' + String(html || '') + '</div></body>', 'text/html');
  const root = doc.body.firstElementChild;
  (function walk(node) {
    Array.from(node.children).forEach((c) => {
      const tag = c.tagName;
      if (!ALLOW[tag]) { c.replaceWith(doc.createTextNode(c.textContent)); return; }
      Array.from(c.attributes).forEach((a) => {
        const n = a.name.toLowerCase();
        if (!ALLOW[tag].includes(n)) c.removeAttribute(a.name);
        else if (n === 'style' && !STYLE_OK.test(a.value.trim())) c.removeAttribute(a.name);
        else if (n === 'style') {
          const keep = a.value.split(';').map((s) => s.trim()).filter((s) => STYLE_OK.test(s));
          c.setAttribute('style', keep.join(';'));
        }
      });
      walk(c);
    });
  })(root);
  return root.innerHTML;
};

/* ============ 5. 账号（游客可读，登录才能发布/编辑/好友） ============ */
MH.auth = (function () {
  async function digest(msg) {
    const data = new TextEncoder().encode(msg);
    if (window.crypto && crypto.subtle) { try { return hex(await crypto.subtle.digest('SHA-256', data)); } catch (e) {} }
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < data.length; i++) { h1 = Math.imul(h1 ^ data[i], 16777619) >>> 0; h2 = Math.imul(h2 + data[i] + i, 2246822519) >>> 0; }
    return 'w' + h1.toString(16) + h2.toString(16);
  }
  const users = () => MH.store.get('users', {});
  const save = (u) => MH.store.set('users', u);
  const key = (name) => String(name).trim().toLowerCase();

  return {
    keyName() { const s = this.current(); return s ? (s.guest ? 'guest' : s.name) : 'anon'; },
    users,
    current() {
      const s = MH.store.get('session', null);
      if (!s) return null;
      if (s.guest) return { guest: true, name: s.name || '游客', pen: s.name || '游客' };
      const u = users()[key(s.name)];
      return u ? { guest: false, name: u.name, key: key(u.name), pen: u.pen || u.name, color: u.color } : null;
    },
    async init() {
      const u = users();
      if (!u.admin) {
        const salt = Math.random().toString(36).slice(2, 12);
        u.admin = { name: 'admin', salt, pass: await digest(salt + ':admin:123456'), pen: '管理员', joined: now(), color: '#007bff' };
        save(u);
      }
      if (!MH.store.get('guestId', null)) MH.store.set('guestId', uid('g').slice(-6));
    },
    async login(name, pass) {
      const u = users()[key(name)];
      if (!u) return { ok: false, msg: '用户不存在，请先注册' };
      if (u.pass !== await digest(u.salt + ':' + u.name + ':' + pass)) return { ok: false, msg: '密码不正确' };
      MH.store.set('session', { name: u.name, token: uid('tk') });
      return { ok: true };
    },
    async register(name, pass) {
      name = String(name).trim();
      if (!/^[\w\u4e00-\u9fa5-]{2,20}$/.test(name)) return { ok: false, msg: '用户名需 2-20 个文字/数字/下划线' };
      if (pass.length < 6) return { ok: false, msg: '密码至少 6 位' };
      const u = users();
      if (u[key(name)]) return { ok: false, msg: '该用户名已存在' };
      const salt = Math.random().toString(36).slice(2, 12);
      const palette = ['#007bff', '#28a745', '#dc3545', '#6f42c1', '#fd7e14', '#20c997'];
      u[key(name)] = { name, salt, pass: await digest(salt + ':' + name + ':' + pass), pen: name, joined: now(), color: palette[Object.keys(u).length % palette.length] };
      save(u);
      MH.store.set('fr.' + key(name), { friends: [], in: [], out: [] });
      MH.store.set('session', { name, token: uid('tk') });
      return { ok: true };
    },
    guest() { MH.store.set('session', { guest: true, name: '游客' + MH.store.get('guestId', '') }); },
    logout() { MH.store.del('session'); },
    require(msg) {
      const c = this.current();
      if (!c || c.guest) { MH.toast(msg || '该功能需要登录账号', 'bad'); location.hash = '#/login'; return false; }
      return c;
    },
    async setPen(pen) { const c = this.current(); if (!c || c.guest) return; const u = users(); u[key(c.name)].pen = pen; save(u); },
    async setPass(oldPass, newPass) {
      const c = this.current(); if (!c || c.guest) return { ok: false, msg: '游客无法改密码' };
      const u = users(), me = u[key(c.name)];
      if (me.pass !== await digest(me.salt + ':' + me.name + ':' + oldPass)) return { ok: false, msg: '原密码不对' };
      me.salt = Math.random().toString(36).slice(2, 12);
      me.pass = await digest(me.salt + ':' + me.name + ':' + newPass);
      save(u); return { ok: true };
    },
  };
})();

/* ============ 6. 漫画数据 + 权限（仅发布者可编辑/删除） ============ */
MH.books = (function () {
  const seed = [{
    id: 1, title: '测试书一：版权保护与弹幕系统', desc: '体验 WASD/音量键翻页、防复制、弹幕互动、好友分享与修图工具。',
    author: 'admin', pen: '管理员', tags: ['测试'], vis: 'public', mark: '', protect: true, allowDm: true,
    cover: 1, views: 12, created: now(), updated: now(),
    pages: [
      { kind: 'text', title: '第一章 起源', html: '这是漫画的第一页。本站的版权保护会禁止右键、拖拽和复制，阅读区还带有可追踪水印。<br><br>电脑上按 <b>D / S</b> 或 <b>W / A</b>，手机上按音量键、点屏幕两侧或左右滑动，都能翻页。' },
      { kind: 'text', title: '第二章 弹幕', html: '屏幕上方飘过的是弹幕，底部输入框可以发自己的弹幕，可按颜色和位置（滚动/顶部/底部）发送。<br><br>同一本书的所有读者都会在同一页看到这些弹幕。' },
      { kind: 'text', title: '第三章 图片页与修图', html: '发布页里能给每一页加图片，并进入<b>专业修图工作台</b>：画笔、几何标注、对称辅助线、滤镜、裁剪与四点透视。<br><br>删页只删这一页的引用，也可以直接删掉整部自己发布的漫画。' },
      { kind: 'text', title: '第四章 好友与可见范围', html: '漫画可设为公开、仅好友可读或仅自己。好友之间还能互相分享作品，首页“好友/分享给我的”标签会分类显示。' },
      { kind: 'text', title: '第五章 结束', html: '这一页是最后一页，返回书库可以看更多作品。<br><br>感谢阅读！' },
    ],
    seeds: [{ page: 1, text: '这书排版舒服' }, { page: 3, text: '修图工具好评 +1' }],
  }];
  function all() { const b = MH.store.get('books', null); if (b) return b; MH.store.set('books', seed); return seed; }
  function save(list) { MH.store.set('books', list); }
  const meKey = () => { const c = MH.auth.current(); return c && !c.guest ? c.key : null; };

  return {
    all,
    get(id) { return all().find((b) => b.id === Number(id)) || null; },
    nextId() { const l = all(); return l.length ? Math.max.apply(null, l.map((b) => b.id)) + 1 : 1; },
    blank() { return { id: null, title: '', desc: '', tags: [], author: meKey() || 'admin', pen: (MH.auth.current() || {}).pen || '', vis: 'public', mark: '', protect: true, allowDm: true, cover: 0, views: 0, created: now(), updated: now(), pages: [], seeds: [] }; },
    friendsOf(authorKey) { return (MH.store.get('fr.' + authorKey, { friends: [] })).friends.map((f) => f.key); },
    canView(b, u) {
      if (!b) return false;
      const k = u && !u.guest ? u.key : null;
      if (k && k === b.author) return true;
      if (b.vis === 'public') return true;
      if (b.vis === 'private') return false;
      if (b.vis === 'friend') return !!k && this.friendsOf(b.author).includes(k);
      return false;
    },
    sharedTo(k) { return MH.store.get('share.' + k, []); },
    visibleList() {
      const u = MH.auth.current(), out = all().filter((b) => this.canView(b, u) || (u && !u.guest && this.sharedTo(u.key).some((s) => s.bookId === b.id)));
      return out;
    },
    mine() { const k = meKey(); return k ? all().filter((b) => b.author === k) : []; },
    save(b) {
      const k = meKey();
      if (!k) throw new Error('请先登录后再保存漫画');
      const list = all();
      b.updated = now();
      if (b.id == null) { b.id = this.nextId(); b.author = k; b.pen = (MH.auth.current() || {}).pen || ''; list.push(b); }
      else {
        const i = list.findIndex((x) => x.id === b.id);
        if (i < 0) throw new Error('漫画不存在');
        if (list[i].author !== k) throw new Error('只有发布者本人可以编辑这部漫画');
        b.author = list[i].author; list[i] = b;
      }
      save(list);
      return b;
    },
    async remove(id) {
      const k = meKey(); const list = all(); const b = list.find((x) => x.id === Number(id));
      if (!b) return;
      if (b.author !== k) throw new Error('只有发布者本人可以删除这部漫画');
      const kept = list.filter((x) => x.id !== Number(id));
      // 顺带清理这部漫画独占的图片，回收存储空间
      const stillUsed = new Set();
      kept.forEach((x) => x.pages.forEach((p) => { if (p.img) stillUsed.add(p.img.id); }));
      for (const p of b.pages) if (p.img && !stillUsed.has(p.img.id)) await MH.images.drop(p.img);
      save(kept);
      MH.store.del('dan.' + id);
      return true;
    },
    addView(id) { const list = all(); const b = list.find((x) => x.id === Number(id)); if (b) { b.views = (b.views || 0) + 1; save(list); } },
    coverRef(b) {
      if (!b) return null;
      const i = clamp(b.cover || 0, 0, Math.max(0, b.pages.length - 1));
      const p = b.pages[i];
      return p && p.img ? p.img : (b.pages.find((x) => x.img) || {}).img || null;
    },
  };
})();

/* ============ 7. 弹幕 ============ */
MH.dan = (function () {
  const listeners = [];
  window.addEventListener('storage', (e) => {
    if (!e.key || !e.key.startsWith(NS + 'dan.')) return;
    let arr = []; try { arr = JSON.parse(e.newValue) || []; } catch (err) {}
    listeners.forEach((fn) => fn(e.key.slice((NS + 'dan.').length), arr));
  });
  return {
    list(bookId) { return MH.store.get('dan.' + bookId, []); },
    add(bookId, item) {
      const arr = this.list(bookId);
      const rec = Object.assign({ id: uid('dm'), at: now() }, item);
      arr.push(rec);
      if (arr.length > 4000) arr.splice(0, arr.length - 4000);
      MH.store.set('dan.' + bookId, arr);
      return rec;
    },
    remove(bookId, id) { MH.store.set('dan.' + bookId, this.list(bookId).filter((d) => d.id !== id)); },
    forPage(bookId, page) { return this.list(bookId).filter((d) => d.page === page); },
    subscribe(fn) { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; },
  };
})();

/* ============ 8. 好友 ============ */
MH.friends = (function () {
  const rec = (k) => Object.assign({ friends: [], in: [], out: [] }, MH.store.get('fr.' + k, {}));
  const put = (k, r) => MH.store.set('fr.' + k, r);
  const share = (k) => MH.store.get('share.' + k, []);
  return {
    me() {
      const c = MH.auth.require('登录后才能使用好友功能'); if (!c) return null;
      return rec(c.key);
    },
    search(q) {
      const c = MH.auth.current();
      const term = String(q || '').trim().toLowerCase();
      if (!term) return [];
      const my = c && !c.guest ? rec(c.key) : { friends: [], out: [] };
      const skip = new Set([c && c.key, ...my.friends.map((f) => f.key), ...my.out.map((o) => o.to)]);
      return Object.values(MH.auth.users())
        .filter((x) => !skip.has(x.name.toLowerCase()))
        .filter((x) => x.name.toLowerCase().includes(term) || String(x.pen || '').toLowerCase().includes(term))
        .map((x) => ({ key: x.name.toLowerCase(), name: x.name, pen: x.pen || x.name, joined: x.joined, color: x.color }));
    },
    add(targetKey) {
      const c = MH.auth.require('登录后才能添加好友', true); if (!c) return { ok: false };
      const users = MH.auth.users(); const t = users[targetKey];
      if (!t) return { ok: false, msg: '找不到该用户' };
      if (t.name.toLowerCase() === c.key) return { ok: false, msg: '不能添加自己' };
      const tr = rec(targetKey), mine = rec(c.key);
      if (mine.friends.some((f) => f.key === targetKey)) return { ok: false, msg: '已经是好友了' };
      if (!tr.in.some((r) => r.from === c.key)) tr.in.push({ from: c.key, at: now() });
      if (!mine.out.some((o) => o.to === targetKey)) mine.out.push({ to: targetKey, at: now() });
      put(targetKey, tr); put(c.key, mine);
      return { ok: true, msg: '已发送好友申请，等待对方在“好友”页通过' };
    },
    accept(fromKey) {
      const c = MH.auth.current(); const mine = rec(c.key), other = rec(fromKey);
      mine.in = mine.in.filter((r) => r.from !== fromKey);
      if (!mine.friends.some((f) => f.key === fromKey)) mine.friends.push({ key: fromKey, alias: '', since: now() });
      other.out = other.out.filter((o) => o.to !== c.key);
      if (!other.friends.some((f) => f.key === c.key)) other.friends.push({ key: c.key, alias: '', since: now() });
      put(c.key, mine); put(fromKey, other);
    },
    decline(fromKey) {
      const c = MH.auth.current(); const mine = rec(c.key), other = rec(fromKey);
      mine.in = mine.in.filter((r) => r.from !== fromKey);
      other.out = other.out.filter((o) => o.to !== c.key);
      put(c.key, mine); put(fromKey, other);
    },
    cancel(targetKey) {
      const c = MH.auth.current(); const mine = rec(c.key), other = rec(targetKey);
      mine.out = mine.out.filter((o) => o.to !== targetKey);
      other.in = other.in.filter((r) => r.from !== c.key);
      put(c.key, mine); put(targetKey, other);
    },
    remove(friendKey) {
      const c = MH.auth.current(); const mine = rec(c.key), other = rec(friendKey);
      mine.friends = mine.friends.filter((f) => f.key !== friendKey);
      other.friends = other.friends.filter((f) => f.key !== c.key);
      put(c.key, mine); put(friendKey, other);
    },
    setAlias(friendKey, alias) { const c = MH.auth.current(); const r = rec(c.key); const f = r.friends.find((x) => x.key === friendKey); if (f) f.alias = alias; put(c.key, r); },
    isFriend(aKey, bKey) { return !!aKey && rec(aKey).friends.some((f) => f.key === bKey); },
    listOf(key) {
      return rec(key || (MH.auth.current() || {}).key).friends.map((f) => {
        const u = MH.auth.users()[f.key] || { name: f.key, pen: f.key, color: '#6c757d' };
        return Object.assign({}, f, { name: u.name, pen: u.pen || u.name, color: u.color });
      });
    },
    shareBook(bookId, keys) {
      const c = MH.auth.current();
      keys.forEach((k) => {
        const list = share(k);
        if (!list.some((s) => s.bookId === bookId && s.from === c.key)) list.push({ bookId, from: c.key, at: now() });
        MH.store.set('share.' + k, list);
      });
    },
    sharedIn() { const c = MH.auth.current(); if (!c || c.guest) return []; return share(c.key); },
    clearShare(bookId) {
      Object.keys(localStorage).filter((k) => k.startsWith(NS + 'share.')).forEach((k) => {
        const name = k.slice(NS.length);
        MH.store.set(name, share(name).filter((s) => s.bookId !== Number(bookId)));
      });
    },
  };
})();

/* ============ 9. 防盗/版权保护 ============ */
MH.protect = (function () {
  let installed = false;
  function globalBlock() {
    if (installed) return; installed = true;
    document.addEventListener('contextmenu', (e) => { if (e.target.closest('.stage, .page-item, .cover')) { e.preventDefault(); MH.toast('受版权保护，已阻止右键'); } });
    document.addEventListener('copy', (e) => { if (e.target.closest && e.target.closest('.stage')) { e.preventDefault(); MH.toast('受版权保护，禁止复制内容', 'bad'); } });
    document.addEventListener('dragstart', (e) => { if (e.target.tagName === 'CANVAS' || e.target.closest('.stage')) { e.preventDefault(); } });
    document.addEventListener('selectstart', (e) => { if (e.target.closest('.stage')) e.preventDefault(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'F12' || (e.ctrlKey && e.shiftKey && ['I', 'i', 'J', 'j', 'C', 'c'].includes(e.key)) || (e.ctrlKey && ['u', 'U', 's', 'S'].includes(e.key))) {
        if (e.target.closest && e.target.closest('.stage')) { e.preventDefault(); MH.toast('已拦截开发者工具/另存快捷键', 'bad'); }
      }
    });
  }
  /* 把水印直接画进画布：截图/另存都带读者指纹，事后能追源 */
  function paint(ctx, w, h, opt) {
    const o = Object.assign({ text: '漫库 · 严禁转载', scale: 1, tile: true, stamp: true }, opt);
    const s = o.scale;
    ctx.save();
    if (o.tile) {
      ctx.globalAlpha = 0.055; ctx.fillStyle = '#111'; ctx.textAlign = 'center';
      const fs = Math.round(Math.max(15, Math.min(w, h) / 14) * s);
      ctx.font = `700 ${fs}px "Microsoft YaHei", sans-serif`;
      const dx = Math.max(180, fs * o.text.length * 0.8), dy = fs * 5;
      ctx.translate(w / 2, h / 2); ctx.rotate(-Math.PI / 7); ctx.translate(-w / 2, -h / 2);
      for (let y = -h; y < h * 2; y += dy) for (let x = -w; x < w * 2; x += dx) ctx.fillText(o.text, x, y);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    if (o.stamp) {
      ctx.globalAlpha = 0.5; ctx.fillStyle = '#000'; ctx.textAlign = 'right';
      const fs2 = Math.round(Math.max(10, 12 * s));
      ctx.font = `600 ${fs2}px "Microsoft YaHei", sans-serif`;
      ctx.shadowColor = 'rgba(255,255,255,.65)'; ctx.shadowBlur = 3;
      ctx.fillText(o.text, w - 8 * s, h - 8 * s);
    }
    ctx.restore();
  }
  return {
    install() { globalBlock(); },
    paint,
    /* 阅读者指纹：用户名 + 会话 token 尾号 + 书籍/页码，可作泄露溯源 */
    markText(book, page, text) {
      const c = MH.auth.current();
      const who = c ? (c.pen || c.name) : '游客';
      const tk = (MH.store.get('session', {}) || {}).token || MH.store.get('guestId', 'g');
      return text && text.trim() ? `${text.trim()} · ${who}` : `${who} · ${String(tk).slice(-4)} · 漫库#${book.id}P${page + 1}`;
    },
  };
})();

/* ============ 10. 顶栏与路由 ============ */
const ROUTES = { home: 'vHome', login: 'vLogin', new: 'vEdit', edit: 'vEdit', book: 'vReader', mine: 'vMine', friends: 'vFriends' };
MH.current = null; // {destroy()}
MH.nav = function () {
  const c = MH.auth.current();
  const nav = $('[data-el=topnav]'), user = $('[data-el=topuser]');
  const links = [['#/home', '书库'], ['#/new', '发布漫画'], ['#/mine', '我的漫画'], ['#/friends', '好友']];
  nav.innerHTML = links.map(([h, t]) => `<a href="${h}" class="${location.hash.startsWith(h) ? 'on' : ''}">${t}</a>`).join('');
  if (c && !c.guest) {
    user.innerHTML = `<span class="who">${esc(c.pen)}</span><button class="btn tiny ghost" data-act="logout">退出</button>`;
    $('[data-act=logout]', user).onclick = () => { MH.auth.logout(); MH.toast('已退出登录'); go('#/home'); };
  } else {
    user.innerHTML = `<span class="who">游客</span><a class="btn tiny blue" href="#/login">登录/注册</a>`;
  }
};
function mount(tpl, target) {
  const root = document.importNode($(tpl).content, true);
  target.innerHTML = '';
  target.appendChild(root);
  return $('.view > *', target) || target.firstElementChild;
}
MH.mount = mount;
const VIEWS = {};
MH.registerView = (name, fn) => { VIEWS[name] = fn; };

async function go(hash) {
  if (MH.current && MH.current.destroy) { try { MH.current.destroy(); } catch (e) {} MH.current = null; }
  const parts = (hash.replace(/^#\/?/, '') || 'home').split('/');
  const name = parts[0], arg = parts[1];
  if (!ROUTES[name]) { location.hash = '#/home'; return; }
  const needsLogin = ['new', 'edit', 'mine', 'friends'].includes(name);
  const c = MH.auth.current();
  if (needsLogin && (!c || c.guest)) { MH.toast('该功能需要登录，游客可正常阅读漫画'); location.hash = '#/login'; return; }
  MH.nav();
  const host = $('#view');
  host.innerHTML = '';
  window.scrollTo(0, 0);
  try {
    MH.current = (VIEWS[name] || VIEWS.home)(host, arg);
  } catch (e) {
    host.innerHTML = '<div class="page"><div class="panel"><h3>这个页面出错了</h3><p class="hint">' + esc(e.message) + '</p></div></div>';
    MH.current = null;
  }
}
MH.go = go;
window.addEventListener('hashchange', () => go(location.hash));

/* ============ 11. 视图：书库 ============ */
MH.registerView('home', function home(host) {
  const root = mount('#tpl-home', host);
  const c = MH.auth.current();
  $('[data-el=guest-note]', root).textContent = c ? `当前身份：${c.pen}${c.guest ? '（游客可直接阅读，发布/编辑/好友需登录）' : ''}` : '游客可直接阅读，发布/编辑/好友需登录';

  let scope = 'all', q = '', sort = 'new';
  const grid = $('[data-el=grid]', root), empty = $('[data-el=empty]', root);
  const cardTpl = $('template[data-tpl=card]', root);

  async function paintCovers() {
    for (const node of $$('.card', grid)) {
      const b = MH.books.get(node.dataset.id);
      const ref = MH.books.coverRef(b);
      const cover = $('.cover', node), img = $('img', cover);
      if (!ref) { if (img) img.remove(); cover.append(el('span', 'noimg', (b.vis === 'private' ? '私密' : '文字漫画'))); continue; }
      try { img.src = await MH.images.urlOf(ref); }
      catch (e) { img.remove(); cover.append(el('span', 'noimg', '封面丢失')); }
    }
  }
  function render() {
    const fav = MH.store.get('fav.' + (c && !c.guest ? c.key : 'guest'), []);
    let list = MH.books.visibleList().filter((b) => b.pages.length > 0 || true);
    const k = c && !c.guest ? c.key : null;
    if (scope === 'mine') list = MH.books.mine();
    else if (scope === 'friend') { const fr = k ? MH.friends.listOf(k).map((f) => f.key) : []; list = list.filter((b) => fr.includes(b.author)); }
    else if (scope === 'shared') { const sh = k ? MH.friends.sharedIn().map((s) => s.bookId) : []; list = list.filter((b) => sh.includes(b.id)); }
    else if (scope === 'fav') list = list.filter((b) => fav.includes(b.id));
    if (q) { const s = q.toLowerCase(); list = list.filter((b) => (b.title + b.desc + (b.pen || '') + (b.tags || []).join('')).toLowerCase().includes(s)); }
    list = list.slice().sort((a, b) => sort === 'hot' ? (b.views || 0) - (a.views || 0) : sort === 'title' ? a.title.localeCompare(b.title, 'zh') : (b.updated || 0) - (a.updated || 0));

    grid.innerHTML = '';
    empty.classList.toggle('hidden', list.length > 0);
    list.forEach((b) => {
      const node = document.importNode(cardTpl.content, true).firstElementChild;
      node.dataset.id = b.id;
      $('h3', node).textContent = b.title || '未命名';
      $('.meta', node).textContent = `${b.pen || '佚名'} · ${b.pages.length} 页 · 阅读 ${b.views || 0}`;
      $('.desc', node).textContent = b.desc || '';
      $('.badge.pages', node).textContent = b.pages.length + 'P';
      if (b.vis !== 'public') { const lock = el('span', 'badge lock', b.vis === 'friend' ? '仅好友' : '仅自己'); $('.cover', node).appendChild(lock); }
      $('.tags', node).innerHTML = (b.tags || []).map((t) => `<span>${esc(t)}</span>`).join('');
      $('a.read', node).href = '#/book/' + b.id;
      $('a.edit', node).href = '#/edit/' + b.id;
      const isMine = k && b.author === k;
      $('a.edit', node).classList.toggle('hidden', !isMine);
      $('button.del', node).classList.toggle('hidden', !isMine);
      $('button.fav', node).textContent = fav.includes(b.id) ? '已收藏' : '收藏';
      grid.appendChild(node);
    });
    paintCovers();
  }

  $$('[data-el=chips] .chip', root).forEach((ch) => {
    ch.onclick = () => {
      const k = MH.auth.current();
      if (ch.dataset.scope !== 'all' && (!k || k.guest)) { MH.toast('这个分类需要登录后才能查看', 'bad'); return; }
      scope = ch.dataset.scope;
      $$('[data-el=chips] .chip', root).forEach((x) => x.classList.toggle('active', x === ch));
      render();
    };
  });
  $('[data-field=q]', root).oninput = (e) => { q = e.target.value; render(); };
  $('[data-field=sort]', root).onchange = (e) => { sort = e.target.value; render(); };

  grid.addEventListener('click', async (e) => {
    const card = e.target.closest('.card'); if (!card) return;
    const b = MH.books.get(card.dataset.id);
    if (e.target.matches('button.del')) {
      e.preventDefault();
      if (!(await MH.confirm(`确定删除《${b.title}》？本页漫画的图片文件和弹幕会一并清理，无法恢复。`, '删除自己的漫画'))) return;
      try { await MH.books.remove(b.id); MH.toast('已删除', 'good'); render(); } catch (err) { MH.toast(err.message, 'bad'); }
    } else if (e.target.matches('button.fav')) {
      if (!c || c.guest) { MH.toast('登录后才能收藏'); return; }
      const key = 'fav.' + c.key, fav = MH.store.get(key, []);
      const i = fav.indexOf(b.id); i >= 0 ? fav.splice(i, 1) : fav.push(b.id);
      MH.store.set(key, fav); render();
    }
  });
  render();
  return { destroy() {} };
});

/* ============ 12. 视图：登录 ============ */
MH.registerView('login', function login(host) {
  const root = mount('#tpl-login', host);
  $('[data-el=login-form]', root).onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const r = await MH.auth.login(f.get('user'), f.get('pass'));
    if (!r.ok) { $('[data-el=login-error]', root).textContent = r.msg; return; }
    MH.toast('登录成功', 'good'); location.hash = '#/home';
  };
  $('[data-act=guest]', root).onclick = () => { MH.auth.guest(); MH.toast('已进入游客模式，可正常阅读'); location.hash = '#/home'; };
  $('[data-el=reg-form]', root).onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    if (f.get('rpass') !== f.get('rpass2')) { $('[data-el=reg-error]', root).textContent = '两次密码不一致'; return; }
    const r = await MH.auth.register(f.get('ruser'), f.get('rpass'));
    if (!r.ok) { $('[data-el=reg-error]', root).textContent = r.msg; return; }
    MH.toast('注册成功，已登录', 'good'); location.hash = '#/home';
  };
  return { destroy() {} };
});

/* ============ 13. 视图：发布 / 编辑（页数图片管理 + 修图入口） ============ */
MH.registerView('new', (host, arg) => VIEWS.edit(host, arg)); // #/new 与 #/edit/:id 共用
MH.registerView('edit', function edit(host, arg) {
  const root = mount('#tpl-edit', host);
  const c = MH.auth.require('发布和编辑漫画需要登录'); if (!c) return { destroy() {} };
  const isNew = !arg || arg === 'new';
  let book;
  try {
    book = isNew ? MH.books.blank() : MH.books.get(arg);
    if (!book) throw new Error('漫画不存在或已被删除');
    if (!isNew && book.author !== c.key) throw new Error('只有发布者本人可以编辑这部漫画');
  } catch (e) { MH.toast(e.message, 'bad'); location.hash = '#/home'; return { destroy() {} }; }
  book.pages = book.pages || [];
  book.seeds = book.seeds || [];

  $('[data-el=heading]', root).textContent = isNew ? '发布新漫画' : `编辑《${book.title}》`;
  const form = $('[data-el=meta]', root);
  form.onsubmit = (e) => e.preventDefault();
  // form.<name> 会和 HTMLElement 内置属性（title 等）冲突，统一用 elements 取控件
  const F = (n) => form.elements[n];
  F('title').value = book.title; F('desc').value = book.desc || '';
  F('tags').value = (book.tags || []).join(', '); F('vis').value = book.vis || 'public';
  F('mark').value = book.mark || ''; F('protect').checked = book.protect !== false; F('allowDm').checked = book.allowDm !== false;
  F('pen').value = book.pen || c.pen || '';

  const list = $('[data-el=page-list]', root), itemTpl = $('template[data-tpl=page-item]', root);
  $('[data-el=page-count]', root).textContent = book.pages.length + ' 页';

  async function renderPages() {
    list.innerHTML = '';
    $('[data-el=page-count]', root).textContent = book.pages.length + ' 页';
    for (let i = 0; i < book.pages.length; i++) {
      const p = book.pages[i];
      const node = document.importNode(itemTpl.content, true).firstElementChild;
      node.dataset.i = i;
      if (Number(book.cover) === i) node.classList.add('is-cover');
      $('.pno', node).textContent = '第 ' + (i + 1) + ' 页';
      $('.ptitle', node).value = p.title || '';
      $('.ptitle', node).onchange = (e) => { p.title = e.target.value.trim(); };
      if (p.kind === 'text') {
        $('.ptext', node).classList.remove('hidden');
        $('.ptext', node).value = p.html || '';
        $('.ptext', node).onchange = (e) => { p.html = e.target.value; };
        $('.thumb img', node).remove();
        $('.thumb', node).append(el('span', '', '文字'));
        $('[data-pact=retouch]', node).disabled = true;
        $('[data-pact=replace]', node).disabled = true;
        $('[data-pact=cover]', node).disabled = true;
        $('.psize', node).textContent = (p.html || '').length + ' 字';
      } else {
        try { $('img', node).src = await MH.images.urlOf(p.img); } catch (e) { $('img', node).alt = '丢失'; }
        $('.psize', node).textContent = `${p.img.w}×${p.img.h} · ${fmtBytes(p.img.bytes)}${p.img.remote ? ' · 已云同步' : ''}`;
      }
      list.appendChild(node);
    }
  }

  /* 图片选择：replaceIndex 为 null 时追加新页，为数字时替换该页 */
  const picker = $('[data-el=file]', root);
  let replaceIndex = null;
  async function handleFiles(files) {
    if (!files || !files.length) return;
    MH.toast(`正在导入 ${files.length} 张图片…`);
    for (const f of files) {
      try {
        const ref = await MH.images.add(f, c.key);
        const old = replaceIndex != null ? book.pages[replaceIndex] : null;
        if (old) { const prev = old.img; old.kind = 'image'; old.img = ref; if (prev) await MH.images.drop(prev); }
        else book.pages.push({ kind: 'image', img: ref, title: '' });
      } catch (e) { MH.toast(`${f.name}：${e.message}`, 'bad'); }
      replaceIndex = null;
    }
    await renderPages();
  }
  picker.onchange = (e) => { handleFiles(Array.from(e.target.files)); e.target.value = ''; };
  const askFile = (idx) => { replaceIndex = idx; picker.click(); };

  $('[data-act=add-image]', root).onclick = () => askFile(null);
  $('[data-act=add-text]', root).onclick = async () => {
    const t = await MH.prompt('新增文字页（支持 <b>、<br>、<span style="color:red"> 等少量标签，其余标签会被过滤）', '', '本页内容');
    if (t === null) return;
    book.pages.push({ kind: 'text', html: MH.sanitize(t), title: '' });
    await renderPages();
  };
  $('[data-act=download-template]', root).onclick = () => {
    const cv = document.createElement('canvas'); cv.width = 760; cv.height = 1080;
    const x = cv.getContext('2d');
    x.fillStyle = '#fffdf5'; x.fillRect(0, 0, cv.width, cv.height);
    x.strokeStyle = '#d63b3b'; x.lineWidth = 3; x.strokeRect(24, 24, cv.width - 48, cv.height - 48);
    x.fillStyle = '#222'; x.font = '700 44px "Microsoft YaHei"'; x.fillText('示例漫画页', 60, 120);
    x.font = '24px "Microsoft YaHei"'; x.fillText('把这张图导入或直接在“添加图片页”选择自己的作品', 60, 180);
    x.fillText('页码参考线（三分构图）：', 60, 240);
    x.strokeStyle = 'rgba(0,123,255,.55)'; x.lineWidth = 2;
    for (let i = 1; i < 3; i++) { x.beginPath(); x.moveTo((cv.width / 3) * i, 280); x.lineTo((cv.width / 3) * i, 780); x.stroke(); x.beginPath(); x.moveTo(60, 280 + ((500 / 3) * i)); x.lineTo(cv.width - 60, 280 + ((500 / 3) * i)); x.stroke(); }
    x.strokeRect(60, 280, cv.width - 120, 500);
    x.fillStyle = '#666'; x.font = '20px "Microsoft YaHei"'; x.fillText('可在修图工作台里继续使用画笔/滤镜/透视校正', 60, 860);
    cv.toBlob((b) => {
      const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = '漫库示例页.png'; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }, 'image/png');
  };

  list.addEventListener('click', async (e) => {
    const li = e.target.closest('.page-item'); if (!li) return;
    const i = Number(li.dataset.i), p = book.pages[i];
    const act = e.target.dataset ? e.target.dataset.pact : null;
    if (!act) return;
    if (act === 'up' && i > 0) { book.pages.splice(i - 1, 0, book.pages.splice(i, 1)[0]); }
    if (act === 'down' && i < book.pages.length - 1) { book.pages.splice(i + 1, 0, book.pages.splice(i, 1)[0]); }
    if (act === 'cover' && p.img) book.cover = i;
    if (act === 'drop') {
      if (!(await MH.confirm(`删除第 ${i + 1} 页？`, '删除页面'))) return;
      book.pages.splice(i, 1);
      if (Number(book.cover) >= book.pages.length) book.cover = Math.max(0, book.pages.length - 1);
      MH.toast('已移除该页（原图片文件仍保留在存储中，删除整部漫画才会回收）');
    }
    if (act === 'replace') { askFile(i); return; }
    if (act === 'retouch' && p.img && MH.Editor) {
      try {
        await MH.Editor.open({
          title: `第 ${i + 1} 页 · ${p.img.w}×${p.img.h}`,
          src: await MH.images.urlOf(p.img),
          onSave: async (blob) => { await MH.images.replace(p.img, blob, c.key); await renderPages(); MH.toast('本页图片已更新', 'good'); },
        });
      } catch (err) { MH.toast(err.message, 'bad'); }
      return;
    }
    await renderPages();
  });

  /* 弹幕预置 */
  const seedList = $('[data-el=seed-list]', root);
  function renderSeeds() {
    seedList.innerHTML = book.seeds.map((s, i) => `<li>第 ${Number(s.page) + 1} 页 · ${esc(s.text)}<button data-si="${i}">✕</button></li>`).join('');
  }
  seedList.onclick = (e) => { if (e.target.dataset.si != null) { book.seeds.splice(Number(e.target.dataset.si), 1); renderSeeds(); } };
  $('[data-act=add-seed]', root).onclick = () => {
    const v = $('[data-field=seed-text]', root).value.trim();
    const m = v.match(/^第\s*(\d+)\s*页\s*(.+)$/);
    if (!v) return;
    book.seeds.push({ page: m ? Math.max(0, Number(m[1]) - 1) : 0, text: m ? m[2].slice(0, 60) : v.slice(0, 60) });
    $('[data-field=seed-text]', root).value = '';
    renderSeeds();
  };
  renderSeeds();

  /* 保存 */
  $('[data-act=save]', root).onclick = () => {
    if (!F('title').value.trim()) { MH.toast('标题不能为空', 'bad'); F('title').focus(); return; }
    if (!book.pages.length) { MH.toast('至少要有 1 页（图片或文字）', 'bad'); return; }
    book.title = F('title').value.trim();
    book.desc = F('desc').value.trim();
    book.tags = F('tags').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean).slice(0, 8);
    book.vis = F('vis').value; book.mark = F('mark').value.trim();
    book.protect = F('protect').checked; book.allowDm = F('allowDm').checked;
    book.pen = F('pen').value.trim() || c.pen;
    book.pages.forEach((p) => { if (p.kind === 'text') p.html = MH.sanitize(p.html || ''); });
    try { MH.books.save(book); } catch (e) { MH.toast(e.message, 'bad'); return; }
    MH.toast(isNew ? '发布成功，游客也能直接阅读' : '修改已保存', 'good');
    location.hash = '#/book/' + book.id;
  };
  $('[data-act=back]', root).onclick = () => { location.hash = book.id ? '#/book/' + book.id : '#/mine'; };

  renderPages();
  return { destroy() {} };
});

/* ============ 14. 视图：阅读器（翻页/弹幕/保护） ============ */
MH.registerView('book', function reader(host, arg) {
  const root = mount('#tpl-reader', host);
  const book = MH.books.get(arg);
  if (!book) { MH.toast('漫画不存在', 'bad'); location.hash = '#/home'; return { destroy() {} }; }
  const me = MH.auth.current();
  if (!MH.books.canView(book, me) && !MH.books.sharedTo(me && !me.guest ? me.key : 'x').some((s) => s.bookId === book.id)) {
    MH.toast(book.vis === 'friend' ? '这部漫画仅好友可读，先去添加作者为好友' : '这部漫画不公开', 'bad');
    location.hash = '#/home'; return { destroy() {} };
  }
  MH.books.addView(book.id);
  MH.protect.install();

  const stage = $('[data-el=stage]', root), canvas = $('[data-el=canvas]', root);
  const textLayer = $('[data-el=page-text]', root), dmLayer = $('[data-el=dm]', root);
  const info = $('[data-el=page-info]', root), slider = $('[data-el=slider]', root);
  const guard = $('[data-el=guard]', root), loading = $('[data-el=stage-loading]', root);
  const ctx = canvas.getContext('2d');
  $('[data-el=title]', root).textContent = book.title;
  document.title = book.title + ' · 漫库';
  slider.max = Math.max(1, book.pages.length);

  let page = 0, dead = false, stripMode = false, stripPages = null;
  const timers = [];
  const clearTimers = () => { timers.forEach(clearTimeout); timers.length = 0; };

  /* ---------- 弹幕引擎 ---------- */
  const dm = (function () {
    let lanes = [], laneH = 0, active = 0, on = true;
    function reset() { dmLayer.innerHTML = ''; lanes = []; laneH = Math.round(parseFloat(getComputedStyle(document.documentElement).fontSize) * 1.9); }
    function laneCount() { return Math.max(3, Math.floor((stage.clientHeight * 0.62) / laneH)); }
    function pickLane() {
      const n = laneCount();
      while (lanes.length < n) lanes.push(0);
      let best = 0;
      for (let i = 1; i < lanes.length; i++) if (lanes[i] < lanes[best]) best = i;
      return best;
    }
    function spawn(item) {
      if (!on || dead || !item || !item.text) return;
      if (MH.prefs.dmFriends && !(item.own || item.friend || item.seed)) return;
      const max = Math.round(6 + Number(MH.prefs.dmDensity) * 2.2);
      if (active > max) return;
      const n = el('div', 'dm ' + (item.pos || 'scroll'));
      n.textContent = item.text;
      n.style.color = item.color || '#fff';
      n.style.opacity = String(clamp(MH.prefs.dmOpacity / 100, 0.2, 1));
      if (item.own || item.self) n.classList.add('self');
      if (item.friend) n.classList.add('friend');
      if (item.pos === 'scroll') {
        const li = pickLane();
        n.style.top = li * laneH + 4 + 'px';
        const dur = clamp(16 - Number(MH.prefs.dmSpeed) * 1.1, 3.5, 15) * (1 + item.text.length / 40);
        n.style.animationDuration = dur + 's';
        lanes[li] = performance.now() + 900;
      } else {
        n.style.left = '0'; n.style.right = '0'; n.style.textAlign = 'center';
        n.style[item.pos === 'bottom' ? 'bottom' : 'top'] = (item.pos === 'bottom' ? stage.clientHeight * 0.14 : 8) + 'px';
        n.style.animationDuration = '4s';
      }
      active++;
      n.addEventListener('animationend', () => { n.remove(); active--; });
      dmLayer.appendChild(n);
      setTimeout(() => { if (n.isConnected) { n.remove(); active--; } }, 22000);
    }
    function replay(list) {
      reset();
      const d = Number(MH.prefs.dmDensity);
      const pool = list.slice(-Math.max(3, Math.round(list.length * d / 10)));
      pool.forEach((it, i) => {
        const t = setTimeout(() => spawn(it), Math.min(i * 520, 9000) + Math.random() * 260);
        timers.push(t);
      });
    }
    return {
      get on() { return on; },
      set on(v) { on = v; if (!v) reset(); },
      spawn, replay, reset,
      toggleBtn: $('[data-act=dm-toggle]', root),
    };
  })();

  /* 合并：历史弹幕 + 作者预置 */
  const friendKeys = me && !me.guest ? new Set(MH.friends.listOf(me.key).map((f) => f.key)) : new Set();
  function decorate(d) {
    const userKey = String(d.user || '').toLowerCase();
    return Object.assign({}, d, { own: !!(me && (userKey === String(me.key || me.name).toLowerCase())), friend: friendKeys.has(userKey) });
  }
  function pageDm(i) {
    const stored = MH.dan.forPage(book.id, i).map(decorate);
    const seeds = (book.seeds || []).filter((s) => s.page === i).map((s) => ({ page: i, text: s.text, color: '#ffd479', pos: 'scroll', user: 'seed', seed: true }));
    return seeds.concat(stored);
  }

  /* ---------- 页面绘制（图片一律画进 canvas：没有 img 标签可另存，水印直接烧进像素） ---------- */
  async function drawPage(cv, p, boxW) {
    if (p.kind === 'text') {
      textLayer.innerHTML = (p.title ? `<h3>${esc(p.title)}</h3>` : '') + MH.sanitize(p.html || '暂无内容');
      return null;
    }
    const url = await MH.images.urlOf(p.img);
    const img = await loadImg(url);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const iw = img.naturalWidth || 800, ih = img.naturalHeight || 1200;
    let cssW = MH.prefs.fitWidth ? boxW : Math.min(boxW, iw);
    let cssH = (cssW * ih) / iw;
    if (cssH > 4600) { cssH = 4600; cssW = (cssH * iw) / ih; }
    cv.style.width = Math.round(cssW) + 'px'; cv.style.height = Math.round(cssH) + 'px';
    cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr);
    const cx = cv.getContext('2d');
    cx.clearRect(0, 0, cv.width, cv.height);
    cx.fillStyle = '#101216'; cx.fillRect(0, 0, cv.width, cv.height);
    cx.drawImage(img, 0, 0, cv.width, cv.height);
    if (book.protect) {
      MH.protect.paint(cx, cv.width, cv.height, { text: MH.protect.markText(book, 0, book.mark), scale: dpr, tile: true, stamp: true });
    } else {
      MH.protect.paint(cx, cv.width, cv.height, { text: book.mark || '漫库', scale: dpr, tile: false, stamp: true });
    }
    return { w: iw, h: ih };
  }

  async function show(i, noDm) {
    if (dead || !book.pages.length) return;
    page = clamp(i, 0, book.pages.length - 1);
    markSeen();
    const p = book.pages[page];
    textLayer.classList.add('hidden');
    canvas.classList.remove('hidden');
    if (p.kind === 'text') { canvas.classList.add('hidden'); textLayer.classList.remove('hidden'); }
    loading.classList.add('on');
    try {
      if (stripMode) { await renderStrip(); }
      else { await drawPage(canvas, p, Math.min(stage.clientWidth - 8, MH.prefs.longStrip ? 900 : 980)); }
      canvas.classList.toggle('sepia', !!MH.prefs.sepia);
    } catch (e) {
      textLayer.classList.remove('hidden'); canvas.classList.add('hidden');
      textLayer.innerHTML = '<h3>无法显示本页</h3>' + esc(e.message);
    }
    loading.classList.remove('on');
    info.textContent = `${page + 1} / ${book.pages.length}`;
    slider.value = String(page + 1);
    if (!noDm && !stripMode) dm.replay(pageDm(page));
  }
  MH.showPage = show;

  function prev() { if (page > 0) show(page - 1); else MH.toast('已经是第一页'); }
  function next() { if (page < book.pages.length - 1) show(page + 1); else MH.toast('已经是最后一页', 'good'); }
  const flipLock = { t: 0 };
  function cool() { const n = Date.now(); if (n - flipLock.t < 320) return false; flipLock.t = n; return true; }

  /* ---------- 翻页输入：键盘（WASD/方向/空格/音量键） ---------- */
  let volumeSeen = false;
  function onKey(e) {
    if (dead) return;
    const t = e.target;
    if (t && (t.matches('input, textarea, select') || t.isContentEditable)) return;
    const k = (e.key || '').toLowerCase(), code = e.code || '', kc = e.keyCode;
    if ((k === ' ' || k === 'spacebar' || code === 'Space')) { e.preventDefault(); next(); return; }
    if (k === 'home' || code === 'Home') { show(0); return; }
    if (k === 'end' || code === 'End') { show(book.pages.length - 1); return; }
    if (k === 'escape') { if (!$('[data-el=menu]', root).classList.contains('hidden')) toggleMenu(false); return; }
    // 音量键：部分安卓浏览器/WebView 会以 keyCode 24/25 转发
    const volUp = code === 'VolumeUp' || k === 'volumeup' || kc === 24;
    const volDown = code === 'VolumeDown' || k === 'volumedown' || kc === 25;
    if (volUp || volDown) {
      if (!MH.prefs.volumeKeys) return;
      e.preventDefault();
      if (!volumeSeen) { volumeSeen = true; const s = $('[data-el=volume-state]', root); if (s) s.textContent = '已收到本机音量键事件，音量↑上一页 / ↓下一页'; }
      volUp ? prev() : next();
      return;
    }
    if (!MH.prefs.wasd) return;
    if (k === 'a' || k === 'w' || k === 'arrowleft' || k === 'arrowup') { e.preventDefault(); prev(); }
    else if (k === 'd' || k === 's' || k === 'arrowright' || k === 'arrowdown') { e.preventDefault(); next(); }
  }
  document.addEventListener('keydown', onKey);

  /* ---------- 触屏：滑动 + 两侧点击 ---------- */
  let tx = 0, ty = 0;
  function onTouchStart(e) { tx = e.changedTouches[0].clientX; ty = e.changedTouches[0].clientY; }
  function onTouchEnd(e) {
    if (!MH.prefs.swipe || stripMode) return;
    const dx = e.changedTouches[0].clientX - tx, dy = e.changedTouches[0].clientY - ty;
    if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy)) { dx > 0 ? prev() : next(); }
  }
  stage.addEventListener('touchstart', onTouchStart, { passive: true });
  stage.addEventListener('touchend', onTouchEnd, { passive: true });
  $$('.flip', root).forEach((f) => {
    f.addEventListener('click', () => { if (!MH.prefs.tapFlip || stripMode) return; f.dataset.flip === 'prev' ? prev() : next(); });
  });
  stage.addEventListener('wheel', (e) => { if (stripMode || !cool()) return; e.deltaY > 0 ? next() : prev(); }, { passive: true });
  stage.addEventListener('click', (e) => { if (stripMode) return; if (e.target === $('[data-el=shield]', root)) { const r = stage.getBoundingClientRect(); (e.clientX - r.left) / r.width < 0.35 ? prev() : next(); } });

  /* ---------- 弹幕发送 + 跨标签实时接收 ---------- */
  const seenIds = new Set();
  const dmForm = $('[data-el=dm-send]', root);
  if (!book.allowDm) dmForm.classList.add('hidden');
  dmForm.onsubmit = (e) => {
    e.preventDefault();
    const inp = $('[data-field=dm]', root);
    const text = inp.value.trim().slice(0, 60);
    if (!text) return;
    const item = { page, text, user: me ? (me.key || me.name) : 'guest', color: $('[data-field=dmc]', root).value, pos: $('[data-field=dmp]', root).value };
    const rec = MH.dan.add(book.id, item);
    if (rec) seenIds.add(rec.id);
    dm.spawn(Object.assign({ own: true }, item));
    inp.value = '';
  };
  const offDm = MH.dan.subscribe((bookIdKey, arr) => {
    if (String(bookIdKey) !== String(book.id)) return;
    arr.forEach((d) => {
      if (d.page !== page || seenIds.has(d.id)) return;
      seenIds.add(d.id);
      dm.spawn(decorate(d));
    });
  });
  const markSeen = () => MH.dan.forPage(book.id, page).forEach((d) => seenIds.add(d.id));

  /* ---------- 长图连续模式 ---------- */
  async function renderStrip() {
    canvas.classList.add('hidden');
    if (!stripPages) {
      stripPages = el('div', 'strip');
      stripPages.style.cssText = 'display:flex;flex-direction:column;gap:6px;width:100%;max-width:900px;align-items:center';
      stage.appendChild(stripPages);
      book.pages.forEach((p, i) => {
        const box = el('div', 'strip-p');
        box.style.cssText = 'width:100%;min-height:60px;display:flex;justify-content:center;align-items:center';
        box.dataset.i = i;
        stripPages.appendChild(box);
      });
      const io = new IntersectionObserver((es) => {
        es.forEach(async (en) => {
          if (!en.isIntersecting) return;
          const i = Number(en.target.dataset.i);
          const p = book.pages[i];
          io.unobserve(en.target);
          if (p.kind === 'text') { en.target.innerHTML = '<div class="page-text" style="width:100%">' + MH.sanitize(p.html || '') + '</div>'; return; }
          const cv = document.createElement('canvas');
          en.target.appendChild(cv);
          try { await drawPage(cv, p, Math.min(stage.clientWidth - 8, 900)); cv.style.margin = '0 auto'; } catch (e) { en.target.textContent = '本页载入失败'; }
        });
      }, { rootMargin: '300px 0px' });
      stripPages._io = io;
      Array.from(stripPages.children).forEach((c) => io.observe(c));
      const onScroll = () => {
        const mid = window.innerHeight / 2;
        let best = 0, bd = 1e9;
        Array.from(stripPages.children).forEach((c, i) => { const r = c.getBoundingClientRect(); const d = Math.abs(r.top + r.height / 2 - mid); if (r.bottom > 0 && r.top < innerHeight && d < bd) { bd = d; best = i; } });
        if (best !== page) { page = best; info.textContent = `${page + 1} / ${book.pages.length}`; slider.value = String(page + 1); }
      };
      window.addEventListener('scroll', onScroll, { passive: true });
      stripPages._scroll = onScroll;
    }
    dm.replay(pageDm(page));
  }
  function killStrip() {
    if (!stripPages) return;
    window.removeEventListener('scroll', stripPages._scroll);
    stripPages._io.disconnect();
    stripPages.remove();
    stripPages = null;
  }

  /* ---------- 设置面板 ---------- */
  const menu = $('[data-el=menu]', root);
  function toggleMenu(v) { menu.classList.toggle('hidden', v === false); }
  $('[data-act=menu]', root).onclick = () => toggleMenu(menu.classList.contains('hidden'));
  $$('[data-set]', menu).forEach((box) => {
    box.checked = !!MH.prefs[box.dataset.set];
    box.onchange = () => {
      MH.prefs[box.dataset.set] = box.checked; MH.savePrefs();
      if (box.dataset.set === 'longStrip') { stripMode = box.checked; if (!stripMode) { killStrip(); } show(page); }
      if (box.dataset.set === 'sepia') canvas.classList.toggle('sepia', box.checked);
      if (box.dataset.set === 'secBlur') installBlur();
      if (box.dataset.set === 'autoPage') autoPage();
    };
  });
  $$('[data-field]', menu).forEach((i) => {
    if (['dmSpeed', 'dmOpacity', 'dmDensity', 'autoSec'].includes(i.dataset.field)) {
      i.value = MH.prefs[i.dataset.field];
      i.oninput = () => { MH.prefs[i.dataset.field] = Number(i.value); MH.savePrefs(); };
    }
  });
  stripMode = !!MH.prefs.longStrip;

  let autoTimer = null;
  function autoPage() {
    clearInterval(autoTimer);
    if (!MH.prefs.autoPage) return;
    autoTimer = setInterval(() => { page < book.pages.length - 1 ? show(page + 1) : show(0); }, Math.max(2, Number(MH.prefs.autoSec)) * 1000);
  }

  /* ---------- 防截屏：切后台 / 失焦（系统截图面板会抢焦点）时遮屏 ---------- */
  function focusCheck() {
    const hide = MH.prefs.secBlur && book.protect && (document.visibilityState !== 'visible' || document.hasFocus() === false);
    guard.classList.toggle('hidden', !hide);
    if (hide) dm.reset();
  }
  const BLUR_EVENTS = ['visibilitychange', 'blur', 'focus'];
  function installBlur() {
    BLUR_EVENTS.forEach((ev) => window.removeEventListener(ev, focusCheck));
    guard.classList.add('hidden');
    if (MH.prefs.secBlur && book.protect) BLUR_EVENTS.forEach((ev) => window.addEventListener(ev, focusCheck));
  }
  installBlur();

  /* ---------- dock ---------- */
  $('[data-act=prev]', root).onclick = prev;
  $('[data-act=next]', root).onclick = next;
  slider.oninput = (e) => show(Number(e.target.value) - 1);
  $('[data-act=jump]', root).onclick = () => {
    const v = Number($('[data-field=jump]', root).value);
    if (v >= 1 && v <= book.pages.length) show(v - 1); else MH.toast('页码超出范围', 'bad');
  };
  $('[data-field=jump]', root).onkeydown = (e) => { if (e.key === 'Enter') $('[data-act=jump]', root).click(); };
  dm.toggleBtn.textContent = MH.store.get('dmOn', true) ? '弹幕开' : '弹幕关';
  dm.on = MH.store.get('dmOn', true);
  dm.toggleBtn.onclick = () => { dm.on = !dm.on; dm.toggleBtn.textContent = dm.on ? '弹幕开' : '弹幕关'; MH.store.set('dmOn', dm.on); };

  let resizeTimer = null;
  const onResize = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { show(page, true); }, 260); };
  window.addEventListener('resize', onResize);

  show(0);
  autoPage();

  return {
    destroy() {
      dead = true; clearTimers(); offDm();
      clearTimeout(resizeTimer); clearInterval(autoTimer);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      BLUR_EVENTS.forEach((ev) => window.removeEventListener(ev, focusCheck));
      killStrip();
      document.title = '漫库 · 上传/阅读/弹幕/好友';
    },
  };
});

/* ============ 15. 视图：我的漫画（含删除） ============ */
MH.registerView('mine', function mine(host) {
  const root = mount('#tpl-mine', host);
  const c = MH.auth.require('查看自己的漫画需要登录'); if (!c) return { destroy() {} };
  const ul = $('[data-el=mine-list]', root);
  $('[data-el=acct]', root).textContent = `${c.pen}（${c.name}）· 作品 ${MH.books.mine().length} 部 · 好友 ${MH.friends.listOf(c.key).length} 人`;

  async function render() {
    ul.innerHTML = '';
    const list = MH.books.mine();
    if (!list.length) { ul.appendChild(el('li', '', '<span class=hint>还没有作品，点上方“＋ 新建”发布第一部漫画。</span>')); return; }
    list.forEach((b) => {
      const li = el('li');
      const bytes = b.pages.reduce((s, p) => s + ((p.img && p.img.bytes) || 0), 0);
      li.innerHTML = `<span class="name">${esc(b.title)}</span>
        <small>${b.pages.length} 页 · 阅读 ${b.views || 0} · 弹幕 ${MH.dan.list(b.id).length} 条 · 占图 ${fmtBytes(bytes)} · ${esc({ public: '公开', friend: '仅好友', private: '仅自己' }[b.vis])}</small>`;
      const mk = (text, cls, fn) => { const btn = el('button', 'btn tiny ' + cls, esc(text)); btn.onclick = fn; li.appendChild(btn); };
      mk('阅读', 'green', () => (location.hash = '#/book/' + b.id));
      mk('编辑', 'amber', () => (location.hash = '#/edit/' + b.id));
      mk('分享好友', 'ghost', () => share(b));
      mk('删除', 'red', async () => {
        if (!(await MH.confirm(`确定删除《${b.title}》？共 ${b.pages.length} 页，图片文件与弹幕会一起清理，无法恢复。`, '删除自己的漫画'))) return;
        try { MH.friends.clearShare(b.id); await MH.books.remove(b.id); MH.toast('已删除', 'good'); render(); } catch (e) { MH.toast(e.message, 'bad'); }
      });
      ul.appendChild(li);
    });
  }
  async function share(b) {
    const fr = MH.friends.listOf(c.key);
    if (!fr.length) { MH.toast('还没有好友，先去“好友”页添加', 'bad'); return; }
    const box = el('div');
    fr.forEach((f) => {
      const l = el('label', 'switch', `<input type="checkbox" value="${esc(f.key)}"> ${esc(f.alias || f.pen)}（${esc(f.name)}）`);
      l.style.cssText = 'display:flex;gap:.4rem;margin-bottom:.4rem';
      box.appendChild(l);
    });
    const i = await MH.dialog({ title: `把《${b.title}》分享给好友`, body: box, buttons: [{ text: '取消' }, { text: '分享', kind: 'blue' }] });
    if (i !== 1) return;
    const keys = $$('input:checked', box).map((x) => x.value);
    if (!keys.length) return MH.toast('至少选一位好友', 'bad');
    MH.friends.shareBook(b.id, keys);
    MH.toast(`已分享给 ${keys.length} 位好友，他们在首页“分享给我的”可见`, 'good');
  }

  $('[data-act=rename]', root).onclick = async () => {
    const v = await MH.prompt('作者署名', c.pen);
    if (v) { await MH.auth.setPen(v); MH.toast('署名已更新', 'good'); render(); }
  };
  $('[data-act=export]', root).onclick = () => {
    const data = { exportedAt: new Date().toISOString(), user: c.name, books: MH.books.mine(), danmaku: MH.books.mine().map((b) => ({ id: b.id, list: MH.dan.list(b.id) })), friends: MH.friends.listOf(c.key) };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = el('a'); a.href = URL.createObjectURL(blob); a.download = `漫库-${c.name}-备份.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    MH.toast('备份已下载（不含图片二进制，图片仍在 IndexedDB）');
  };
  $('[data-act=wipe]', root).onclick = async () => {
    if (!(await MH.confirm('这会清空本机上全部漫库数据（所有账号、漫画、弹幕、好友）。继续？', '危险操作'))) return;
    if (!(await MH.confirm('再确认一次：删除后无法找回。', '最后确认'))) return;
    MH.store.allKeys().forEach(MH.store.del);
    await MH.blobs.clear();
    MH.images.dropAll();
    location.hash = '#/login'; location.reload();
  };
  render();
  return { destroy() {} };
});

/* ============ 16. 视图：好友 ============ */
MH.registerView('friends', function friends(host) {
  const root = mount('#tpl-friends', host);
  const c = MH.auth.require('好友功能需要登录'); if (!c) return { destroy() {} };
  const users = MH.auth.users();

  function li(text, btns) {
    const n = el('li');
    n.innerHTML = `<span class="avatar" style="background:${esc(users[text] ? users[text].color || '#007bff' : '#6c757d')}">${esc((users[text] ? users[text].name : text).slice(0, 1))}</span><span class="nick">${esc((users[text] && (users[text].pen || users[text].name)) || text)}</span>`;
    (btns || []).forEach(([t, cls, fn]) => { const b = el('button', 'btn tiny ' + cls, esc(t)); b.onclick = fn; n.appendChild(b); });
    return n;
  }
  function emptyLi(node, msg) { if (!node.children.length) node.appendChild(el('li', 'empty-li', msg)); }

  function render() {
    const r = MH.friends.me() || { friends: [], in: [], out: [] };
    $('[data-el=in-count]', root).textContent = r.in.length;
    $('[data-el=fr-count]', root).textContent = r.friends.length;
    const inbox = $('[data-el=inbox]', root), outbox = $('[data-el=outbox]', root), list = $('[data-el=list]', root);
    inbox.innerHTML = outbox.innerHTML = list.innerHTML = '';
    r.in.forEach((q) => inbox.appendChild(li(q.from, [
      ['通过', 'green', () => { MH.friends.accept(q.from); MH.toast('已添加为好友', 'good'); render(); }],
      ['拒绝', 'red', () => { MH.friends.decline(q.from); render(); }],
    ])));
    emptyLi(inbox, '暂无新申请');
    r.out.forEach((q) => outbox.appendChild(li(q.to, [['取消申请', 'ghost', () => { MH.friends.cancel(q.to); render(); }]])));
    emptyLi(outbox, '暂无待处理申请');
    r.friends.forEach((f) => {
      const u = users[f.key] || { name: f.key, pen: f.key };
      const n = el('li');
      n.innerHTML = `<span class="avatar" style="background:${esc(u.color || '#007bff')}">${esc(u.name.slice(0, 1))}</span>
        <span class="nick">${esc(f.alias ? f.alias + '（' + u.name + '）' : (u.pen || u.name))} <small class="hint">自 ${fmtDate(f.since)}</small></span>`;
      [['备注', 'ghost', async () => { const v = await MH.prompt('给好友设置备注名', f.alias || ''); if (v !== null) { MH.friends.setAlias(f.key, v); render(); } }],
       [' TA 的作品', 'blue', () => { location.hash = '#/home'; setTimeout(() => { const s = $('[data-field=q]'); if (s) { s.value = u.name; s.dispatchEvent(new Event('input')); } }, 60); }],
       ['删除', 'red', async () => { if (await MH.confirm(`移除好友 ${u.name}？TA 将无法再看到你「仅好友可读」的漫画。`)) { MH.friends.remove(f.key); render(); } }]]
        .forEach(([t, cls, fn]) => { const b = el('button', 'btn tiny ' + cls, esc(t)); b.onclick = fn; n.appendChild(b); });
      list.appendChild(n);
    });
    emptyLi(list, '还没有好友，用上方搜索添加');
  }

  const res = $('[data-el=search-result]', root);
  $('[data-el=search-form]', root).onsubmit = (e) => {
    e.preventDefault();
    const q = $('[data-field=fq]', root).value;
    res.innerHTML = '';
    const found = MH.friends.search(q);
    if (!q.trim()) { res.appendChild(el('li', 'empty-li', '输入用户名后搜索（本机上已注册的账号都能搜到）')); return; }
    if (!found.length) { res.appendChild(el('li', 'empty-li', '没有匹配的用户，或对方已在你的好友/申请列表中')); return; }
    found.forEach((u) => {
      const n = el('li');
      n.innerHTML = `<span class="avatar" style="background:${esc(u.color)}">${esc(u.name.slice(0, 1))}</span><span class="nick">${esc(u.pen)}（${esc(u.name)}）</span>`;
      const b = el('button', 'btn tiny green', '加好友');
      b.onclick = () => { const r = MH.friends.add(u.key); MH.toast(r.msg || (r.ok ? '已发送申请' : '失败'), r.ok ? 'good' : 'bad'); render(); };
      n.appendChild(b);
      res.appendChild(n);
    });
  };
  render();
  return { destroy() {} };
});

/* ============ 17. 启动 ============ */
document.addEventListener('DOMContentLoaded', async () => {
  await MH.auth.init();
  MH.protect.install();
  const name = (location.hash.replace(/^#\/?/, '') || 'home').split('/')[0];
  if (!ROUTES[name]) location.hash = '#/home'; // 由 hashchange 接手，避免重复渲染
  else go(location.hash);
});

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
MH.debounce = debounce;
})();
