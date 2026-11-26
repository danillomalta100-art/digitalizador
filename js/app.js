// Interface of the Digitalizador: screens, crop editor, pages, PDF and file naming.
'use strict';
(() => {
const { newCanvas, fullCorners } = Engine;
/* ---------- heavy work off the screen's thread ----------
   Detection, flattening and cleaning run in a Web Worker when the browser allows it
   (OffscreenCanvas), so the screen keeps responding. A flattened page stays in the worker under
   a key while filters are tried on it. Where there is no worker, or it fails, the same engine
   runs here instead: same result, the screen just pauses meanwhile. */
const Proc = (() => {
  let w = null, ok = false, seq = 0, kseq = 0; const wait = new Map();
  try {
    if (typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function' && new OffscreenCanvas(1, 1).getContext('2d')){
      w = new Worker('js/worker.js'); ok = true;
      w.onmessage = e => { const { id, res, err } = e.data, p = wait.get(id); if (!p) return; wait.delete(id); err ? p.rej(new Error(err)) : p.res(res); };
      w.onerror = () => { ok = false; for (const p of wait.values()) p.rej(new Error('worker')); wait.clear(); };
    }
  } catch { ok = false; }
  const call = (op, a, transfer = []) => new Promise((res, rej) => { const id = ++seq; wait.set(id, { res, rej }); w.postMessage({ id, op, a }, transfer); });
  const giveUp = err => { console.warn('trabalho em segundo plano indisponível, seguindo na tela principal', err); ok = false; };
  const fromBitmap = bm => { const c = newCanvas(bm.width, bm.height); c.getContext('2d').drawImage(bm, 0, 0); bm.close && bm.close(); return c; };
  const localFlatten = h => { h.canvas = Engine.flatten(h.src, h.corners, h.align); h.w = h.canvas.width; h.h = h.canvas.height; h.sharp = Engine.sharpness(h.canvas); return h; };
  return {
    get inWorker(){ return ok; },
    async detect(src, size = 480){
      if (ok) try { return await call('detect', { bitmap: await createImageBitmap(src), size }); } catch (err) { giveUp(err); }
      return Engine.detectCorners(src, size);
    },
    // returns a handle for the flattened page: { w, h, sharp } plus where it lives
    async flatten(src, corners, align){
      const h = { src, corners: corners.map(p => ({ ...p })), align };
      if (ok) try { const key = 'k' + (++kseq), bm = await createImageBitmap(src);
        return Object.assign(h, { key }, await call('flatten', { key, bitmap: bm, corners: h.corners, align }, [bm])); } catch (err) { giveUp(err); }
      return localFlatten(h);
    },
    async filter(h, rot, f){
      if (h.key && ok) try { return fromBitmap(await call('filter', { key: h.key, rot, filter: f })); } catch (err) { giveUp(err); }
      if (!h.canvas) localFlatten(h);
      return Engine.filter(Engine.rotate(h.canvas, rot), f);
    },
    drop(h){ if (h && h.key && ok) call('drop', { key: h.key }).catch(() => {}); },
  };
})();
const $ = s => document.querySelector(s);
const pages = [];               // {id, src, corners, rot, filter, out, thumb}
let uid = 0, ed = null, queue = [];
const opt = { size: 'a4', q: 'padrao', auto: 'on', align: 'on', ocr: 'on', search: 'on' };
const views = ['home','lib','cam','crop','finish'];
const show = v => views.forEach(id => $('#'+id).hidden = id !== v);
const tick = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 16)));
const DEFAULT_FILTER = 'auto';

let toastT;
function toast(msg, ms = 3200){ const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms); }

/* ---------- loading ---------- */
function loadFile(file){
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const MAX = 3200, s = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
      const c = newCanvas(Math.round(img.naturalWidth * s), Math.round(img.naturalHeight * s));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); res(c);
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('img')); };
    img.src = url;
  });
}

/* ---------- crop editor ---------- */
const cc = $('#cropCanvas'), cx = cc.getContext('2d');
let disp = null, K = 1, drag = -1;
function layoutCrop(){
  if (!ed) return;
  const box = $('#cropBox'), cs = getComputedStyle(box);
  const bw = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const bh = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const s = ed.src; K = Math.min(bw / s.width, bh / s.height);
  const dw = Math.max(1, Math.floor(s.width * K)), dh = Math.max(1, Math.floor(s.height * K)), dpr = Math.min(2, devicePixelRatio || 1);
  cc.style.width = dw + 'px'; cc.style.height = dh + 'px'; cc.width = dw * dpr; cc.height = dh * dpr;
  disp = newCanvas(cc.width, cc.height); disp.getContext('2d').drawImage(s, 0, 0, disp.width, disp.height);
  drawCrop();
}
function drawCrop(){
  if (!disp) return;
  const dpr = cc.width / parseFloat(cc.style.width), sc = K * dpr, q = ed.corners.map(p => ({ x: p.x * sc, y: p.y * sc }));
  const acc = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#f5c518';
  cx.setTransform(1,0,0,1,0,0); cx.drawImage(disp, 0, 0);
  cx.beginPath(); cx.rect(0, 0, cc.width, cc.height); cx.moveTo(q[0].x, q[0].y); q.slice(1).forEach(p => cx.lineTo(p.x, p.y)); cx.closePath();
  cx.fillStyle = 'rgba(0,0,0,.5)'; cx.fill('evenodd');
  cx.beginPath(); cx.moveTo(q[0].x, q[0].y); q.slice(1).forEach(p => cx.lineTo(p.x, p.y)); cx.closePath();
  cx.lineWidth = 2.5 * dpr; cx.strokeStyle = acc; cx.stroke();
  q.forEach((p, i) => { cx.beginPath(); cx.arc(p.x, p.y, (i === drag ? 15 : 12) * dpr, 0, 7);
    cx.fillStyle = i === drag ? acc : 'rgba(245,197,24,.28)'; cx.fill(); cx.lineWidth = 3 * dpr; cx.strokeStyle = acc; cx.stroke(); });
  if (drag >= 0){ // loupe
    const p = ed.corners[drag], R = 58 * dpr, Z = 2.6;
    const lx = (q[drag].x < cc.width / 2 ? cc.width - R - 10*dpr : R + 10*dpr), ly = R + 10*dpr;
    const srcR = R / (K * dpr * Z);
    cx.save(); cx.beginPath(); cx.arc(lx, ly, R, 0, 7); cx.clip();
    cx.fillStyle = '#000'; cx.fillRect(lx - R, ly - R, 2*R, 2*R);
    cx.drawImage(ed.src, p.x - srcR, p.y - srcR, srcR * 2, srcR * 2, lx - R, ly - R, 2*R, 2*R);
    cx.strokeStyle = acc; cx.lineWidth = 1.5 * dpr; cx.beginPath();
    cx.moveTo(lx - 14*dpr, ly); cx.lineTo(lx + 14*dpr, ly); cx.moveTo(lx, ly - 14*dpr); cx.lineTo(lx, ly + 14*dpr); cx.stroke();
    cx.restore(); cx.beginPath(); cx.arc(lx, ly, R, 0, 7); cx.lineWidth = 3*dpr; cx.strokeStyle = '#fff'; cx.stroke();
  }
}
function evtPt(e){ const r = cc.getBoundingClientRect(); return { x: (e.clientX - r.left) / K, y: (e.clientY - r.top) / K }; }
cc.addEventListener('pointerdown', e => {
  const p = evtPt(e); let bi = -1, bd = 44 / K;
  ed.corners.forEach((c, i) => { const dd = dist(c, p); if (dd < bd){ bd = dd; bi = i; } });
  if (bi < 0) return; drag = bi; cc.setPointerCapture(e.pointerId); e.preventDefault(); drawCrop();
});
cc.addEventListener('pointermove', e => {
  if (drag < 0) return; const p = evtPt(e);
  ed.corners[drag] = { x: Math.max(0, Math.min(ed.src.width, p.x)), y: Math.max(0, Math.min(ed.src.height, p.y)) };
  drawCrop();
});
const endDrag = () => { if (drag < 0) return; drag = -1; drawCrop(); };
cc.addEventListener('pointerup', endDrag); cc.addEventListener('pointercancel', endDrag);
addEventListener('resize', () => { if (!$('#crop').hidden) layoutCrop(); });

