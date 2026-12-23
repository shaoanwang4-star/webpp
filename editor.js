/* 漫库 editor.js —— 发布者专用：专业图片编辑 + 绘画辅助工作台
 * 工具：画笔 / 软边橡皮 / 直线(15°吸附) / 箭头 / 矩形 / 椭圆 / 文本 / 取色 / 矩形裁剪 / 四点透视校正
 * 辅助：左右·上下·四向对称绘制、网格、三分线、黄金比例、标尺刻度
 * 调整：亮度 对比度 饱和度 黑白 锐化 反相、旋转 90°、水平/垂直翻转、加白边、等比缩放
 * 历史：任意步骤可撤销/重做（含尺寸变化），Ctrl+Z / Ctrl+Shift+Z；输出 JPEG / PNG / WEBP
 */
(function () {
  'use strict';
  const MH = window.MH;
  if (!MH || !MH.$) { console.warn('editor.js 需要 app.js 先加载'); return; }
  const $ = MH.$, $$ = MH.$$, el = MH.el, clamp = MH.clamp;
  const Editor = (MH.Editor = {});
  let S = null;

  const cv = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.max(1, w | 0), height: Math.max(1, h | 0) });
  const c2d = (c) => c.getContext('2d');
  const snap = (c) => { const t = cv(c.width, c.height); c2d(t).drawImage(c, 0, 0); return t; };

  /* ---- 3x3 线性方程求解 + 三角形仿射映射（透视校正用） ---- */
  function det3(a) {
    return a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1])
      - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
      + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  }
  function solve3(m, v) {
    const D = det3(m);
    if (Math.abs(D) < 1e-9) return [0, 0, 0];
    const out = [];
    for (let col = 0; col < 3; col++) {
      const B = m.map((r, i) => { const c2 = r.slice(); c2[col] = v[i]; return c2; });
      out.push(det3(B) / D);
    }
    return out;
  }
  /* 把源图 src 中三角形 s 的内容，映射到目标三角形 d */
  function drawTri(g, src, d, s) {
    const M = [[d[0][0], d[0][1], 1], [d[1][0], d[1][1], 1], [d[2][0], d[2][1], 1]];
    const U = solve3(M, [s[0][0], s[1][0], s[2][0]]);
    const V = solve3(M, [s[0][1], s[1][1], s[2][1]]);
    g.save();
    g.beginPath(); g.moveTo(d[0][0], d[0][1]); g.lineTo(d[1][0], d[1][1]); g.lineTo(d[2][0], d[2][1]); g.closePath();
    g.clip();
    g.setTransform(U[0], V[0], U[1], V[1], U[2], V[2]);
    g.drawImage(src, 0, 0);
    g.restore();
    g.setTransform(1, 0, 0, 1, 0, 0);
  }
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const P = (p) => [p.x, p.y];

  Editor.open = async function (opt) {
    const wrap = $('#editor');
    wrap.classList.remove('hidden');
    const stageEl = $('[data-el=stage]', wrap), view = $('[data-el=canvas]', wrap);
    const img = await MH.loadImg(opt.src);
    const MAX = 4096;
    const k0 = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
    let W = Math.max(1, Math.round(img.naturalWidth * k0)), H = Math.max(1, Math.round(img.naturalHeight * k0));
    let base = cv(W, H), bctx = c2d(base);
    bctx.fillStyle = '#ffffff'; bctx.fillRect(0, 0, W, H);
    bctx.drawImage(img, 0, 0, W, H);
    const origin = snap(base);
    view.width = W; view.height = H;
    let dctx = c2d(view);

    S = {
      tool: 'brush', color: '#e03131', size: clamp(Math.round(W / 220), 2, 40), alpha: 100, soft: 0,
      mirror: 'none', guides: 'none', snap: false, font: Math.max(24, Math.round(W / 16)),
      fmt: 'image/jpeg', quality: 92, filters: { b: 100, c: 100, s: 100, g: 0 },
      undo: [], redo: [], crop: null, warp: null, drag: null,
      onSave: opt.onSave,
    };

    /* ---------- 尺寸与绘制 ---------- */
    function fit() {
      const bw = Math.max(120, stageEl.clientWidth - 32), bh = Math.max(120, stageEl.clientHeight - 32);
      const k = Math.min(bw / W, bh / H, 1);
      view.style.width = Math.round(W * k) + 'px';
      view.style.height = Math.round(H * k) + 'px';
    }
    function filterStr() {
      const f = S.filters;
      return `brightness(${f.b}%) contrast(${f.c}%) saturate(${f.s}%) grayscale(${f.g}%)`;
    }
    function guides(g) {
      if (S.crop) {
        const c = S.crop;
        g.save(); g.fillStyle = 'rgba(6,8,12,.55)';
        g.beginPath(); g.rect(0, 0, W, H); g.rect(c.x, c.y, c.w, c.h); g.fill('evenodd'); g.restore();
        g.save(); g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, W / 900); g.setLineDash([W / 55, W / 55]);
        g.strokeRect(c.x, c.y, c.w, c.h); g.restore();
      }
      if (S.warp) {
        g.save(); g.strokeStyle = '#00e5ff'; g.lineWidth = Math.max(1, W / 700);
        g.beginPath(); g.moveTo(S.warp[0].x, S.warp[0].y);
        for (let i = 1; i < 4; i++) g.lineTo(S.warp[i].x, S.warp[i].y);
        g.closePath(); g.stroke();
        g.font = `700 ${Math.max(12, Math.round(W / 60))}px sans-serif`;
        S.warp.forEach((p, i) => {
          g.fillStyle = '#ff3d6e'; g.beginPath(); g.arc(p.x, p.y, Math.max(6, W / 140), 0, 7); g.fill();
          g.fillStyle = '#fff'; g.fillText(String(i + 1), p.x + W / 200, p.y - W / 260);
        });
        g.restore();
      }
      if (S.tool === 'brush' && S.mirror !== 'none') {
        g.save(); g.strokeStyle = 'rgba(0,123,255,.6)'; g.setLineDash([W / 120, W / 80]); g.lineWidth = Math.max(1, W / 1000);
        if (S.mirror === 'x' || S.mirror === 'xy') { g.beginPath(); g.moveTo(W / 2, 0); g.lineTo(W / 2, H); g.stroke(); }
        if (S.mirror === 'y' || S.mirror === 'xy') { g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke(); }
        g.restore();
      }
      if (S.guides === 'grid') lines(g, W / 12);
      if (S.guides === 'third') ratios(g, [1 / 3, 2 / 3]);
      if (S.guides === 'golden') ratios(g, [1 - 1 / 1.618, 1 / 1.618]);
      if (S.guides === 'ruler') ruler(g);
    }
    function lines(g, step) {
      g.save(); g.strokeStyle = 'rgba(30,30,30,.4)'; g.lineWidth = Math.max(1, W / 1400); g.beginPath();
      for (let x = step; x < W; x += step) { g.moveTo(x, 0); g.lineTo(x, H); }
      for (let y = step; y < H; y += step) { g.moveTo(0, y); g.lineTo(W, y); }
      g.stroke(); g.restore();
    }
    function ratios(g, rs) {
      g.save(); g.strokeStyle = 'rgba(255,60,120,.7)'; g.lineWidth = Math.max(1, W / 900); g.beginPath();
      rs.forEach((r) => { g.moveTo(W * r, 0); g.lineTo(W * r, H); g.moveTo(0, H * r); g.lineTo(W, H * r); });
      g.stroke(); g.restore();
    }
    function ruler(g) {
      g.save(); g.strokeStyle = 'rgba(0,220,255,.9)'; g.fillStyle = 'rgba(0,220,255,.95)';
      g.lineWidth = 1; g.font = `${Math.max(10, Math.round(W / 140))}px sans-serif`;
      const step = W / 20;
      for (let x = 0; x <= W; x += step) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, step * 0.5); g.stroke(); if (x) g.fillText(String(Math.round(x)), x + 2, step); }
      for (let y = 0; y <= H; y += step) { g.beginPath(); g.moveTo(0, y); g.lineTo(step * 0.5, y); g.stroke(); }
      g.restore();
    }
    function paint() {
      dctx.setTransform(1, 0, 0, 1, 0, 0);
      dctx.clearRect(0, 0, W, H);
      dctx.filter = filterStr();
      dctx.drawImage(base, 0, 0);
      dctx.filter = 'none';
      guides(dctx);
    }

    /* ---------- 历史（快照携带各自尺寸，撤销裁剪/旋转也正确） ---------- */
    function pushHistory() { S.undo.push(snap(base)); if (S.undo.length > 16) S.undo.shift(); S.redo.length = 0; updateHist(); }
    function setSize(t) {
      W = t.width; H = t.height; base = t; bctx = c2d(t);
      view.width = W; view.height = H; dctx = c2d(view);
      S.size = clamp(S.size, 1, Math.max(40, Math.round(W / 12)));
      fit(); paint(); updateHist();
    }
    function undo() {
      if (!S.undo.length) return MH.toast('没有可撤销的步骤');
      S.redo.push(snap(base));
      setSize(S.undo.pop());
    }
    function redo() {
      if (!S.redo.length) return MH.toast('没有可重做的步骤');
      S.undo.push(snap(base));
      setSize(S.redo.pop());
    }
    function updateHist() {
      const n = props.querySelector('[data-out=hist]');
      if (n) n.textContent = `可撤销 ${S.undo.length} 步 · 可重做 ${S.redo.length} 步 · 画布 ${W}×${H}`;
    }

    /* ---------- 坐标换算与对称 ---------- */
    function pt(e) {
      const r = view.getBoundingClientRect();
      return { x: clamp(((e.clientX - r.left) * W) / r.width, 0, W), y: clamp(((e.clientY - r.top) * H) / r.height, 0, H) };
    }
    function mirrorPts(p) {
      const out = [p];
      if (S.mirror === 'x' || S.mirror === 'xy') out.push({ x: W - p.x, y: p.y });
      if (S.mirror === 'y' || S.mirror === 'xy') out.push({ x: p.x, y: H - p.y }, { x: W - p.x, y: p.y });
      return out;
    }

    /* ---------- 画笔 / 形状 ---------- */
    function styleOn(g) {
      g.strokeStyle = S.color; g.fillStyle = S.color;
      g.lineWidth = S.size; g.lineCap = 'round'; g.lineJoin = 'round';
      g.globalAlpha = clamp(S.alpha / 100, 0.03, 1);
      if (S.soft > 0) { g.shadowBlur = S.soft * (S.size / 2 + 1); g.shadowColor = S.color; } else g.shadowBlur = 0;
    }
    function strokeSeg(a, b) {
      const g = bctx;
      g.save(); styleOn(g);
      if (S.tool === 'eraser') { g.globalCompositeOperation = 'destination-out'; g.shadowBlur = S.soft * (S.size / 2 + 1) * 1.8; }
      const A = mirrorPts(a), B = mirrorPts(b);
      A.forEach((m, i) => { g.beginPath(); g.moveTo(m.x, m.y); g.lineTo(B[i].x, B[i].y); g.stroke(); });
      g.restore();
      paint();
    }
    function snapAngle(a, b) {
      if (!S.snap || !['line', 'arrow'].includes(S.tool)) return b;
      const step = Math.PI / 12, ang = Math.atan2(b.y - a.y, b.x - a.x), len = Math.hypot(b.x - a.x, b.y - a.y);
      const q = Math.round(ang / step) * step;
      return { x: a.x + Math.cos(q) * len, y: a.y + Math.sin(q) * len };
    }
    function shapeOn(g, a, b) {
      styleOn(g);
      const bb = snapAngle(a, b);
      const x = Math.min(a.x, bb.x), y = Math.min(a.y, bb.y), w = Math.abs(bb.x - a.x), h = Math.abs(bb.y - a.y);
      if (S.tool === 'rect') g.strokeRect(x, y, w, h);
      else if (S.tool === 'ellipse') { g.beginPath(); g.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, 7); g.stroke(); }
      else {
        g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(bb.x, bb.y); g.stroke();
        if (S.tool === 'arrow') {
          const ang = Math.atan2(bb.y - a.y, bb.x - a.x), head = Math.max(S.size * 3.2, 14);
          g.beginPath(); g.moveTo(bb.x, bb.y);
          g.lineTo(bb.x - head * Math.cos(ang - 0.42), bb.y - head * Math.sin(ang - 0.42));
          g.lineTo(bb.x - head * Math.cos(ang + 0.42), bb.y - head * Math.sin(ang + 0.42));
          g.closePath(); g.fill();
        }
      }
      g.globalAlpha = 1; g.shadowBlur = 0;
    }
    function previewShape(a, b) {
      paint();
      dctx.save(); dctx.filter = filterStr();
      const A = mirrorPts(a), B = mirrorPts(b);
      A.forEach((m, i) => shapeOn(dctx, m, B[i]));
      dctx.restore();
    }

    /* ---------- 指针 ---------- */
    view.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const p = pt(e);
      if (S.tool === 'picker') {
        const d = bctx.getImageData(clamp(Math.round(p.x), 0, W - 1), clamp(Math.round(p.y), 0, H - 1), 1, 1).data;
        S.color = '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
        const ci = props.querySelector('[data-field=color]'); if (ci) ci.value = S.color;
        MH.toast('已取色 ' + S.color);
        return;
      }
      if (S.warp) {
        let best = -1, bd = Infinity;
        S.warp.forEach((q, i) => { const d = dist(q, p); if (d < bd) { bd = d; best = i; } });
        if (bd < Math.max(28, W / 35)) { S.drag = { kind: 'warp', i: best }; view.setPointerCapture(e.pointerId); }
        return;
      }
      if (S.tool === 'crop') { S.drag = { kind: 'crop', a: p }; S.crop = { x: p.x, y: p.y, w: 1, h: 1 }; view.setPointerCapture(e.pointerId); paint(); return; }
      if (S.tool === 'text') { askText(p); return; }
      pushHistory();
      S.drag = { kind: 'draw', a: p, b: p };
      view.setPointerCapture(e.pointerId);
      if (S.tool === 'brush' || S.tool === 'eraser') strokeSeg(p, p);
    });
    view.addEventListener('pointermove', (e) => {
      if (!S.drag) return;
      const p = pt(e);
      if (S.drag.kind === 'crop') {
        const a = S.drag.a;
        S.crop = { x: Math.min(a.x, p.x), y: Math.min(a.y, p.y), w: Math.abs(p.x - a.x), h: Math.abs(p.y - a.y) };
        paint(); return;
      }
      if (S.drag.kind === 'warp') { S.warp[S.drag.i] = p; paint(); return; }
      if (['line', 'arrow', 'rect', 'ellipse'].includes(S.tool)) { S.drag.b = p; previewShape(S.drag.a, p); return; }
      strokeSeg(S.drag.b, p); S.drag.b = p;
    });
    view.addEventListener('pointerup', () => {
      if (!S.drag || S.drag.kind !== 'draw') { S.drag = null; return; }
      const a = S.drag.a, b = S.drag.b;
      if (['line', 'arrow', 'rect', 'ellipse'].includes(S.tool)) {
        const g = bctx; g.save();
        const A = mirrorPts(a), B = mirrorPts(b);
        A.forEach((m, i) => shapeOn(g, m, B[i]));
        g.restore();
      }
      S.drag = null;
      paint();
    });

    function askText(p) {
      const inp = el('input'); inp.placeholder = '标注文字内容';
      const size = el('input'); size.type = 'number'; size.value = String(S.font); size.style.width = '6rem';
      const row = el('div', 'row'); row.append(el('span', 'hint', '字号：'), size);
      const box = el('div'); box.append(inp, row);
      MH.dialog({
        title: `文字标注（写入位置 ${Math.round(p.x)}, ${Math.round(p.y)}）`, body: box,
        buttons: [{ text: '取消' }, { text: '写入', kind: 'blue' }],
      }).then((i) => {
        const t = inp.value;
        if (i !== 1 || !t.trim()) return;
        pushHistory();
        const g = bctx;
        g.save(); styleOn(g);
        g.font = `700 ${clamp(Number(size.value) || S.font, 8, H)}px "Microsoft YaHei", "Noto Sans SC", sans-serif`;
        g.textBaseline = 'top';
        g.lineWidth = Math.max(1, S.size / 2); g.strokeStyle = 'rgba(255,255,255,.92)';
        mirrorPts(p).forEach((m) => { g.strokeText(t, m.x, m.y); g.fillText(t, m.x, m.y); });
        g.restore();
        paint();
      });
      setTimeout(() => inp.focus(), 40);
    }

    /* ---------- 调整算法 ---------- */
    function applyFilters() {
      const f = S.filters;
      if (f.b === 100 && f.c === 100 && f.s === 100 && f.g === 0) return MH.toast('参数没变化');
      pushHistory();
      const t = cv(W, H), g = c2d(t);
      g.filter = filterStr(); g.drawImage(base, 0, 0); g.filter = 'none';
      base = t; bctx = c2d(t);
      S.filters = { b: 100, c: 100, s: 100, g: 0 };
      buildProps(); paint();
      MH.toast('已应用画面调整', 'good');
    }
    function invert() {
      pushHistory();
      const d = bctx.getImageData(0, 0, W, H), p = d.data;
      for (let i = 0; i < p.length; i += 4) { p[i] = 255 - p[i]; p[i + 1] = 255 - p[i + 1]; p[i + 2] = 255 - p[i + 2]; }
      bctx.putImageData(d, 0, 0); paint();
    }
    function sharpen() {
      pushHistory();
      const s = bctx.getImageData(0, 0, W, H), out = bctx.createImageData(W, H);
      const K = [0, -0.22, 0, -0.22, 1.88, -0.22, 0, -0.22, 0];
      for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        for (let c = 0; c < 3; c++) {
          let sum = 0, i = 0;
          for (let ky = -1; ky <= 1; ky++) for (let kx = -1; kx <= 1; kx++) sum += s.data[((y + ky) * W + (x + kx)) * 4 + c] * K[i++];
          out.data[(y * W + x) * 4 + c] = clamp(sum, 0, 255);
        }
        out.data[(y * W + x) * 4 + 3] = 255;
      }
      for (let i = 0; i < 4; i++) { out.data[i] = s.data[i]; out.data[out.data.length - 4 + i] = s.data[out.data.length - 4 + i]; }
      bctx.putImageData(out, 0, 0); paint();
      MH.toast('已锐化', 'good');
    }
    function transform(make) { pushHistory(); setSize(make()); }
    function rotate() {
      transform(() => {
        const t = cv(H, W), g = c2d(t);
        g.translate(H / 2, W / 2); g.rotate(Math.PI / 2); g.drawImage(base, -W / 2, -H / 2);
        return t;
      });
    }
    function flipX() { transform(() => { const t = cv(W, H), g = c2d(t); g.translate(W, 0); g.scale(-1, 1); g.drawImage(base, 0, 0); return t; }); }
    function flipY() { transform(() => { const t = cv(W, H), g = c2d(t); g.translate(0, H); g.scale(1, -1); g.drawImage(base, 0, 0); return t; }); }
    function applyCrop() {
      const c = S.crop;
      if (!c || c.w < 8 || c.h < 8) return MH.toast('先在图上拖出一个裁剪框', 'bad');
      const t = cv(c.w, c.h), g = c2d(t);
      g.drawImage(base, Math.round(c.x), Math.round(c.y), Math.round(c.w), Math.round(c.h), 0, 0, Math.round(c.w), Math.round(c.h));
      S.crop = null;
      transform(() => t);
      MH.toast('裁剪完成', 'good');
    }
    function applyWarp() {
      const q = S.warp; if (!q) return;
      const outW = Math.round(clamp((dist(q[0], q[1]) + dist(q[3], q[2])) / 2, 64, MAX));
      const outH = Math.round(clamp((dist(q[0], q[3]) + dist(q[1], q[2])) / 2, 64, MAX));
      const t = cv(outW, outH), g = c2d(t);
      const D = [[0, 0], [outW, 0], [outW, outH], [0, outH]].map((p) => p);
      const Sd = q.map(P);
      drawTri(g, base, [D[0], D[1], D[2]], [Sd[0], Sd[1], Sd[2]]);
      drawTri(g, base, [D[0], D[2], D[3]], [Sd[0], Sd[2], Sd[3]]);
      S.warp = null;
      transform(() => t);
      MH.toast('透视校正完成', 'good');
    }
    function resetWarp() {
      S.warp = [{ x: W * 0.05, y: H * 0.04 }, { x: W * 0.95, y: H * 0.05 }, { x: W * 0.96, y: H * 0.95 }, { x: W * 0.04, y: H * 0.96 }];
      S.crop = null; paint();
    }
    function padCanvas() {
      numDialog('扩展画布：四边各加多少像素（加白边/出血位）', 60, 1, 2000, (n) => {
        transform(() => { const t = cv(W + n * 2, H + n * 2), g = c2d(t); g.fillStyle = '#fff'; g.fillRect(0, 0, t.width, t.height); g.drawImage(base, n, n); return t; });
      });
    }
    function scaleTo() {
      numDialog('等比缩放：目标宽度（当前 ' + W + '）', W, 120, MAX, (nw) => {
        const nh = Math.round((H * nw) / W);
        transform(() => { const t = cv(nw, nh), g = c2d(t); g.imageSmoothingQuality = 'high'; g.drawImage(base, 0, 0, t.width, t.height); return t; });
      });
    }
    function numDialog(label, def, min, max, fn) {
      const inp = el('input'); inp.type = 'number'; inp.value = String(def); inp.style.width = '8rem';
      const box = el('div', 'row'); box.append(el('span', 'hint', label + '：'), inp);
      MH.dialog({ title: '数值', body: box, buttons: [{ text: '取消' }, { text: '确定', kind: 'blue' }] })
        .then((i) => { if (i === 1) fn(clamp(Number(inp.value) || def, min, max)); });
    }

    /* ---------- 工具栏 / 属性面板 ---------- */
    const TOOLS = [['brush', '画笔'], ['eraser', '橡皮'], ['line', '直线'], ['arrow', '箭头'], ['rect', '矩形'],
      ['ellipse', '椭圆'], ['text', '文本'], ['picker', '取色'], ['crop', '裁剪'], ['warp', '透视']];
    const tools = $('[data-el=tools]', wrap), props = $('[data-el=props]', wrap);
    tools.innerHTML = '';
    TOOLS.forEach(([t, name]) => {
      const b = el('button', '', name); b.dataset.tool = t;
      b.onclick = () => setTool(t);
      tools.appendChild(b);
    });
    function setTool(t) {
      S.tool = t;
      $$('button', tools).forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
      if (t === 'warp') resetWarp();
      else S.warp = null;
      S.crop = t === 'crop' ? { x: W * 0.05, y: H * 0.05, w: W * 0.9, h: H * 0.9 } : null;
      view.style.cursor = t === 'picker' ? 'copy' : t === 'text' ? 'text' : 'crosshair';
      buildProps();
      paint();
    }

    function range(field, label, min, max, step, tgt) {
      const l = el('label');
      const cap = el('span'); cap.textContent = label;
      const i = el('input'); i.type = 'range'; i.min = min; i.max = max; i.step = step || 1;
      i.value = String(tgt ? tgt[field] : S[field]);
      i.oninput = () => { const v = Number(i.value); if (tgt) tgt[field] = v; else S[field] = v; paint(); };
      l.append(cap, i);
      return l;
    }
    function select(label, opts, val, fn) {
      const l = el('label'); const s = el('select');
      opts.forEach(([v, t]) => { const o = el('option'); o.value = v; o.textContent = t; s.appendChild(o); });
      s.value = val; s.onchange = () => fn(s.value);
      l.append(el('span', '', label), s);
      return l;
    }
    function action(label, cls, fn) { const b = el('button', 'btn tiny ' + cls, label); b.onclick = fn; return b; }

    function buildProps() {
      props.innerHTML = '';
      const grp = (title, nodes) => { props.appendChild(el('h4', '', title)); const g = el('div', 'grp'); nodes.forEach((n) => g.appendChild(n)); props.appendChild(g); };
      const colorRow = el('label');
      colorRow.append(el('span', '', '颜色'));
      const ci = el('input'); ci.type = 'color'; ci.value = S.color; ci.dataset.field = 'color';
      ci.oninput = () => { S.color = ci.value; };
      colorRow.appendChild(ci);

      grp('画笔 / 标注', [
        colorRow,
        range('size', '笔宽', 1, Math.max(60, Math.round(W / 8))),
        range('alpha', '不透明度 %', 3, 100),
        range('soft', '软边（喷枪感）', 0, 24),
        select('对称绘制', [['none', '不对称'], ['x', '左右镜像'], ['y', '上下镜像'], ['xy', '四向镜像']], S.mirror, (v) => { S.mirror = v; paint(); }),
        select('文字字号', [[16, '小 16px'], [24, '中 24px'], [40, '大 40px'], [64, '特大 64px']], String(clamp(S.font, 8, 4000)), (v) => { S.font = Number(v); }),
        (() => {
          const l = el('label', 'switch'); const i = el('input'); i.type = 'checkbox'; i.checked = S.snap;
          i.onchange = () => { S.snap = i.checked; };
          l.append(i, el('span', '', '直线/箭头 15° 吸附')); return l;
        })(),
      ]);

      grp('画面调整（预览，点“应用”写进图片）', [
        range('b', '亮度', 40, 180, 1, S.filters),
        range('c', '对比度', 40, 220, 1, S.filters),
        range('s', '饱和度', 0, 200, 1, S.filters),
        range('g', '黑白', 0, 100, 1, S.filters),
        action('应用亮度/色彩', 'blue', applyFilters),
        action('锐化（扫描图去糊）', 'ghost', sharpen),
        action('反相', 'ghost', invert),
      ]);

      grp('构图辅助线（只显示，不写入图片）', [
        select('类型', [['none', '关闭'], ['grid', '网格'], ['third', '三分线'], ['golden', '黄金比例'], ['ruler', '标尺刻度']], S.guides, (v) => { S.guides = v; paint(); }),
      ]);

      grp('变换', [
        action('旋转 90°', 'ghost', rotate), action('水平翻转', 'ghost', flipX), action('垂直翻转', 'ghost', flipY),
        action('加白边/出血', 'ghost', padCanvas), action('等比缩放宽度', 'ghost', scaleTo),
      ]);

      if (S.tool === 'crop') {
        grp('裁剪（在图上拖框）', [
          action('应用裁剪', 'blue', applyCrop),
          action('按 3:4 阅读比例', 'ghost', () => { const w = Math.min(W, (H * 3) / 4); S.crop = { x: (W - w) / 2, y: 0, w, h: Math.min(H, (w * 4) / 3) }; paint(); }),
          action('取消裁剪框', 'ghost', () => { S.crop = null; paint(); }),
        ]);
      }
      if (S.tool === 'warp') {
        grp('四点透视（拖动 1-4 角点对齐扫描页边）', [
          action('应用透视校正', 'blue', applyWarp),
          action('重置角点', 'ghost', resetWarp),
        ]);
      }

      grp('输出', [
        select('保存格式', [['image/jpeg', 'JPEG 体积小'], ['image/png', 'PNG 无损'], ['image/webp', 'WEBP']], S.fmt, (v) => { S.fmt = v; }),
        range('quality', 'JPEG/WEBP 质量 %', 50, 100),
        (() => { const s = el('span', 'hint'); s.dataset.out = 'hist'; return s; })(),
      ]);
      updateHist();
    }

    /* ---------- 关闭 / 保存 ---------- */
    function close() {
      if (!S) return;
      const done = S.onClose;
      wrap.classList.add('hidden');
      wrapElOff();
      document.removeEventListener('keydown', onKeyCap, true);
      window.removeEventListener('resize', fit);
      S = null;
      if (done) done();
    }
    function save() {
      const t = cv(W, H), g = c2d(t);
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
      g.filter = filterStr();
      g.drawImage(base, 0, 0);
      g.filter = 'none';
      const type = S.fmt, q = clamp(S.quality / 100, 0.5, 1);
      t.toBlob(async (blob) => {
        if (!blob) return MH.toast('导出失败，可改用 PNG 再试', 'bad');
        try { await S.onSave(blob); MH.toast('本页图片已更新', 'good'); close(); }
        catch (e) { MH.toast(e.message || '保存失败', 'bad'); }
      }, type, q);
    }
    function act(name) {
      if (name === 'undo') undo();
      else if (name === 'redo') redo();
      else if (name === 'reset') MH.confirm('丢弃本次修改，回到导入时的原图？').then((y) => { if (!y) return; pushHistory(); setSize(snap(origin)); });
      else if (name === 'cancel') MH.confirm('放弃本次修图（未保存的修改会丢失）？').then((y) => { if (y) close(); });
      else if (name === 'save') save();
    }
    const onBar = (e) => { const b = e.target.closest('[data-act]'); if (b) act(b.dataset.act); };
    function wrapElOff() { wrap.removeEventListener('click', onBar); }
    function onKeyCap(e) {
      if (!S) return;
      if (e.target.matches && e.target.matches('input, textarea, select')) return;
      const k = (e.key || '').toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (k === 'escape') { act('cancel'); return; }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const map = { b: 'brush', e: 'eraser', l: 'line', a: 'arrow', r: 'rect', o: 'ellipse', t: 'text', i: 'picker', c: 'crop', p: 'warp' };
      if (map[k]) { setTool(map[k]); return; }
      if (k === '[') { S.size = clamp(S.size - 2, 1, 400); buildProps(); }
      if (k === ']') { S.size = clamp(S.size + 2, 1, 400); buildProps(); }
    }
    wrap.addEventListener('click', onBar);
    document.addEventListener('keydown', onKeyCap, true);
    window.addEventListener('resize', fit);

    buildProps();
    setTool('brush');
    fit();
    $('.ed-bar b', wrap).textContent = '修图 · ' + (opt.title || '图片');
    return new Promise((res) => { S.onClose = res; });
  };
})();
