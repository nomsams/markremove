(() => {
  const $ = (id) => document.getElementById(id);
  const view = $('view'), vctx = view.getContext('2d');
  const maskC = $('mask'), mctx = maskC.getContext('2d');
  const work = document.createElement('canvas'), wctx = work.getContext('2d', { willReadFrequently: true });
  const orig = document.createElement('canvas'), octx = orig.getContext('2d');
  let fileName = 'image', loaded = false;
  const undoStack = [];

  const setStatus = (t) => { $('status').textContent = t; };
  const escapeHTML = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function enable(on) {
    ['btnSparkle', 'btnErase', 'btnClearMask', 'btnSave', 'btnReset', 'btnCompare'].forEach((id) => { $(id).disabled = !on; });
    $('btnUndo').disabled = !on || !undoStack.length;
  }
  function refresh() { vctx.drawImage(work, 0, 0); $('btnUndo').disabled = !undoStack.length; }
  function pushUndo() {
    undoStack.push(wctx.getImageData(0, 0, work.width, work.height));
    if (undoStack.length > 6) undoStack.shift();
  }

  // ---------- loading ----------
  async function loadFile(file) {
    if (!file || !file.type.startsWith('image/')) { setStatus('Please choose an image file.'); return; }
    fileName = file.name.replace(/\.[^.]+$/, '') || 'image';
    setStatus('Loading…');
    const buf = await file.arrayBuffer();
    let bmp;
    try { bmp = await createImageBitmap(new Blob([buf], { type: file.type })); }
    catch (e) { setStatus('Could not decode this image.'); return; }
    for (const c of [work, orig, view, maskC]) { c.width = bmp.width; c.height = bmp.height; }
    octx.drawImage(bmp, 0, 0);
    wctx.drawImage(bmp, 0, 0);
    bmp.close && bmp.close();
    undoStack.length = 0;
    refresh();
    $('drop').hidden = true;
    $('canvasWrap').hidden = false;
    loaded = true;
    enable(true);
    renderMeta($('meta'), await window.inspectMetadata(buf), true);
    $('outMeta').innerHTML = '';
    setStatus(`${bmp.width}×${bmp.height}px loaded.`);
  }

  function renderMeta(el, r, showAdvice) {
    if (!r.items.length) {
      el.innerHTML = `<span class="tag ok">No metadata found</span> (${r.format})`;
      return;
    }
    el.innerHTML = `<div>${r.format}:</div>` + r.items.map((i) => `<span class="tag ${i.ai ? 'ai' : ''}">${escapeHTML(i.label)}</span>`).join('') +
      (showAdvice ? '<div>All of this is dropped when you export.</div>' : '');
  }

  const drop = $('drop');
  $('file').addEventListener('change', (e) => loadFile(e.target.files[0]));
  ['dragenter', 'dragover'].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  document.addEventListener('drop', (e) => loadFile(e.dataTransfer.files[0]));
  document.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])][0]; if (f) loadFile(f); });

  // ---------- Gemini sparkle ----------
  const alphaCache = {};
  const imgFromURI = (u) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = u; });
  async function getAlpha(size) {
    if (alphaCache[size]) return alphaCache[size];
    const src = await imgFromURI(size === 48 ? window.SPARKLE48 : window.SPARKLE96);
    const c = document.createElement('canvas'); c.width = c.height = size;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingQuality = 'high';
    x.drawImage(src, 0, 0, size, size);
    const d = x.getImageData(0, 0, size, size).data;
    const a = new Float32Array(size * size);
    for (let i = 0; i < a.length; i++) a[i] = Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) / 255;
    return (alphaCache[size] = a);
  }
  const marginFor = (s) => (s >= 96 ? 64 : 32);

  function ncc(img, W, x0, y0, s, a) {
    // correlation between image luma and alpha over the patch
    let n = s * s, sl = 0, sa = 0;
    const L = new Float32Array(n);
    for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
      const p = ((y0 + y) * W + (x0 + x)) * 4;
      const l = 0.299 * img[p] + 0.587 * img[p + 1] + 0.114 * img[p + 2];
      L[y * s + x] = l; sl += l; sa += a[y * s + x];
    }
    const ml = sl / n, ma = sa / n;
    let num = 0, dl = 0, da = 0;
    for (let i = 0; i < n; i++) { const u = L[i] - ml, v = a[i] - ma; num += u * v; dl += u * u; da += v * v; }
    return dl && da ? num / Math.sqrt(dl * da) : 0;
  }

  async function detectSparkle(forceSize, dx, dy) {
    const W = work.width, H = work.height;
    const big = W > 1024 && H > 1024;
    const sizes = forceSize ? [forceSize] : big ? [96, 48] : [48, 96];
    let best = null;
    for (const s of sizes) {
      const a = await getAlpha(s);
      const m = marginFor(s);
      const bx = W - m - s + dx, by = H - m - s + dy;
      const R = forceSize ? 0 : 4;
      for (let oy = -R; oy <= R; oy++) for (let ox = -R; ox <= R; ox++) {
        const x0 = bx + ox, y0 = by + oy;
        if (x0 < 0 || y0 < 0 || x0 + s > W || y0 + s > H) continue;
        const img = wctx.getImageData(x0, y0, s, s).data;
        // ncc expects full-image indexing, so pass patch-local width/offsets
        const sc = ncc(img, s, 0, 0, s, a);
        if (!best || sc > best.score) best = { s, x: x0, y: y0, score: sc };
      }
      if (best && best.score > 0.6) break;
    }
    return best;
  }

  $('btnSparkle').addEventListener('click', async () => {
    if (!loaded) return;
    const sizeSel = $('spSize').value;
    const dx = +$('spDx').value || 0, dy = +$('spDy').value || 0;
    const found = await detectSparkle(sizeSel === 'auto' ? 0 : +sizeSel, dx, dy);
    if (!found) { setStatus('Image is too small for a sparkle.'); return; }
    const detected = found.score >= 0.35;
    if (!detected && !$('spForce').checked) {
      setStatus(`No sparkle detected (best match ${found.score.toFixed(2)}). Tick “Apply even if not detected” or adjust size/offset to force it.`);
      return;
    }
    const a = await getAlpha(found.s);
    pushUndo();
    const s = found.s;
    const id = wctx.getImageData(found.x, found.y, s, s);
    const d = id.data;
    for (let i = 0; i < s * s; i++) {
      let al = a[i];
      if (al < 0.003) continue;
      al = Math.min(al, 0.98);
      for (let c = 0; c < 3; c++) {
        const v = (d[i * 4 + c] - al * 255) / (1 - al);
        d[i * 4 + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
    wctx.putImageData(id, found.x, found.y);
    if ($('spClean').checked) {
      const pad = 3, bw = s + pad * 2;
      const m = new Uint8Array(bw * bw);
      for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) if (a[y * s + x] > 0.15) m[(y + pad) * bw + x + pad] = 1;
      inpaint(found.x - pad, found.y - pad, bw, bw, dilate(m, bw, bw), 0.55);
    }
    refresh();
    setStatus(`Removed ${s}px sparkle at (${found.x}, ${found.y}); match ${found.score.toFixed(2)}${detected ? '' : ' (forced)'}.`);
  });

  // ---------- inpainting ----------
  function dilate(m, w, h) {
    const o = new Uint8Array(m);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x]) {
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const xx = x + i, yy = y + j;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h) o[yy * w + xx] = 1;
      }
    }
    return o;
  }

  // mask is bw*bh (1 = unknown) located at (bx,by) in the work canvas. mix<1 blends result with existing pixels.
  function inpaint(bx, by, bw, bh, mask, mix = 1) {
    bx = Math.max(0, bx); by = Math.max(0, by);
    bw = Math.min(bw, work.width - bx); bh = Math.min(bh, work.height - by);
    const id = wctx.getImageData(bx, by, bw, bh), d = id.data;
    const orig0 = mix < 1 ? new Uint8ClampedArray(d) : null;
    const known = new Uint8Array(bw * bh);
    let unknown = [];
    for (let i = 0; i < bw * bh; i++) { if (mask[i]) unknown.push(i); else known[i] = 1; }
    if (!unknown.length || unknown.length === bw * bh) return;

    // noise level from known pixels
    let sum = 0, cnt = 0;
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw - 1; x++) {
      const i = y * bw + x;
      if (known[i] && known[i + 1]) { sum += Math.abs(d[i * 4 + 1] - d[(i + 1) * 4 + 1]); cnt++; }
    }
    const sigma = Math.min(6, cnt ? (sum / cnt) / 1.128 * 0.7 : 0);

    // onion-peel fill
    const filled = [];
    while (unknown.length) {
      const next = [], upd = [];
      for (const i of unknown) {
        const x = i % bw, y = (i / bw) | 0;
        let r = 0, g = 0, b = 0, n = 0;
        for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
          if (!j && !k) continue;
          const xx = x + k, yy = y + j;
          if (xx < 0 || yy < 0 || xx >= bw || yy >= bh) continue;
          const q = yy * bw + xx;
          if (known[q]) { r += d[q * 4]; g += d[q * 4 + 1]; b += d[q * 4 + 2]; n++; }
        }
        if (n) upd.push(i, r / n, g / n, b / n); else next.push(i);
      }
      if (!upd.length) break;
      for (let u = 0; u < upd.length; u += 4) {
        const i = upd[u]; d[i * 4] = upd[u + 1]; d[i * 4 + 1] = upd[u + 2]; d[i * 4 + 2] = upd[u + 3]; d[i * 4 + 3] = 255;
        known[i] = 1; filled.push(i);
      }
      unknown = next;
    }

    // smooth the filled area (Jacobi)
    const iters = Math.min(60, 10 + Math.sqrt(filled.length) | 0);
    for (let it = 0; it < iters; it++) {
      const buf = new Float32Array(filled.length * 3);
      for (let f = 0; f < filled.length; f++) {
        const i = filled[f], x = i % bw, y = (i / bw) | 0;
        let r = 0, g = 0, b = 0, n = 0;
        for (const [j, k] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const xx = x + k, yy = y + j;
          if (xx < 0 || yy < 0 || xx >= bw || yy >= bh) continue;
          const q = (yy * bw + xx) * 4;
          r += d[q]; g += d[q + 1]; b += d[q + 2]; n++;
        }
        buf[f * 3] = r / n; buf[f * 3 + 1] = g / n; buf[f * 3 + 2] = b / n;
      }
      for (let f = 0; f < filled.length; f++) {
        const q = filled[f] * 4; d[q] = buf[f * 3]; d[q + 1] = buf[f * 3 + 1]; d[q + 2] = buf[f * 3 + 2];
      }
    }

    // restore texture
    const gauss = () => { let u = 0; for (let k = 0; k < 4; k++) u += Math.random(); return (u - 2) * 1.73; };
    for (const i of filled) {
      const n = gauss() * sigma, q = i * 4;
      d[q] += n; d[q + 1] += n; d[q + 2] += n;
      if (orig0) for (let c = 0; c < 3; c++) d[q + c] = orig0[q + c] * (1 - mix) + d[q + c] * mix;
    }
    wctx.putImageData(id, bx, by);
  }

  // ---------- brush ----------
  let painting = false, last = null;
  const brushPx = () => {
    const r = maskC.getBoundingClientRect();
    return (+$('brush').value) * (maskC.width / r.width);
  };
  const pos = (e) => {
    const r = maskC.getBoundingClientRect();
    return { x: (e.clientX - r.left) * maskC.width / r.width, y: (e.clientY - r.top) * maskC.height / r.height };
  };
  $('brush').addEventListener('input', () => { $('brushVal').textContent = $('brush').value; });
  $('paintMode').addEventListener('change', (e) => maskC.classList.toggle('on', e.target.checked));
  function stroke(p) {
    mctx.strokeStyle = mctx.fillStyle = 'rgba(255,60,60,0.55)';
    mctx.lineCap = mctx.lineJoin = 'round';
    mctx.lineWidth = brushPx();
    mctx.beginPath(); mctx.moveTo((last || p).x, (last || p).y); mctx.lineTo(p.x, p.y); mctx.stroke();
    last = p;
  }
  maskC.addEventListener('pointerdown', (e) => { painting = true; maskC.setPointerCapture(e.pointerId); last = null; stroke(pos(e)); });
  maskC.addEventListener('pointermove', (e) => { if (painting) stroke(pos(e)); });
  ['pointerup', 'pointercancel'].forEach((ev) => maskC.addEventListener(ev, () => { painting = false; last = null; }));
  $('btnClearMask').addEventListener('click', () => mctx.clearRect(0, 0, maskC.width, maskC.height));

  $('btnErase').addEventListener('click', () => {
    const W = maskC.width, H = maskC.height;
    const a = mctx.getImageData(0, 0, W, H).data;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (a[(y * W + x) * 4 + 3] > 20) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 < 0) { setStatus('Paint over the area to erase first (tick “Paint mode”).'); return; }
    const pad = 6;
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
    x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const m = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (a[((y + y0) * W + x + x0) * 4 + 3] > 20) m[y * bw + x] = 1;
    pushUndo();
    setStatus('Erasing…');
    setTimeout(() => {
      inpaint(x0, y0, bw, bh, dilate(m, bw, bh));
      mctx.clearRect(0, 0, W, H);
      refresh();
      setStatus('Region erased.');
    }, 20);
  });

  // ---------- undo / reset / compare ----------
  $('btnUndo').addEventListener('click', () => {
    const s = undoStack.pop(); if (!s) return;
    wctx.putImageData(s, 0, 0); refresh();
  });
  $('btnReset').addEventListener('click', () => {
    pushUndo(); wctx.clearRect(0, 0, work.width, work.height); wctx.drawImage(orig, 0, 0);
    mctx.clearRect(0, 0, maskC.width, maskC.height); refresh();
  });
  const cmp = $('btnCompare');
  const showOrig = () => vctx.drawImage(orig, 0, 0);
  cmp.addEventListener('pointerdown', showOrig);
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => cmp.addEventListener(ev, refresh));

  // ---------- export ----------
  $('btnSave').addEventListener('click', async () => {
    const type = $('fmt').value, q = +$('q').value / 100;
    const out = document.createElement('canvas'); out.width = work.width; out.height = work.height;
    const x = out.getContext('2d');
    if (type === 'image/jpeg') { x.fillStyle = '#fff'; x.fillRect(0, 0, out.width, out.height); }
    x.drawImage(work, 0, 0);
    out.toBlob(async (blob) => {
      if (!blob) { setStatus('Export failed.'); return; }
      const ext = type === 'image/png' ? 'png' : type === 'image/jpeg' ? 'jpg' : 'webp';
      const res = await window.inspectMetadata(await blob.arrayBuffer());
      renderMeta($('outMeta'), res, false);
      $('outMeta').insertAdjacentHTML('afterbegin', '<div>Exported file check:</div>');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `${fileName}-clean.${ext}`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      setStatus(`Saved ${a.download} (${(blob.size / 1024).toFixed(0)} KB).`);
    }, type, q);
  });

  enable(false);
})();