function startEdit(page){ ed = { page, src: page.src, corners: page.corners.map(p => ({...p})), rot: page.rot, filter: page.filter, cache: {} }; }
async function openCrop(page){ if (page) startEdit(page); show('crop'); await tick(); layoutCrop(); }
function busy(sel, on, text){ const b = $(sel); if (text) b.lastChild.textContent = text; b.hidden = !on; }

// detection result for a fresh photo; runs once and is cached on the page
async function detectFor(page){
  if (page.det === undefined){ page.det = await Proc.detect(page.src); if (page.det) page.corners = page.det.corners; }
  return page.det;
}
async function runDetect(){
  busy('#cropBusy', true, 'Procurando a folha…'); await tick();
  ed.page.det = undefined; const r = await detectFor(ed.page);
  busy('#cropBusy', false);
  if (r){ ed.corners = r.corners.map(p => ({...p})); $('#cropHint').textContent = r.confident ? 'Folha encontrada. Confira os cantos e ajuste se precisar.' : 'Encontrei uma provável borda. Confira os cantos.'; }
  else { ed.corners = fullCorners(ed.src, .02); $('#cropHint').textContent = 'Não achei a borda da folha. Se ela ocupa a foto toda, toque em Recortar; se não, arraste os cantos.'; }
  drawCrop();
}
$('#cropReset').onclick = runDetect;
$('#cropFull').onclick = () => { ed.corners = fullCorners(ed.src); drawCrop(); };
$('#cropCancel').onclick = () => { if (ed) Proc.drop(ed.warped); ed = null; nextInQueue() || backToStart(); };
$('#cropOk').onclick = async () => {
  busy('#cropBusy', true, 'Recortando…'); await tick();
  Proc.drop(ed.warped); ed.warped = await Proc.flatten(ed.src, ed.corners, opt.align === 'on'); ed.cache = {};
  busy('#cropBusy', false);
  openFinish();
};

/* ---------- finish ---------- */
function openFinish(){
  show('finish');
  if (ed.warped){ const sh = ed.warped.sharp; if (sh !== null && sh !== undefined && sh < .5) toast('A foto parece tremida ou fora de foco. Se o texto ficar difícil de ler, fotografe de novo com o celular parado.', 6000); } $('#finOk').textContent = pages.includes(ed.page) ? 'Salvar alterações' : 'Adicionar página';
  renderFinish();
}
async function processed(){
  const key = ed.filter + ':' + ed.rot;
  if (!ed.cache[key]){ busy('#finBusy', true); await tick(); ed.cache[key] = await Proc.filter(ed.warped, ed.rot, ed.filter); busy('#finBusy', false); }
  return ed.cache[key];
}
async function renderFinish(){
  document.querySelectorAll('#chips button').forEach(b => b.setAttribute('aria-pressed', b.dataset.f === ed.filter));
  const c = await processed(); $('#finishImg').src = c.toDataURL('image/jpeg', .82);
}
$('#chips').onclick = e => { const b = e.target.closest('button'); if (!b || !ed) return; ed.filter = b.dataset.f; renderFinish(); };
$('#finRot').onclick = () => { ed.rot = (ed.rot + 1) % 4; renderFinish(); };
$('#finBack').onclick = async () => { await openCrop(); $('#cropHint').textContent = 'Arraste os cantos amarelos até as pontas da folha.'; };
$('#finOk').onclick = async () => {
  const p = ed.page; p.corners = ed.corners; p.rot = ed.rot; p.filter = ed.filter; p.out = await processed();
  p.thumb = thumbOf(p.out);
  const isNew = !pages.includes(p); if (isNew) pages.push(p);
  Proc.drop(ed.warped); ed = null; render(); if (!nextInQueue()) backToStart();
  toast(isNew ? `Página ${pages.indexOf(p) + 1} adicionada` : 'Página atualizada');
};
function thumbOf(c){ const s = 320 / Math.max(c.width, c.height), t = newCanvas(Math.round(c.width*s), Math.round(c.height*s)); t.getContext('2d').drawImage(c, 0, 0, t.width, t.height); return t.toDataURL('image/jpeg', .7); }

/* ---------- intake ---------- */
// one photo: auto mode jumps straight to the finished page when the sheet was found with confidence
async function openPhoto(page){
  startEdit(page); show('crop'); await tick(); layoutCrop();
  busy('#cropBusy', true, 'Procurando a folha…'); await tick();
  let r = await detectFor(page);
  // the photo's own detection wins; when it is unsure, the outline the live camera locked on
  // (same frame shape) is used instead
  if (!(r && r.confident) && page.hintQuad) r = { corners: page.hintQuad.map(p => ({ x: p.x * page.src.width, y: p.y * page.src.height })), confident: true };
  if (r) ed.corners = r.corners.map(p => ({...p}));
  if (r && r.confident && opt.auto === 'on'){
    busy('#cropBusy', true, 'Recortando…'); await tick();
    ed.warped = await Proc.flatten(ed.src, ed.corners, opt.align === 'on'); busy('#cropBusy', false);
    openFinish(); toast('Bordas ajustadas automaticamente. Toque em "Bordas" para corrigir.', 3600);
    return;
  }
  busy('#cropBusy', false);
  $('#cropHint').textContent = r ? (r.confident ? 'Folha encontrada. Confira os cantos e ajuste se precisar.' : 'Encontrei uma provável borda. Confira os cantos.') : 'Não achei a borda da folha. Se ela ocupa a foto toda, toque em Recortar; se não, arraste os cantos.';
  if (!r) ed.corners = fullCorners(ed.src, .02);
  drawCrop();
}
async function intake(files){
  const list = [...files]; if (!list.length) return;
  if (list.length === 1){
    try { const src = await loadFile(list[0]); await openPhoto({ id: ++uid, src, corners: fullCorners(src, .06), rot: 0, filter: DEFAULT_FILTER }); }
    catch { toast('Não consegui abrir essa imagem.'); }
    return;
  }
  // several photos: confident ones are finished in the background, the rest wait for manual adjustment
  let done = 0;
  for (let i = 0; i < list.length; i++){
    toast(`Processando ${i + 1} de ${list.length}…`, 60000); await tick();
    try {
      const src = await loadFile(list[i]);
      const page = { id: ++uid, src, corners: fullCorners(src, .06), rot: 0, filter: DEFAULT_FILTER };
      const r = await detectFor(page);
      if (r && r.confident && opt.auto === 'on'){
        const h = await Proc.flatten(src, page.corners, opt.align === 'on'); page.out = await Proc.filter(h, 0, page.filter); Proc.drop(h); page.thumb = thumbOf(page.out);
        pages.push(page); done++; render();
      } else queue.push(page);
    } catch { /* skip unreadable file */ }
  }
  toast(queue.length ? `${done} prontas. Ajuste ${queue.length === 1 ? 'a outra' : `as outras ${queue.length}`} manualmente.` : `${done} páginas prontas.`, 4000);
  nextInQueue();
}
function nextInQueue(){ const p = queue.shift(); if (!p) return false; openCrop(p).then(() => { $('#cropHint').textContent = p.det ? 'Confira os cantos e ajuste se precisar.' : 'Não achei a borda da folha. Se ela ocupa a foto toda, toque em Recortar; se não, arraste os cantos.'; }); return true; }
$('#camInput').onchange = e => { intake(e.target.files); e.target.value = ''; };
$('#galInput').onchange = e => { intake(e.target.files); e.target.value = ''; };

/* ---------- live camera ----------
   The rear camera runs inside the app. A few times a second a reduced frame goes through the
   same sheet detector and its outline is drawn over the picture, so the photo is taken only
   once the sheet is found. With Auto on, the photo takes itself when the outline holds still.
   The shot itself uses the camera's full resolution. */
const cam = { stream: null, track: null, timer: 0, raf: 0, quad: null, shown: null, conf: false, stableSince: 0, auto: false, busy: false, session: false, unavailable: false };
const video = $('#camVideo'), ov = $('#camOverlay'), ovx = ov.getContext('2d');
try { cam.auto = localStorage.getItem('dig.camAuto') === 'on'; } catch {}
$('#camAuto').setAttribute('aria-pressed', cam.auto);
const updateCamCount = () => { $('#camCount').textContent = pages.length; };

async function openCamera(){
  cam.session = true; show('cam'); updateCamCount();
  if (!cam.stream){
    try {
      cam.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 4032 }, height: { ideal: 3024 } } });
    } catch (err) {
      cam.session = false; cam.unavailable = true; show('home');
      toast(err && err.name === 'NotAllowedError' ? 'O app não tem permissão para usar a câmera. Toque em Escanear de novo para usar a câmera do celular, ou libere a câmera nos ajustes.' : 'Não consegui abrir a câmera aqui. Toque em Escanear de novo para usar a câmera do celular.', 6000);
      return;
    }
    cam.track = cam.stream.getVideoTracks()[0];
    video.srcObject = cam.stream;
    const caps = cam.track.getCapabilities ? cam.track.getCapabilities() : {};
    $('#camTorch').hidden = !caps.torch; $('#camTorch').setAttribute('aria-pressed', 'false');
  }
  await video.play().catch(() => {});
  cam.quad = cam.shown = null; cam.conf = false; cam.stableSince = performance.now(); cam.busy = false;
  clearTimeout(cam.timer); cam.timer = setTimeout(loopDetect, 300);
  cancelAnimationFrame(cam.raf); cam.raf = requestAnimationFrame(drawOverlay);
}
function stopCamera(){
  clearTimeout(cam.timer); cancelAnimationFrame(cam.raf);
  if (cam.stream) cam.stream.getTracks().forEach(t => t.stop());
  cam.stream = cam.track = null; video.srcObject = null;
}
function closeCamera(){ stopCamera(); cam.session = false; }
async function loopDetect(){
  if ($('#cam').hidden || cam.busy) return;
  const vw = video.videoWidth, vh = video.videoHeight, now = performance.now();
  if (vw && vh){
    const s = 320 / Math.max(vw, vh), f = newCanvas(Math.round(vw * s), Math.round(vh * s));
    f.getContext('2d').drawImage(video, 0, 0, f.width, f.height);
    const r = await Proc.detect(f, 320);
    if ($('#cam').hidden || cam.busy) return;
    if (r){
      const q = r.corners.map(p => ({ x: p.x / f.width, y: p.y / f.height }));
      const moved = cam.quad ? Math.max(...q.map((p, i) => Math.hypot(p.x - cam.quad[i].x, p.y - cam.quad[i].y))) : 1;
      if (moved > .025 || !r.confident) cam.stableSince = now;
      cam.quad = q; cam.conf = r.confident;
    } else { cam.quad = null; cam.conf = false; cam.stableSince = now; }
    const hold = cam.auto && cam.conf ? Math.min(1, (now - cam.stableSince) / 1300) : 0;
    $('#camShot').classList.toggle('armed', cam.conf);
    $('#camHint').textContent = !cam.quad ? 'Aponte para o documento' : !cam.conf ? 'Enquadre a folha inteira, com um pouco de mesa em volta' : cam.auto ? (hold < 1 ? 'Segure firme…' : 'Fotografando') : 'Folha encontrada. Toque para fotografar';
    if (hold >= 1){ shoot(); return; }
  }
  cam.timer = setTimeout(loopDetect, 160);
}
// the outline glides toward the latest detection, so it does not jump between frames
function drawOverlay(){
  if ($('#cam').hidden) return;
  const dpr = Math.min(2, devicePixelRatio || 1), cw = ov.clientWidth, ch = ov.clientHeight;
  if (ov.width !== Math.round(cw * dpr) || ov.height !== Math.round(ch * dpr)){ ov.width = Math.round(cw * dpr); ov.height = Math.round(ch * dpr); }
  ovx.setTransform(1, 0, 0, 1, 0, 0); ovx.clearRect(0, 0, ov.width, ov.height);
  if (cam.quad){
    cam.shown = cam.shown ? cam.shown.map((p, i) => ({ x: p.x + (cam.quad[i].x - p.x) * .35, y: p.y + (cam.quad[i].y - p.y) * .35 })) : cam.quad.map(p => ({ ...p }));
  } else cam.shown = null;
  const vw = video.videoWidth, vh = video.videoHeight;
  if (cam.shown && vw){
    const k = Math.min(cw / vw, ch / vh), ox = (cw - vw * k) / 2, oy = (ch - vh * k) / 2;
    const pts = cam.shown.map(p => [(ox + p.x * vw * k) * dpr, (oy + p.y * vh * k) * dpr]);
    const acc = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#f5c518';
    ovx.beginPath(); pts.forEach(([x, y], i) => i ? ovx.lineTo(x, y) : ovx.moveTo(x, y)); ovx.closePath();
    ovx.fillStyle = cam.conf ? 'rgba(245,197,24,.18)' : 'rgba(255,255,255,.08)'; ovx.fill();
    ovx.lineWidth = 3 * dpr; ovx.strokeStyle = cam.conf ? acc : 'rgba(255,255,255,.7)';
    ovx.setLineDash(cam.conf ? [] : [10 * dpr, 8 * dpr]); ovx.stroke(); ovx.setLineDash([]);
  }
  cam.raf = requestAnimationFrame(drawOverlay);
}
async function shoot(){
  if (cam.busy || !cam.stream) return;
  cam.busy = true; clearTimeout(cam.timer);
  const stage = $('#camStage'); stage.style.opacity = '.3'; setTimeout(() => stage.style.opacity = '', 120);
  const hint = cam.conf && cam.quad ? cam.quad.map(p => ({ ...p })) : null;
  let src = null;
  // a real photo at the sensor's full size where the browser allows it (Android); otherwise the
  // largest video frame (iPhone)
  try { if ('ImageCapture' in window && cam.track){ const blob = await new ImageCapture(cam.track).takePhoto(); src = await loadFile(blob); } } catch {}
  if (!src){ const vw = video.videoWidth, vh = video.videoHeight; if (!vw){ cam.busy = false; cam.timer = setTimeout(loopDetect, 160); return; }
    src = newCanvas(vw, vh); src.getContext('2d').drawImage(video, 0, 0); }
  video.pause();
  const page = { id: ++uid, src, corners: fullCorners(src, .06), rot: 0, filter: DEFAULT_FILTER };
  // the live outline is only a fallback, and only when the photo has the preview's shape
  if (hint && video.videoWidth && Math.abs(src.width / src.height - video.videoWidth / video.videoHeight) < .02) page.hintQuad = hint;
  await openPhoto(page);
  cam.busy = false;
}
// after a page is finished or dropped: back to the camera while a camera session is on
function backToStart(){ if (cam.session) openCamera(); else show('home'); }
$('#camBtn').onclick = () => {
  if (cam.unavailable || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){ $('#camInput').click(); return; }
  openCamera();
};
$('#camShot').onclick = () => shoot();
// the phone's own camera app takes larger photos than a browser preview on some phones (iPhone)
$('#camNative').onclick = () => { closeCamera(); show('home'); $('#camInput').click(); };
$('#camDone').onclick = $('#camClose').onclick = () => { closeCamera(); show('home'); };
$('#camAuto').onclick = () => { cam.auto = !cam.auto; $('#camAuto').setAttribute('aria-pressed', cam.auto); try { localStorage.setItem('dig.camAuto', cam.auto ? 'on' : 'off'); } catch {}
  toast(cam.auto ? 'Captura automática ligada: segure o celular parado sobre a folha.' : 'Captura automática desligada.'); cam.stableSince = performance.now(); };
$('#camTorch').onclick = async () => { const on = $('#camTorch').getAttribute('aria-pressed') !== 'true';
  try { await cam.track.applyConstraints({ advanced: [{ torch: on }] }); $('#camTorch').setAttribute('aria-pressed', on); } catch { toast('Não consegui ligar o flash.'); } };
$('#galInput2').onchange = e => { const f = [...e.target.files]; e.target.value = ''; closeCamera(); intake(f); };
// the camera is released while the app is in the background and picked up again on return
document.addEventListener('visibilitychange', () => {
  if (document.hidden){ if (cam.stream) stopCamera(); }
  else if (cam.session && !$('#cam').hidden) openCamera();
});

/* ---------- home list ---------- */
const ic = {
  l: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m15 18-6-6 6-6"/></svg>',
  r: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6"/></svg>',
  d: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>'
};
function render(){
  const n = pages.length; updateCamCount(); setTimeout(readPagesInBackground, 1500); saveDraftSoon();
  $('#count').textContent = n === 1 ? '1 página' : `${n} páginas`;
  $('#empty').hidden = n > 0; $('#exportBox').hidden = n === 0;
  $('#grid').innerHTML = pages.map((p, i) => `
    <div class="card" data-i="${i}">
      <button class="thumb" data-a="e" aria-label="Editar página ${i+1}"><img src="${p.thumb}" alt=""><span class="num">${String(i+1).padStart(2,'0')}</span></button>
      <div class="tools">
        <button data-a="l" aria-label="Mover para trás" ${i === 0 ? 'disabled' : ''}>${ic.l}</button>
        <button data-a="r" aria-label="Mover para frente" ${i === n-1 ? 'disabled' : ''}>${ic.r}</button>
        <button data-a="d" aria-label="Excluir página ${i+1}">${ic.d}</button>
      </div>
    </div>`).join('');
  maybeAutoName();
}
let armT;
$('#grid').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return;
  const i = +b.closest('.card').dataset.i, a = b.dataset.a;
  if (a === 'e'){ const p = pages[i]; startEdit(p); busy('#finBusy', true); show('finish'); await tick(); ed.warped = await Proc.flatten(p.src, p.corners, opt.align === 'on'); ed.cache[p.filter + ':' + p.rot] = p.out; busy('#finBusy', false); openFinish(); }
  if (a === 'l' && i > 0){ [pages[i-1], pages[i]] = [pages[i], pages[i-1]]; render(); }
  if (a === 'r' && i < pages.length - 1){ [pages[i+1], pages[i]] = [pages[i], pages[i+1]]; render(); }
  if (a === 'd'){
    if (!b.classList.contains('armed')){ b.classList.add('armed'); b.textContent = 'Excluir?'; clearTimeout(armT); armT = setTimeout(render, 3000); return; }
    pages.splice(i, 1); render(); toast('Página excluída');
  }
};

/* ---------- PDF ---------- */
function segs(id, key){ $(id).onclick = e => { const b = e.target.closest('button'); if (!b) return; opt[key] = b.dataset.v;
  $(id).querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
  if (key === 'auto' || key === 'align' || key === 'ocr' || key === 'search') try { localStorage.setItem('dig.' + key, opt[key]); } catch {} }; }
segs('#segSize', 'size'); segs('#segQ', 'q'); segs('#segAuto', 'auto'); segs('#segAlign', 'align'); segs('#segOcr', 'ocr'); segs('#segSearch', 'search');
try { if (localStorage.getItem('dig.search') === 'off'){ opt.search = 'off'; $('#segSearch').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === 'off')); } } catch {}
try { if (localStorage.getItem('dig.ocr') === 'off'){ opt.ocr = 'off'; $('#segOcr').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === 'off')); } } catch {}

/* ---------- file name from the document's heading ----------
   The top of the first page is read with OCR (Tesseract, Portuguese, on the device) and
   turned into a name: kind of document + case number + the company answering, when found. */
let nameAuto = true, ocrFor = null, ocrWorker = null;
const setHint = t => { $('#nameHint').textContent = t; };
$('#fname').addEventListener('input', () => { nameAuto = !$('#fname').value.trim(); setHint(''); saveDraftSoon(); });
const DOC_TYPES = [
  [/resposta\s+(a|ao|a\s+reclama)/, 'Resposta'], [/defesa/, 'Defesa'], [/impugna/, 'Impugnacao'],
  [/contesta/, 'Contestacao'], [/contrarraz/, 'Contrarrazoes'], [/recurso/, 'Recurso'],
  [/manifesta/, 'Manifestacao'], [/termo\s+de\s+audiencia/, 'Termo_de_Audiencia'], [/termo\s+de\s+acordo/, 'Termo_de_Acordo'],
  [/notifica/, 'Notificacao'], [/intima/, 'Intimacao'], [/procuracao/, 'Procuracao'], [/substabelecimento/, 'Substabelecimento'],
  [/oficio/, 'Oficio'], [/requerimento/, 'Requerimento'], [/peticao/, 'Peticao'], [/proposta\s+de\s+acordo/, 'Proposta_de_Acordo'],
  [/declaracao/, 'Declaracao'], [/contrato/, 'Contrato'], [/nota\s+fiscal|danfe/, 'Nota_Fiscal'], [/comprovante/, 'Comprovante'],
  [/boleto/, 'Boleto'], [/recibo/, 'Recibo'], [/certidao/, 'Certidao'], [/laudo/, 'Laudo'], [/atestado/, 'Atestado'],
  [/fatura/, 'Fatura'], [/extrato/, 'Extrato'], [/reclamacao/, 'Reclamacao']
];
const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function nameFromText(text, lines = []){
  const flat = plain(text).replace(/\s+/g, ' '), low = flat.toLowerCase();
  let type = null, at = Infinity;
  for (const [re, label] of DOC_TYPES){ const m = low.match(re); if (m && m.index < at){ at = m.index; type = label; } }
  // case numbers: ProConsumidor (00.00.0000.000.00000-0), CNJ (0000000-00.0000.0.00.0000), or any "nº ..."
  const compact = flat.replace(/\s*([.\-\/])\s*/g, '$1');
  // OCR often reads the final hyphen as a dot, so both are accepted and the hyphen is restored
  let num = null, m1 = compact.match(/\b(\d{2}\.\d{2}\.\d{4}\.\d{3}\.\d{5})[-.](\d)\b/), m2 = compact.match(/\b(\d{7})[-.](\d{2}\.\d{4}\.\d\.\d{2}\.\d{4})\b/);
  if (m1) num = m1[1] + '-' + m1[2]; else if (m2) num = m2[1] + '-' + m2[2];
  if (!num){ const m = compact.match(/\bn[ºo°]?\.?\s*:?\s*(\d[\d.\-\/]{4,24}\d)/i); if (m) num = m[1]; }
  // the company answering: capital letters right before ("Reclamada"), looked for line by line
  let comp = null;
  for (const line of plain(text).split('\n')){ const m = line.match(/([A-Z][A-Z0-9 .&'-]{2,40}?)\s*\(?\s*["'“”]?\s*Reclamad[ao]/); if (m){ comp = m; break; } }
  const company = comp ? comp[1].trim().split(/\s+/).filter(w => /[A-Z]{2,}/.test(w) && !/^(LTDA|S\.?A\.?|ME|EIRELI|EPP)$/.test(w)).map(w => w[0] + w.slice(1).toLowerCase()).join('') : null;
  let parts = [];
  if (type) parts.push(type);
  if (num) parts.push((type ? 'Processo_' : 'Doc_') + num);
  if (company && company.length > 2) parts.push(company);
  if (!type){ // no known kind: use the first line that reads like a heading, and only one the
    // OCR is sure of and that reads like words (a faded receipt otherwise gives "OodTRUOO_goi")
    const sure = lines.length ? lines.filter(l => l.conf >= 75).map(l => l.text) : text.split('\n');
    const wordy = l => { const ws = plain(l).split(/\s+/).filter(w => /[A-Za-z]/.test(w));
      const ok = ws.filter(w => w.length >= 3 && /[aeiouAEIOU]/.test(w) && !/[a-z][A-Z]/.test(w) && (w.match(/[aeiouAEIOU]/g).length / w.length) >= .2);
      return ws.length && ok.length / ws.length >= .7; };
    const line = sure.map(l => l.trim()).find(l => /[A-Za-zÀ-ú]{3,}/.test(l) && l.length >= 6 && l.length <= 70 && !/https?:|www\./i.test(l) && (l.replace(/[^A-Za-zÀ-ú ]/g, '').length / l.length) > .7 && wordy(l));
    if (line) parts.unshift(plain(line).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 50));
  }
  const name = parts.join('_').replace(/[^A-Za-z0-9.\-_]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 90);
  return name.length >= 4 ? name : null;
}
const getOcr = () => ocrWorker || (ocrWorker = Tesseract.createWorker('por', 1, { workerPath: 'ocr/worker.min.js', corePath: 'ocr/', langPath: 'ocr/', gzip: true, workerBlobURL: false }));
async function readHeading(c){
  const worker = await getOcr();
  const s = Math.min(1, 1400 / c.width), w = Math.round(c.width * s), h = Math.round(c.height * .45 * s);
  const top = newCanvas(w, h), x = top.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(c, 0, 0, c.width, c.height * .45, 0, 0, w, h);
  const { data } = await worker.recognize(top, {}, { text: true, blocks: true });
  const lines = (data.blocks || []).flatMap(b => (b.paragraphs || []).flatMap(p => (p.lines || []).map(l => ({ text: l.text, conf: l.confidence }))));
  return { text: data.text || '', lines };
}
async function maybeAutoName(){
  if (!pages.length){ if (nameAuto){ $('#fname').value = ''; setHint(''); } ocrFor = null; return; }
  if (opt.ocr !== 'on' || !nameAuto || !window.Tesseract) return;
  const first = pages[0].out; if (ocrFor === first) return; ocrFor = first;
  setHint('Lendo o título do documento…');
  try {
    const head = await readHeading(first), name = nameFromText(head.text, head.lines);
    if (ocrFor !== first || !nameAuto) return;
    if (name){ $('#fname').value = name; setHint('Nome sugerido pelo título do documento. Toque no campo para mudar.'); }
    else setHint('Não identifiquei o título. Digite um nome, se quiser.');
  } catch (err) { console.error(err); if (ocrFor === first) setHint(navigator.onLine ? 'Não consegui ler o título desta vez.' : 'Para ler o título pela primeira vez, abra o app com internet.'); ocrFor = null; }
}
try { if (localStorage.getItem('dig.align') === 'off'){ opt.align = 'off'; $('#segAlign').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === 'off')); } } catch {}
try { const v = localStorage.getItem('dig.auto'); if (v === 'off'){ opt.auto = 'off'; $('#segAuto').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === 'off')); } } catch {}
const Q = { leve: { q: .55, max: 1600 }, padrao: { q: .7, max: 2600 }, alta: { q: .88, max: 3000 } };
function cleanName(s){
  s = (s || '').trim().replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, '_');
  if (!s){ const d = new Date(), z = x => String(x).padStart(2, '0'); s = `Digitalizacao_${d.getFullYear()}-${z(d.getMonth()+1)}-${z(d.getDate())}_${z(d.getHours())}h${z(d.getMinutes())}`; }
  return s + '.pdf';
}
/* ---------- searchable PDF ----------
   Each page is read in full (Portuguese, on the device) as soon as it is added, one page at a
   time in the background. At export, every word goes into the PDF as invisible text sitting
   exactly over its picture, so the PDF can be searched and its text selected and copied. */
let ocrChain = Promise.resolve();
function readPage(p){
  if (p.ocr && p.ocr.for === p.out) return p.ocr.done;
  const out = p.out, job = { for: out, words: null };
  job.done = ocrChain = ocrChain.then(async () => {
    if (p.out !== out) return;           // page changed meanwhile: a newer job will run
    const worker = await getOcr();
    const s = Math.min(1, 1800 / out.width), c = newCanvas(Math.round(out.width * s), Math.round(out.height * s));
    c.getContext('2d').drawImage(out, 0, 0, c.width, c.height);
    const { data } = await worker.recognize(c, {}, { text: true, blocks: true });
    const words = [];
    for (const b of data.blocks || []) for (const pa of b.paragraphs || []) for (const l of pa.lines || []) for (const w of l.words || [])
      if (w.text && w.text.trim() && w.confidence >= 20) words.push({ t: w.text.trim(), x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 });
    job.words = words; job.w = c.width; job.h = c.height; job.text = data.text || '';
  }).catch(err => { console.error(err); job.failed = true; });
  p.ocr = job;
  return job.done;
}
function readPagesInBackground(){ if (opt.search === 'on' && window.Tesseract) pages.forEach(p => { if (p.out) readPage(p); }); }
// the PDF's standard font only knows Latin-1 (accents included); anything else is simplified
const latin1 = t => t.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[^\x20-\x7e\xa0-\xff]/g, ch => ch.normalize('NFD').replace(/[^\x20-\x7e]/g, '') || '');
function addTextLayer(doc, ocr, x, y, iw, ih){
  if (!ocr || !ocr.words || !ocr.words.length) return;
  const fx = iw / ocr.w, fy = ih / ocr.h, PT = 72 / 25.4;
  doc.setFont('helvetica', 'normal');
  for (const w of ocr.words){
    const txt = latin1(w.t); if (!txt) continue;
    const hmm = (w.y1 - w.y0) * fy, wmm = (w.x1 - w.x0) * fx, size = Math.max(1, hmm * PT * .95);
    doc.setFontSize(size);
    const natural = doc.getTextWidth(txt) || 1;
    doc.text(txt, x + w.x0 * fx, y + w.y1 * fy - hmm * .18, { renderingMode: 'invisible', horizontalScale: Math.max(.2, Math.min(5, wmm / natural)) });
  }
}
async function makePdf(onStep = () => {}, list = pages, fileName = cleanName($('#fname').value)){
  const { jsPDF } = window.jspdf, cfg = Q[opt.q]; let doc = null;
  for (const p of list){
    let c = p.out; const s = Math.min(1, cfg.max / Math.max(c.width, c.height));
    if (s < 1){ const t = newCanvas(Math.round(c.width*s), Math.round(c.height*s)); t.getContext('2d').drawImage(c, 0, 0, t.width, t.height); c = t; }
    const land = c.width > c.height; let pw, ph;
    if (opt.size === 'a4'){ pw = land ? 297 : 210; ph = land ? 210 : 297; }
    else { pw = land ? 297 : 210; ph = pw * c.height / c.width; }
    const sc = Math.min(pw / c.width, ph / c.height), iw = c.width * sc, ih = c.height * sc;
    const o = land ? 'l' : 'p';
    if (!doc) doc = new jsPDF({ unit: 'mm', format: [pw, ph], orientation: o, compress: true }); else doc.addPage([pw, ph], o);
    doc.addImage(c.toDataURL('image/jpeg', p.filter === 'pb' ? Math.min(cfg.q, .6) : cfg.q), 'JPEG', (pw - iw) / 2, (ph - ih) / 2, iw, ih, undefined, 'FAST');
    if (opt.search === 'on' && window.Tesseract){
      if (!(p.ocr && p.ocr.for === p.out && p.ocr.words)){ onStep(`Lendo o texto ${list.indexOf(p) + 1}/${list.length}…`); await readPage(p); }
      addTextLayer(doc, p.ocr, (pw - iw) / 2, (ph - ih) / 2, iw, ih);
    }
  }
  const name = fileName;
  doc.setProperties({ title: name.replace(/\.pdf$/, ''), creator: 'Digitalizador' });
  const blob = doc.output('blob'), kb = blob.size / 1024;
  return { blob, name, size: kb > 1024 ? (kb/1024).toFixed(1).replace('.', ',') + ' MB' : Math.round(kb) + ' KB' };
}
const canShareFiles = (() => { try { return !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 't.pdf', { type: 'application/pdf' })] })); } catch { return false; } })();
$('#shareBtn').hidden = !canShareFiles;
async function exportWith(btn, action){
  if (!pages.length) return;
  if (!window.jspdf){ toast('O gerador de PDF não carregou. Feche e abra o app de novo.'); return; }
  const label = btn.innerHTML; btn.disabled = true; btn.textContent = 'Gerando…'; await tick();
  try { const r = await makePdf(t => { btn.textContent = t; }); await action(r); saveToLibrary(r.name).catch(err => console.error(err)); }
  catch (err) { if (err && err.name === 'AbortError') toast('Envio cancelado.'); else { console.error(err); toast('Erro ao gerar o PDF. Tente a qualidade "Leve".'); } }
  finally { btn.disabled = false; btn.innerHTML = label; }
}
$('#pdfBtn').onclick = () => exportWith($('#pdfBtn'), async ({ blob, name, size }) => {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast(`PDF baixado · ${pages.length} pág. · ${size}`, 4500);
});
$('#shareBtn').onclick = () => exportWith($('#shareBtn'), async ({ blob, name }) => {
  const file = new File([blob], name, { type: 'application/pdf' });
  await navigator.share({ files: [file], title: name });
});

// offline support and updates: when a new version takes over, reload right away if nothing
// has been scanned yet, otherwise say so and let the next opening pick it up
if ('serviceWorker' in navigator){
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    if (!pages.length) location.reload(); else toast('Nova versão do app instalada. Ela entra em uso quando você abrir o app de novo.', 5000);
  });
  addEventListener('load', () => navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {}));
}

/* ---------- storage on the device ----------
   IndexedDB keeps two things, only on this phone: the pages being worked on (a draft, so closing
   the app loses nothing) and every PDF that was downloaded or sent (the library), with its pages
   and the text read from them so it can be searched later. */
const DB = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('digitalizador', 1);
    r.onupgradeneeded = () => { const db = r.result; db.createObjectStore('draft'); db.createObjectStore('docs', { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const run = (store, mode, fn) => open().then(db => new Promise((res, rej) => {
    const tx = db.transaction(store, mode), st = tx.objectStore(store); let out;
    Promise.resolve(fn(st)).then(r => { out = r; });
    tx.oncomplete = () => res(out && out.result !== undefined ? out.result : out); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
  }));
  return {
    get: (store, key) => run(store, 'readonly', st => st.get(key)),
    put: (store, val, key) => run(store, 'readwrite', st => { key === undefined ? st.put(val) : st.put(val, key); }),
    del: (store, key) => run(store, 'readwrite', st => { st.delete(key); }),
    all: store => run(store, 'readonly', st => st.getAll()),
  };
})();
const toBlob = (c, q = .85) => new Promise(r => c.toBlob(r, 'image/jpeg', q));
async function blobToCanvas(b){ const bm = await createImageBitmap(b), c = newCanvas(bm.width, bm.height); c.getContext('2d').drawImage(bm, 0, 0); bm.close && bm.close(); return c; }
const ocrRecord = p => p.ocr && p.ocr.for === p.out && p.ocr.words ? { words: p.ocr.words, w: p.ocr.w, h: p.ocr.h, text: p.ocr.text } : null;
const ocrRestore = (p, o) => { if (o) p.ocr = { for: p.out, words: o.words, w: o.w, h: o.h, text: o.text, done: Promise.resolve() }; };

// draft: written a moment after any change; the photo itself is kept so borders can be redone
let draftT = 0, draftBusy = false, draftAgain = false;
function saveDraftSoon(){ clearTimeout(draftT); draftT = setTimeout(saveDraft, 1200); }
async function saveDraft(){
  if (draftBusy){ draftAgain = true; return; } draftBusy = true;
  try {
    if (!pages.length) await DB.del('draft', 'current');
    else {
      const list = [];
      for (const p of pages){
        if (!p.srcBlob || p.srcBlobFor !== p.src){ p.srcBlob = await toBlob(p.src, .9); p.srcBlobFor = p.src; }
        if (!p.outBlob || p.outBlobFor !== p.out){ p.outBlob = await toBlob(p.out, .88); p.outBlobFor = p.out; }
        list.push({ src: p.srcBlob, out: p.outBlob, corners: p.corners, rot: p.rot, filter: p.filter, thumb: p.thumb, ocr: ocrRecord(p) });
      }
      await DB.put('draft', { pages: list, name: nameAuto ? '' : $('#fname').value, saved: Date.now() }, 'current');
    }
  } catch (err) { console.error('rascunho', err); }
  draftBusy = false; if (draftAgain){ draftAgain = false; saveDraftSoon(); }
}
async function restoreDraft(){
  try {
    const d = await DB.get('draft', 'current'); if (!d || !d.pages || !d.pages.length || pages.length) return;
    for (const r of d.pages){
      const p = { id: ++uid, src: await blobToCanvas(r.src), out: await blobToCanvas(r.out), corners: r.corners, rot: r.rot, filter: r.filter, thumb: r.thumb };
      p.srcBlob = r.src; p.srcBlobFor = p.src; p.outBlob = r.out; p.outBlobFor = p.out; ocrRestore(p, r.ocr);
      pages.push(p);
    }
    if (d.name){ $('#fname').value = d.name; nameAuto = false; }
    render(); toast(d.pages.length === 1 ? 'A página em andamento foi recuperada.' : `As ${d.pages.length} páginas em andamento foram recuperadas.`);
  } catch (err) { console.error('recuperar', err); }
}

// library
async function saveToLibrary(name){
  const list = [];
  for (const p of pages){
    if (!p.outBlob || p.outBlobFor !== p.out){ p.outBlob = await toBlob(p.out, .88); p.outBlobFor = p.out; }
    list.push({ out: p.outBlob, filter: p.filter, ocr: ocrRecord(p) });
  }
  const text = pages.map(p => (p.ocr && p.ocr.text) || '').join('\n');
  const id = pages.libId || ('d' + Date.now());
  pages.libId = id;   // exporting the same pages again updates the same entry
  await DB.put('docs', { id, name: name.replace(/\.pdf$/i, ''), created: Date.now(), pages: list, thumb: pages[0].thumb, text });
  toast('PDF pronto e guardado em Documentos.', 3500);
}
const fmtDate = t => new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
let libDocs = [];
async function openLibrary(){ show('lib'); libDocs = (await DB.all('docs').catch(() => [])).sort((a, b) => b.created - a.created); renderLib(); }
function renderLib(){
  const q = plain($('#libSearch').value.trim().toLowerCase());
  const list = $('#libList'); list.textContent = '';
  const found = libDocs.filter(d => !q || plain((d.name + ' ' + d.text).toLowerCase()).includes(q));
  $('#libCount').textContent = libDocs.length ? `${libDocs.length} ${libDocs.length === 1 ? 'documento' : 'documentos'}` : '';
  $('#libEmpty').hidden = libDocs.length > 0;
  if (libDocs.length && !found.length){ const p = document.createElement('p'); p.className = 'note'; p.textContent = 'Nenhum documento com esse nome ou texto.'; list.append(p); }
  for (const d of found){
    const el = document.createElement('div'); el.className = 'doc';
    const img = document.createElement('img'); img.src = d.thumb; img.alt = '';
    const meta = document.createElement('div'); meta.className = 'meta';
    const t = document.createElement('b'); t.textContent = d.name;
    const sm = document.createElement('small'); sm.textContent = `${fmtDate(d.created)} · ${d.pages.length} ${d.pages.length === 1 ? 'página' : 'páginas'}`;
    meta.append(t, sm);
    if (q){ // a short excerpt around the match, with the match highlighted
      const flat = d.text.replace(/\s+/g, ' '), at = plain(flat.toLowerCase()).indexOf(q);
      if (at >= 0){ const sn = document.createElement('div'); sn.className = 'snip';
        const a = Math.max(0, at - 40), m = document.createElement('mark'); m.textContent = flat.slice(at, at + q.length);
        sn.append((a ? '…' : '') + flat.slice(a, at), m, flat.slice(at + q.length, at + q.length + 60) + '…'); meta.append(sn); }
    }
    const acts = document.createElement('div'); acts.className = 'acts';
    const mk = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = () => fn(b); acts.append(b); return b; };
    if (canShareFiles) mk('Enviar', b => libExport(d, b, 'share'));
    mk('Baixar', b => libExport(d, b, 'download'));
    mk('Abrir', () => libOpen(d));
    mk('Excluir', b => { if (!b.classList.contains('armed')){ b.classList.add('armed'); b.textContent = 'Excluir?'; setTimeout(() => { b.classList.remove('armed'); b.textContent = 'Excluir'; }, 3000); return; }
      DB.del('docs', d.id).then(() => { libDocs = libDocs.filter(x => x.id !== d.id); renderLib(); toast('Documento excluído.'); }); });
    meta.append(acts); el.append(img, meta); list.append(el);
  }
}
async function libPages(d){ const out = []; for (const r of d.pages){ const p = { out: await blobToCanvas(r.out), filter: r.filter }; ocrRestore(p, r.ocr); out.push(p); } return out; }
async function libExport(d, btn, how){
  const label = btn.textContent; btn.disabled = true; btn.textContent = 'Gerando…';
  try {
    const { blob, name } = await makePdf(t => { btn.textContent = t; }, await libPages(d), cleanName(d.name));
    if (how === 'share') await navigator.share({ files: [new File([blob], name, { type: 'application/pdf' })], title: name });
    else { const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); }
  } catch (err) { if (!(err && err.name === 'AbortError')){ console.error(err); toast('Não consegui gerar esse PDF.'); } }
  btn.disabled = false; btn.textContent = label;
}
// opening a saved document brings its pages back for changes (they were saved already treated)
async function libOpen(d){
  if (pages.length && !pages.libId){ toast('Salve ou limpe as páginas atuais antes de abrir outro documento.', 4500); return; }
  pages.length = 0; delete pages.libId;
  for (const p of await libPages(d)){ Object.assign(p, { id: ++uid, src: p.out, corners: fullCorners(p.out), rot: 0, thumb: thumbOf(p.out), outBlob: null }); pages.push(p); }
  pages.libId = d.id; $('#fname').value = d.name; nameAuto = false; setHint('');
  render(); show('home'); toast('Documento aberto. Toque numa página para mudar, ou gere o PDF de novo.', 4500);
}
$('#libBtn').onclick = openLibrary;
$('#libBack').onclick = () => show('home');
$('#libSearch').oninput = renderLib;
$('#newDocBtn').onclick = e => {
  const b = e.currentTarget;
  if (!b.classList.contains('armed')){ b.classList.add('armed'); b.textContent = pages.libId ? 'Tocar de novo para limpar a tela' : 'As páginas não salvas serão apagadas. Tocar de novo para confirmar'; setTimeout(() => { b.classList.remove('armed'); b.textContent = 'Começar novo documento'; }, 3500); return; }
  pages.length = 0; delete pages.libId; $('#fname').value = ''; nameAuto = true; setHint('');
  b.classList.remove('armed'); b.textContent = 'Começar novo documento'; render(); toast('Pronto para um novo documento.');
};

/* ---------- sample photo ---------- */
$('#sampleBtn').onclick = async () => {
  const c = newCanvas(1600, 1200), x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 1600, 1200); g.addColorStop(0, '#9a7a5c'); g.addColorStop(1, '#5e4630'); x.fillStyle = g; x.fillRect(0, 0, 1600, 1200);
  for (let i = 0; i < 60; i++){ x.strokeStyle = `rgba(0,0,0,${.04 + Math.random()*.06})`; x.lineWidth = 2 + Math.random()*4; x.beginPath(); const y = Math.random()*1200; x.moveTo(0, y); x.bezierCurveTo(500, y + 30, 1100, y - 30, 1600, y + 10); x.stroke(); }
  x.save(); x.translate(800, 610); x.rotate(-.12); x.transform(1, .03, -.06, .92, 0, 0);
  x.shadowColor = 'rgba(0,0,0,.45)'; x.shadowBlur = 30; x.fillStyle = '#ece4cf'; x.fillRect(-380, -520, 760, 1040); x.shadowBlur = 0;
  x.fillStyle = '#1d2a55'; x.font = 'bold 30px sans-serif'; x.fillText('DECLARAÇÃO', -320, -440);
  x.font = '22px sans-serif'; x.fillText('Documento de exemplo para teste', -320, -400);
  x.fillStyle = '#3a3a3a'; for (let i = 0; i < 26; i++){ const w = 520 + Math.random()*120 - (i % 6 === 5 ? 260 : 0); x.fillRect(-320, -340 + i*30, w, 9); }
  x.strokeStyle = '#1d3fa8'; x.lineWidth = 3; x.beginPath(); x.moveTo(-320, 455); x.bezierCurveTo(-260, 400, -200, 500, -120, 440); x.stroke();
  x.fillStyle = '#333'; x.fillRect(-320, 470, 220, 2); x.fillRect(100, 470, 220, 2); x.restore();
  // a hand-shaped shadow falling across the sheet, like a real phone photo
  const sh = x.createRadialGradient(1250, 950, 50, 1250, 950, 700); sh.addColorStop(0, 'rgba(0,0,0,.45)'); sh.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = sh; x.fillRect(0, 0, 1600, 1200);
  const page = { id: ++uid, src: c, corners: fullCorners(c, .06), rot: 0, filter: DEFAULT_FILTER };
  await openPhoto(page);
};

render();
restoreDraft();
})();
