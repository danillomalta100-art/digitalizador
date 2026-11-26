// Image engine of the Digitalizador: finds the sheet in a photo, flattens it and cleans it up.
// No DOM here, so the same file also runs inside a Web Worker (OffscreenCanvas).
'use strict';
const Engine = (() => {
function newCanvas(w, h){
  if (typeof document !== 'undefined'){ const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  return new OffscreenCanvas(w, h);
}
/* ---------- edge detection ----------
   Several masks are tried (edge contours at two strengths, bright paper, dark paper).
   Each mask is closed into solid regions, the largest region is fitted with the
   largest quadrilateral inside its convex hull, and the best-fitting quad wins. */
function boxBlur(a, w, h, r){
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < h; y++){ let s = 0, m = 0; const row = y*w;
    for (let x = -r; x < w; x++){
      const add = x + r, sub = x - r - 1;
      if (add < w){ s += a[row+add]; m++; }
      if (sub >= 0){ s -= a[row+sub]; m--; }
      if (x >= 0) t[row+x] = s / m;
    } }
  for (let x = 0; x < w; x++){ let s = 0, m = 0;
    for (let y = -r; y < h; y++){
      const add = y + r, sub = y - r - 1;
      if (add < h){ s += t[add*w+x]; m++; }
      if (sub >= 0){ s -= t[sub*w+x]; m--; }
      if (y >= 0) o[y*w+x] = s / m;
    } }
  return o;
}
function dilate(m, w, h, r){
  const t = new Uint8Array(m.length), o = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){ let v = 0;
    for (let d = -r; d <= r && !v; d++){ const xx = x + d; if (xx >= 0 && xx < w && m[y*w+xx]) v = 1; } t[y*w+x] = v; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){ let v = 0;
    for (let d = -r; d <= r && !v; d++){ const yy = y + d; if (yy >= 0 && yy < h && t[yy*w+x]) v = 1; } o[y*w+x] = v; }
  return o;
}
function otsu(g){
  const hist = new Array(256).fill(0), n = g.length;
  for (let i = 0; i < n; i++) hist[Math.max(0, Math.min(255, g[i] | 0))]++;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++){ wB += hist[i]; if (!wB) continue; const wF = n - wB; if (!wF) break;
    sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2;
    if (v > best){ best = v; t = i; } }
  return t;
}
// everything the border cannot reach without crossing a wall, as one largest solid region
function largestEnclosed(walls, w, h){
  const n = w * h, out = new Uint8Array(n), st = new Int32Array(n); let sp = 0;
  const push = p => { if (!walls[p] && !out[p]){ out[p] = 1; st[sp++] = p; } };
  for (let x = 0; x < w; x++){ push(x); push((h-1)*w + x); }
  for (let y = 0; y < h; y++){ push(y*w); push(y*w + w-1); }
  while (sp){ const p = st[--sp], x = p % w;
    if (x > 0) push(p-1); if (x < w-1) push(p+1); if (p >= w) push(p-w); if (p < n-w) push(p+w); }
  const lab = new Int32Array(n); let cur = 0, bestA = 0, bestL = 0;
  for (let i = 0; i < n; i++){
    if (out[i] || lab[i]) continue;
    cur++; let a = 0; sp = 0; st[sp++] = i; lab[i] = cur;
    while (sp){ const p = st[--sp], x = p % w; a++;
      const nb = [x > 0 ? p-1 : -1, x < w-1 ? p+1 : -1, p >= w ? p-w : -1, p < n-w ? p+w : -1];
      for (const q of nb) if (q >= 0 && !out[q] && !lab[q]){ lab[q] = cur; st[sp++] = q; } }
    if (a > bestA){ bestA = a; bestL = cur; }
  }
  return { lab, id: bestL, area: bestA };
}
const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
function hull(pts){
  pts.sort((a, b) => a.x - b.x || a.y - b.y);
  const lo = [], up = [];
  for (const p of pts){ while (lo.length >= 2 && cross(lo[lo.length-2], lo[lo.length-1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--){ const p = pts[i]; while (up.length >= 2 && cross(up[up.length-2], up[up.length-1], p) <= 0) up.pop(); up.push(p); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
const tri = (a, b, c) => Math.abs(cross(a, b, c)) / 2;
function maxQuad(H){
  if (H.length > 90){ const s = H.length / 90; H = Array.from({ length: 90 }, (_, i) => H[Math.floor(i * s)]); }
  const n = H.length; if (n < 4) return null;
  let best = 0, q = null;
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++){
    if (i === 0 && j === n - 1) continue;
    let a1 = 0, k1 = -1, a2 = 0, k2 = -1;
    for (let k = i + 1; k < j; k++){ const a = tri(H[i], H[j], H[k]); if (a > a1){ a1 = a; k1 = k; } }
    for (let k = j + 1; k < n + i; k++){ const kk = k % n, a = tri(H[i], H[j], H[kk]); if (a > a2){ a2 = a; k2 = kk; } }
    if (k1 >= 0 && k2 >= 0 && a1 + a2 > best){ best = a1 + a2; q = [H[i], H[k1], H[j], H[k2]]; }
  }
  return q && { q, area: best };
}
function orderQuad(q){
  let s = 0; for (let i = 0; i < 4; i++){ const a = q[i], b = q[(i+1)%4]; s += a.x*b.y - b.x*a.y; }
  if (s < 0) q = q.slice().reverse();
  let k = 0; q.forEach((p, i) => { if (p.x + p.y < q[k].x + q[k].y) k = i; });
  return [0,1,2,3].map(i => q[(k+i)%4]);
}
function anglesOk(q){
  for (let i = 0; i < 4; i++){
    const a = q[(i+3)%4], b = q[i], c = q[(i+1)%4];
    const v1 = { x: a.x-b.x, y: a.y-b.y }, v2 = { x: c.x-b.x, y: c.y-b.y };
    const cos = (v1.x*v2.x + v1.y*v2.y) / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y) || 1);
    const deg = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
    if (deg < 50 || deg > 130) return false;
  }
  return true;
}
// size: working resolution (long side); the live camera uses a smaller one to keep up
function detectCorners(src, S = 480){
  const k = S / Math.max(src.width, src.height);
  const w = Math.max(16, Math.round(src.width * k)), h = Math.max(16, Math.round(src.height * k)), n = w * h;
  const c = newCanvas(w, h), x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(src, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data;
  let g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = .299*d[i*4] + .587*d[i*4+1] + .114*d[i*4+2];
  g = boxBlur(boxBlur(g, w, h, 2), w, h, 1);
  const gxA = new Float32Array(n), gyA = new Float32Array(n), mag = new Float32Array(n);
  for (let yy = 1; yy < h - 1; yy++) for (let xx = 1; xx < w - 1; xx++){
    const i = yy*w + xx;
    const gx = (g[i-w+1] + 2*g[i+1] + g[i+w+1]) - (g[i-w-1] + 2*g[i-1] + g[i+w-1]);
    const gy = (g[i+w-1] + 2*g[i+w] + g[i+w+1]) - (g[i-w-1] + 2*g[i-w] + g[i-w+1]);
    gxA[i] = gx; gyA[i] = gy; mag[i] = Math.hypot(gx, gy) / 4;
  }
  const sorted = Float32Array.from(mag).sort();
  const pct = p => sorted[Math.min(n - 1, Math.floor(n * p))];
  const Te = Math.max(6, pct(.9)), off = Math.max(4, Math.round(S * .02));
  const inImg = (px, py) => px >= 1 && py >= 1 && px < w - 1 && py < h - 1;
  const gAt = (px, py) => { const xx = Math.round(px), yy = Math.round(py); return xx < 0 || yy < 0 || xx >= w || yy >= h ? null : g[yy*w+xx]; };
  // edge strength across a direction (nx, ny): only an edge running along the side counts
  const eAt = (px, py, nx, ny) => { const xx = Math.round(px), yy = Math.round(py); if (!inImg(xx, yy)) return 0; const i = yy*w + xx; return Math.abs(gxA[i]*nx + gyA[i]*ny) / 4; };

  // a real sheet has a visible edge along its sides and, just inside, a plain margin
  // that is not darker than what lies outside. A paragraph or a table fails this.
  function validate(q){
    const cxm = (q[0].x+q[1].x+q[2].x+q[3].x) / 4, cym = (q[0].y+q[1].y+q[2].y+q[3].y) / 4;
    let minSup = 1, supSum = 0, inSum = 0, inN = 0, outSum = 0, outN = 0, jump = 0, jumpN = 0, minC = 255;
    for (let s = 0; s < 4; s++){
      const a = q[s], b = q[(s+1)%4], L = Math.hypot(b.x-a.x, b.y-a.y) || 1;
      let nx = -(b.y-a.y) / L, ny = (b.x-a.x) / L;
      const mx = (a.x+b.x)/2, my = (a.y+b.y)/2; if ((cxm-mx)*nx + (cym-my)*ny < 0){ nx = -nx; ny = -ny; }
      let hit = 0, tot = 0, prev = null, sIn = 0, sInN = 0, sOut = 0, sOutN = 0;
      for (let i = 0; i < 40; i++){
        const t = .06 + .88 * i / 39, px = a.x + (b.x-a.x)*t, py = a.y + (b.y-a.y)*t;
        if (inImg(px, py)){ tot++; let m = 0; for (let o = -2; o <= 2; o++) m = Math.max(m, eAt(px + nx*o, py + ny*o, nx, ny)); if (m > Te * .7) hit++; }
        const gi = gAt(px + nx*off, py + ny*off);
        if (gi !== null){ inSum += gi; inN++; sIn += gi; sInN++; if (prev !== null){ jump += Math.abs(gi - prev); jumpN++; } }
        prev = gi;
        const go = gAt(px - nx*off, py - ny*off); if (go !== null){ outSum += go; outN++; sOut += go; sOutN++; }
      }
      // per side: inside must not be darker than outside (a text line has dark ink inside, white paper outside)
      if (sInN && sOutN > 8) minC = Math.min(minC, sIn / sInN - sOut / sOutN);
      const sup = tot >= 10 ? hit / tot : 0;
      minSup = Math.min(minSup, sup); supSum += sup;
    }
    const inMean = inSum / (inN || 1), outMean = outN ? outSum / outN : inMean;
    return { sup: minSup, avg: supSum / 4, rough: jump / (jumpN || 1), contrast: inMean - outMean, minC: minC === 255 ? 0 : minC, outside: outN / 160 };
  }

  const cands = [];
  const consider = (q, kind) => {
    if (!q || q.some(p => !isFinite(p.x) || !isFinite(p.y))) return;
    if (q.some(p => p.x < -w*.04 || p.y < -h*.04 || p.x > w*1.04 || p.y > h*1.04)) return;
    q = orderQuad(q.map(p => ({ x: Math.max(0, Math.min(w, p.x)), y: Math.max(0, Math.min(h, p.y)) })));
    let area = 0; for (let i = 0; i < 4; i++){ const a = q[i], b = q[(i+1)%4]; area += a.x*b.y - b.x*a.y; } area = Math.abs(area) / 2;
    const qf = area / n; if (qf < .04 || qf > .985 || !anglesOk(q)) return;
    for (let i = 0; i < 4; i++){ if (cross(q[i], q[(i+1)%4], q[(i+2)%4]) <= 0) return; }   // convex, clockwise
    const v = validate(q);
    const score = Math.sqrt(qf) * v.avg ** 2 * (v.sup > .4 ? 1 : .4) * (v.rough < 6 ? 1 : v.rough < 10 ? .6 : .25) * (v.contrast > 4 ? 1 : v.contrast > -6 ? .6 : .2) * (v.minC > -8 ? 1 : .3);
    // a small sheet (receipt, card) is trusted only when its edges are clear all round
    const confident = qf > (v.sup >= .7 && v.avg >= .85 ? .04 : .2) && v.sup >= .55 && v.avg >= .72 && v.rough < 7 && v.contrast > 4 && v.minC > -4 && v.outside > .55;
    cands.push({ q, qf, v, score, confident, kind });
  };

  // ---- 1. straight lines (Hough): votes only from edge pixels that are local maxima,
  //         each pixel voting for lines that match its own edge direction
  const NT = 180, diag = Math.ceil(Math.hypot(w, h)), NR = diag * 2 + 1;
  const cosT = new Float32Array(NT), sinT = new Float32Array(NT);
  for (let t = 0; t < NT; t++){ cosT[t] = Math.cos(t * Math.PI / NT); sinT[t] = Math.sin(t * Math.PI / NT); }
  const acc = new Float32Array(NT * NR);
  for (let yy = 2; yy < h - 2; yy++) for (let xx = 2; xx < w - 2; xx++){
    const i = yy*w + xx, m = mag[i]; if (m < Te) continue;
    let ang = Math.atan2(gyA[i], gxA[i]); if (ang < 0) ang += Math.PI;
    const q4 = Math.round(ang / (Math.PI / 4)) % 4;
    const [dx, dy] = [[1,0],[1,1],[0,1],[-1,1]][q4];
    if (m < mag[i + dy*w + dx] || m < mag[i - dy*w - dx]) continue;
    const t0 = Math.round(ang / Math.PI * NT);
    for (let dt = -3; dt <= 3; dt++){
      const t = ((t0 + dt) % NT + NT) % NT, r = Math.round(xx * cosT[t] + yy * sinT[t]) + diag;
      acc[t * NR + r] += m;
    }
  }
  let accMax = 0; for (let i = 0; i < acc.length; i++) if (acc[i] > accMax) accMax = acc[i];
  const peaks = [];
  for (let t = 0; t < NT; t++) for (let r = 0; r < NR; r++){
    const v = acc[t * NR + r]; if (v < accMax * .04) continue;
    let isMax = true;
    for (let dt = -4; dt <= 4 && isMax; dt++){ const tt = t + dt; if (tt < 0 || tt >= NT) continue;
      for (let dr = -6; dr <= 6; dr++){ const rr = r + dr; if (rr < 0 || rr >= NR || (!dt && !dr)) continue;
        if (acc[tt * NR + rr] > v){ isMax = false; break; } } }
    if (isMax) peaks.push({ t, rho: r - diag, v });
  }
  peaks.sort((a, b) => b.v - a.v);
  const H = [], V = [];
  for (const p of peaks){
    const deg = p.t * 180 / NT;   // angle of the line's normal
    if (deg > 50 && deg < 130){ if (H.length < 10) H.push(p); }
    else if (deg < 40 || deg > 140){ if (V.length < 10) V.push(p); }
    if (H.length >= 10 && V.length >= 10) break;
  }
  const meet = (a, b) => {
    const c1 = cosT[a.t], s1 = sinT[a.t], c2 = cosT[b.t], s2 = sinT[b.t], det = c1*s2 - s1*c2;
    if (Math.abs(det) < 1e-6) return null;
    return { x: (a.rho*s2 - s1*b.rho) / det, y: (c1*b.rho - a.rho*c2) / det };
  };
  for (let a = 0; a < H.length; a++) for (let b = a + 1; b < H.length; b++)
    for (let cI = 0; cI < V.length; cI++) for (let dI = cI + 1; dI < V.length; dI++){
      const p = [meet(H[a], V[cI]), meet(H[a], V[dI]), meet(H[b], V[dI]), meet(H[b], V[cI])];
      if (p.every(Boolean)) consider(p, 'lines');
    }

  // ---- 2. regions (works when an edge is too faint for a straight line)
  const masks = [];
  for (const p of [.8, .88, .94]){ const T = Math.max(6, pct(p)), m = new Uint8Array(n); for (let i = 0; i < n; i++) m[i] = mag[i] > T ? 1 : 0; masks.push(dilate(m, w, h, 1)); }
  const t = otsu(g), bright = new Uint8Array(n), dark = new Uint8Array(n);
  for (let i = 0; i < n; i++){ bright[i] = g[i] > t ? 1 : 0; dark[i] = 1 - bright[i]; }
  for (const walls of [...masks, dark, bright]){
    const r = largestEnclosed(walls, w, h);
    if (!r.id || r.area / n < .04 || r.area / n > .97) continue;
    const pts = [];
    for (let yy = 0; yy < h; yy++){ let a = -1, b = -1;
      for (let xx = 0; xx < w; xx++) if (r.lab[yy*w+xx] === r.id){ if (a < 0) a = xx; b = xx; }
      if (a >= 0) pts.push({ x: a, y: yy }, { x: b + 1, y: yy }); }
    const mq = maxQuad(hull(pts)); if (!mq || mq.area / r.area < .78) continue;
    consider(mq.q, 'region');
  }

  if (self.__dbgOn) self.__dbg = cands.slice().sort((a, b) => b.score - a.score).slice(0, 6).map(c => ({ kind: c.kind, score: +c.score.toFixed(3), conf: c.confident, qf: +c.qf.toFixed(2), ...Object.fromEntries(Object.entries(c.v).map(([a, b]) => [a, +b.toFixed(2)])), q: c.q.map(p => [p.x|0, p.y|0]) }));
  if (!cands.length) return null;
  cands.sort((a, b) => b.score - a.score);
  const best = cands[0];
  if (best.score < .12) return null;
  return { corners: best.q.map(p => ({ x: p.x / k, y: p.y / k })), confident: best.confident };
}
const fullCorners = (c, m = 0) => [{x:c.width*m,y:c.height*m},{x:c.width*(1-m),y:c.height*m},{x:c.width*(1-m),y:c.height*(1-m)},{x:c.width*m,y:c.height*(1-m)}];

/* ---------- perspective warp ---------- */
function solve(A, b){
  const n = b.length;
  for (let i = 0; i < n; i++){
    let p = i; for (let r = i+1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
    for (let r = i+1; r < n; r++){ const f = A[r][i] / A[i][i]; for (let c = i; c < n; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; }
  }
  const x = new Array(n);
  for (let i = n-1; i >= 0; i--){ let s = b[i]; for (let c = i+1; c < n; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i]; }
  return x;
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
// true width/height of the sheet, undoing the camera's foreshortening
// (Zhang & He, "Whiteboard scanning and image enhancement"): assumes the lens centre is the photo centre
function trueRatio(q, iw, ih){
  const u0 = iw / 2, v0 = ih / 2;
  const P = p => [p.x - u0, p.y - v0, 1];
  const m1 = P(q[0]), m2 = P(q[1]), m3 = P(q[3]), m4 = P(q[2]);   // TL, TR, BL, BR
  const cr = (a, b) => [a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]];
  const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
  const k2 = dot(cr(m1, m4), m3) / dot(cr(m2, m4), m3), k3 = dot(cr(m1, m4), m2) / dot(cr(m3, m4), m2);
  const n2 = m2.map((v, i) => k2 * v - m1[i]), n3 = m3.map((v, i) => k3 * v - m1[i]);
  let r = null;
  if (Math.abs(n2[2]) > 1e-4 && Math.abs(n3[2]) > 1e-4){
    const f2 = -(n2[0]*n3[0] + n2[1]*n3[1]) / (n2[2]*n3[2]);
    if (f2 > 0 && Math.sqrt(f2) > Math.max(iw, ih) * .3 && Math.sqrt(f2) < Math.max(iw, ih) * 6)
      r = Math.sqrt((n2[0]**2/f2 + n2[1]**2/f2 + n2[2]**2) / (n3[0]**2/f2 + n3[1]**2/f2 + n3[2]**2));
  }
  if (!r || !isFinite(r)) r = Math.sqrt((n2[0]**2 + n2[1]**2) / (n3[0]**2 + n3[1]**2));
  return isFinite(r) && r > .2 && r < 5 ? r : null;
}
function warp(src, q){
  let W = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), H = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  const ratio = trueRatio(q, src.width, src.height);
  if (ratio){ const area = W * H; W = Math.sqrt(area * ratio); H = W / ratio; }
  const cap = 3000 / Math.max(W, H); if (cap < 1){ W *= cap; H *= cap; }
  W = Math.max(2, Math.round(W)); H = Math.max(2, Math.round(H));
  const dst = [[0,0],[W-1,0],[W-1,H-1],[0,H-1]], A = [], b = [];
  for (let i = 0; i < 4; i++){ const [u, v] = dst[i], { x, y } = q[i];
    A.push([u, v, 1, 0, 0, 0, -u*x, -v*x]); b.push(x);
    A.push([0, 0, 0, u, v, 1, -u*y, -v*y]); b.push(y); }
  const [a, bb, c, d, e, f, g, hh] = solve(A, b);
  const sw = src.width, sh = src.height;
  const sd = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
  const out = newCanvas(W, H), oc = out.getContext('2d'), od = oc.createImageData(W, H), o = od.data;
  for (let v = 0; v < H; v++){
    for (let u = 0; u < W; u++){
      const den = g*u + hh*v + 1;
      let x = (a*u + bb*v + c) / den, y = (d*u + e*v + f) / den;
      if (x < 0) x = 0; else if (x > sw - 1.001) x = sw - 1.001;
      if (y < 0) y = 0; else if (y > sh - 1.001) y = sh - 1.001;
      const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
      const i00 = (y0*sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw*4, i11 = i01 + 4, oi = (v*W + u) * 4;
      for (let ch = 0; ch < 3; ch++){
        const top = sd[i00+ch] + (sd[i10+ch] - sd[i00+ch]) * fx, bot = sd[i01+ch] + (sd[i11+ch] - sd[i01+ch]) * fx;
        o[oi+ch] = top + (bot - top) * fy;
      }
      o[oi+3] = 255;
    }
  }
  oc.putImageData(od, 0, 0);
  return out;
}
/* ---------- straightening ----------
   After the perspective fix the sheet can still be a little crooked (a corner placed a few
   pixels off). The tilt of the written lines tells the true angle: rows of a page line up
   sharply only when the text is level. Then a sheet close to A4 is set to exact A4 size. */
function textAngle(c){
  const s = Math.min(1, 700 / Math.max(c.width, c.height)), w = Math.round(c.width * s), h = Math.round(c.height * s);
  const t = newCanvas(w, h), x = t.getContext('2d', { willReadFrequently: true }); x.drawImage(c, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data;
  let g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = .299*d[i*4] + .587*d[i*4+1] + .114*d[i*4+2];
  const bg = boxBlur(g, w, h, Math.max(6, Math.round(Math.min(w, h) / 25)));
  // ink: clearly darker than its surroundings, away from the outer 4% where leftover table may sit
  const mx = Math.round(w * .04), my = Math.round(h * .04), xs = [], ys = [];
  for (let yy = my; yy < h - my; yy++) for (let xx = mx; xx < w - mx; xx++){ const i = yy*w + xx; if (g[i] < bg[i] - 25) { xs.push(xx - w/2); ys.push(yy - h/2); } }
  const N = xs.length; if (N < 400 || N > w * h * .35) return null;
  const R = Math.ceil(Math.hypot(w, h)) + 2;
  const sharp = (deg, vertical) => {
    const a = deg * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a), bins = new Float32Array(R * 2);
    for (let i = 0; i < N; i++){ const r = vertical ? xs[i]*cs + ys[i]*sn : ys[i]*cs - xs[i]*sn; bins[(r + R) | 0]++; }
    let s2 = 0; for (let i = 0; i < bins.length; i++) s2 += bins[i] * bins[i]; return s2;
  };
  let best = 0, bestA = 0;
  for (let a = -6; a <= 6.001; a += .5){ const v = sharp(a, false); if (v > best){ best = v; bestA = a; } }
  for (let a = bestA - .5; a <= bestA + .5001; a += .1){ const v = sharp(a, false); if (v > best){ best = v; bestA = a; } }
  let bestV = 0; for (let a = -6; a <= 6.001; a += .5) bestV = Math.max(bestV, sharp(a, true));
  return { angle: bestA, sideways: bestV > best * 1.6 };
}
/* ---------- page curl ----------
   A sheet that is bowed, lifted or folded makes the printed lines bend. Every run of print
   (a text line, or a piece of one in a column layout, a rule, a table border) is traced across
   the page. Long lines that cross the middle set the reference: each should be straight, so
   how far it strays from its own height at the middle is the local bend. Shorter pieces (a
   column of figures) are then fitted onto that and add their own detail. The bends are spread
   over a coarse grid (pull-push), which gives a smooth map of how much each spot moved up or
   down, and the page is resampled through that map to lay it flat. */
function dewarp(c){
  const s = Math.min(1, 1000 / c.width), w = Math.round(c.width * s), h = Math.round(c.height * s);
  const t = newCanvas(w, h), tx = t.getContext('2d', { willReadFrequently: true }); tx.drawImage(c, 0, 0, w, h);
  const d = tx.getImageData(0, 0, w, h).data, n = w * h;
  const g = new Float32Array(n); for (let i = 0; i < n; i++) g[i] = .299*d[i*4] + .587*d[i*4+1] + .114*d[i*4+2];
  const bg = boxBlur(g, w, h, 15);
  const ink = new Uint8Array(n); for (let i = 0; i < n; i++) ink[i] = g[i] < bg[i] - 28 ? 1 : 0;
  // smear ink sideways so the words of one line join into a single strip
  const R = Math.round(w * .012), sm = new Uint8Array(n);
  for (let y = 0; y < h; y++){ let last = -1e9;
    for (let x = 0; x < w; x++){ if (ink[y*w+x]) last = x; if (x - last <= R) sm[y*w+x] = 1; }
    last = 1e9; for (let x = w - 1; x >= 0; x--){ if (ink[y*w+x]) last = x; if (last - x <= R) sm[y*w+x] = 1; } }
  // trace each strip: its centre height in bands 1/48 of the page wide
  const NB = 48, lab = new Int32Array(n), st = new Int32Array(n), strips = [];
  let cur = 0;
  for (let i = 0; i < n; i++){
    if (!sm[i] || lab[i]) continue;
    cur++; let sp = 0, x0 = w, x1 = 0, y0 = h, y1 = 0; st[sp++] = i; lab[i] = cur; const pix = [];
    while (sp){ const p = st[--sp], x = p % w, y = (p / w) | 0; pix.push(p);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && sm[p-1] && !lab[p-1]){ lab[p-1] = cur; st[sp++] = p-1; }
      if (x < w-1 && sm[p+1] && !lab[p+1]){ lab[p+1] = cur; st[sp++] = p+1; }
      if (p >= w && sm[p-w] && !lab[p-w]){ lab[p-w] = cur; st[sp++] = p-w; }
      if (p < n-w && sm[p+w] && !lab[p+w]){ lab[p+w] = cur; st[sp++] = p+w; } }
    if (x1 - x0 < w * .1 || y1 - y0 < 2 || y1 - y0 > h * ((x1 - x0) > w * .5 ? .08 : .05)) continue;
    const sy = new Float64Array(NB), sn = new Int32Array(NB);
    for (const p of pix){ if (!ink[p]) continue; const b = Math.min(NB - 1, ((p % w) / w * NB) | 0); sy[b] += (p / w) | 0; sn[b]++; }
    const line = [];
    for (let b = 0; b < NB; b++) if (sn[b] >= 3) line.push({ x: (b + .5) / NB - .5, y: sy[b] / sn[b] / h - .5 });
    if (line.length < 4) continue;
    // printed lines are smooth; handwriting and stamps wobble. Keep strips that follow their own
    // gentle curve (a cubic, or a straight line for short ones) within a pixel or two
    const deg = line.length >= 8 ? 3 : 1, K = deg + 1, M = Array.from({ length: K }, () => new Array(K).fill(0)), V = new Array(K).fill(0);
    for (const p of line){ for (let a = 0; a < K; a++){ V[a] += p.x ** a * p.y; for (let b = 0; b < K; b++) M[a][b] += p.x ** (a + b); } }
    for (let a = 0; a < K; a++) M[a][a] += 1e-9;
    const cf = solve(M, V), at = x => cf.reduce((acc, k, i) => acc + k * x ** i, 0);
    const wob = Math.sqrt(line.reduce((a, p) => a + (p.y - at(p.x)) ** 2, 0) / line.length);
    // long runs (rules, full lines) carry the most information and are allowed a little more
    if (wob * h > ((x1 - x0) > w * .5 ? 3.5 : 2.2)) continue;
    strips.push({ line, at, minX: line[0].x, maxX: line[line.length - 1].x });
  }
  if (strips.length < 6) return c;
  // The map is found by alternating two easy steps: (1) with the current map, each strip's flat
  // height is the average of its points minus the map; (2) with those heights, what is left
  // over at each point is the map, averaged per grid cell and filled in smoothly. The middle
  // column of the page is held at zero so the page does not slide as a whole.
  const GW = 32, GH = 44;
  const at2 = (F, x, y) => { const fx = Math.max(0, Math.min(GW - 1.001, (x + .5) * (GW - 1))), fy = Math.max(0, Math.min(GH - 1.001, (y + .5) * (GH - 1)));
    const x0 = fx | 0, y0 = fy | 0, tx2 = fx - x0, ty2 = fy - y0, i = y0 * GW + x0;
    return (F[i] * (1 - tx2) + F[i+1] * tx2) * (1 - ty2) + (F[i+GW] * (1 - tx2) + F[i+GW+1] * tx2) * ty2; };
  const cell = (x, y) => Math.max(0, Math.min(GH - 1, Math.round((y + .5) * (GH - 1)))) * GW + Math.max(0, Math.min(GW - 1, Math.round((x + .5) * (GW - 1))));
  let F = new Float32Array(GW * GH);
  const heights = () => strips.map(st => st.line.reduce((a, p) => a + p.y - at2(F, p.x, p.y), 0) / st.line.length);
  for (let it = 0; it < 12; it++){
    const Y = heights(), sum = new Float32Array(GW * GH), num = new Float32Array(GW * GH);
    strips.forEach((st, k) => { for (const p of st.line){ const q = cell(p.x, p.y); sum[q] += p.y - Y[k]; num[q] += 1; } });
    const v = new Float32Array(GW * GH), known = new Uint8Array(GW * GH);
    for (let q = 0; q < v.length; q++) if (num[q]){ v[q] = sum[q] / num[q]; known[q] = 1; }
    const G = boxBlur(pullPush(v, known, GW, GH), GW, GH, 1);
    // hold the middle column at zero
    for (let r = 0; r < GH; r++){ const m = (G[r*GW + (GW >> 1) - 1] + G[r*GW + (GW >> 1)]) / 2; for (let k = 0; k < GW; k++) G[r*GW + k] -= m; }
    F = G;
  }
  // straight before, straight after? residual of each strip around a straight horizontal line
  const Y = heights();
  let before = 0, after = 0, cnt = 0;
  strips.forEach((st, k) => { const m = st.line.reduce((a, p) => a + p.y, 0) / st.line.length;
    for (const p of st.line){ before += (p.y - m) ** 2; after += (p.y - Y[k] - at2(F, p.x, p.y)) ** 2; cnt++; } });
  before = Math.sqrt(before / cnt); after = Math.sqrt(after / cnt);
  let maxD = 0; for (let q = 0; q < F.length; q++) maxD = Math.max(maxD, Math.abs(F[q]));
  if (self.__dbgOn) self.__dewarpInfo = { strips: strips.length, before: +(before * c.height).toFixed(1), after: +(after * c.height).toFixed(1), maxD: +(maxD * c.height).toFixed(1) };
  if (before < .0013 || after > before * .5 || maxD > .06) return c;
  // resample at full size through the map
  const W = c.width, H = c.height, src = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  const out = newCanvas(W, H), oc = out.getContext('2d'), od = oc.createImageData(W, H), o = od.data;
  for (let y = 0; y < H; y++){
    const yn = y / H - .5;
    for (let x = 0; x < W; x++){
      const sy = y + at2(F, x / W - .5, yn) * H, oi = (y * W + x) * 4;
      if (sy < 0 || sy > H - 1.001){ o[oi] = o[oi+1] = o[oi+2] = 255; o[oi+3] = 255; continue; }
      const y0 = sy | 0, fy = sy - y0, i0 = (y0 * W + x) * 4, i1 = i0 + W * 4;
      o[oi] = src[i0] + (src[i1] - src[i0]) * fy; o[oi+1] = src[i0+1] + (src[i1+1] - src[i0+1]) * fy; o[oi+2] = src[i0+2] + (src[i1+2] - src[i0+2]) * fy; o[oi+3] = 255;
    }
  }
  oc.putImageData(od, 0, 0);
  return out;
}
function straighten(c, align = true){
  if (!align) return c;
  const r = textAngle(c);
  // only a landscape crop can be a portrait page lying on its side; a tall strip (a receipt)
  // is never turned, whatever its columns of figures suggest
  const turn = r && r.sideways && c.width > c.height * 1.15;
  if (turn) c = rotate(c, 1);
  const r2 = turn ? textAngle(c) : r;
  if (r2 && Math.abs(r2.angle) >= .15 && Math.abs(r2.angle) <= 5.9){
    const o = newCanvas(c.width, c.height), x = o.getContext('2d');
    // fill with the paper's own tone so the corners don't show
    const p = c.getContext('2d').getImageData(Math.round(c.width / 2), 2, 1, 1).data;
    x.fillStyle = `rgb(${p[0]},${p[1]},${p[2]})`; x.fillRect(0, 0, o.width, o.height);
    x.translate(o.width / 2, o.height / 2); x.rotate(-r2.angle * Math.PI / 180);
    x.imageSmoothingQuality = 'high'; x.drawImage(c, -c.width / 2, -c.height / 2);
    c = o;
  }
  c = dewarp(c);
  const ratio = Math.min(c.width, c.height) / Math.max(c.width, c.height), A4 = 210 / 297;
  if (Math.abs(ratio / A4 - 1) < .16){
    const land = c.width > c.height, o = land ? newCanvas(2970, 2100) : newCanvas(2100, 2970), x = o.getContext('2d');
    x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, o.width, o.height); c = o;
  }
  return c;
}
const flatten = (src, corners, align = true) => straighten(warp(src, corners), align);
function rotate(c, r){
  r = ((r % 4) + 4) % 4; if (!r) return c;
  const out = r % 2 ? newCanvas(c.height, c.width) : newCanvas(c.width, c.height), x = out.getContext('2d');
  x.translate(out.width / 2, out.height / 2); x.rotate(r * Math.PI / 2); x.drawImage(c, -c.width / 2, -c.height / 2);
  return out;
}

/* ---------- automatic whitening ----------
   Per color channel: estimate the paper's own light (max filter wipes out the ink,
   blur smooths it), then divide by it. Shadows and yellowed paper become white,
   ink and stamps keep their color. Levels + gamma then deepen the ink. */
function maxFilter(a, w, h, r){
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){ let m = 0;
    const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
    for (let xx = x0; xx <= x1; xx++){ const v = a[y*w+xx]; if (v > m) m = v; } t[y*w+x] = m; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){ let m = 0;
    const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
    for (let yy = y0; yy <= y1; yy++){ const v = t[yy*w+x]; if (v > m) m = v; } o[y*w+x] = m; }
  return o;
}
function minFilter(a, w, h, r){
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){ let m = 1e9;
    const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
    for (let xx = x0; xx <= x1; xx++){ const v = a[y*w+xx]; if (v < m) m = v; } t[y*w+x] = m; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){ let m = 1e9;
    const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
    for (let yy = y0; yy <= y1; yy++){ const v = t[yy*w+x]; if (v < m) m = v; } o[y*w+x] = m; }
  return o;
}
// fills the unknown cells of a grid from the known ones around them (pull-push): known cells
// are averaged into coarser grids, then the coarse answer flows back into the holes
function pullPush(val, known, w, h){
  const lv = [{ A: Float32Array.from(val, (v, i) => known[i] ? v : 0), Q: Float32Array.from(known), w, h }];
  while (lv[lv.length-1].w > 2 || lv[lv.length-1].h > 2){
    const P = lv[lv.length-1], nw = Math.ceil(P.w / 2), nh = Math.ceil(P.h / 2), A = new Float32Array(nw*nh), Q = new Float32Array(nw*nh);
    for (let y = 0; y < P.h; y++) for (let x = 0; x < P.w; x++){ const i = y*P.w + x, k = (y >> 1)*nw + (x >> 1); A[k] += P.A[i] * P.Q[i]; Q[k] += P.Q[i]; }
    for (let k = 0; k < A.length; k++){ A[k] = Q[k] > 0 ? A[k] / Q[k] : 0; Q[k] = Math.min(1, Q[k]); }
    lv.push({ A, Q, w: nw, h: nh });
  }
  let F = lv[lv.length-1].A;
  for (let l = lv.length - 2; l >= 0; l--){
    const L = lv[l], C = lv[l+1], out = new Float32Array(L.w * L.h);
    for (let y = 0; y < L.h; y++){ const cy = Math.min(C.h - 1, Math.max(0, (y - .5) / 2)), y0 = Math.min(C.h - 1, cy | 0), y1 = Math.min(C.h - 1, y0 + 1), ty = cy - y0;
      for (let x = 0; x < L.w; x++){ const cx = Math.min(C.w - 1, Math.max(0, (x - .5) / 2)), x0 = Math.min(C.w - 1, cx | 0), x1 = Math.min(C.w - 1, x0 + 1), tx = cx - x0;
        const cv = (F[y0*C.w+x0] * (1-tx) + F[y0*C.w+x1] * tx) * (1-ty) + (F[y1*C.w+x0] * (1-tx) + F[y1*C.w+x1] * tx) * ty;
        const i = y*L.w + x; out[i] = L.Q[i] * L.A[i] + (1 - L.Q[i]) * cv; } }
    F = out;
  }
  return F;
}
// The light falling on the paper, per colour channel, on a coarse grid.
// 1. block maximum: thin strokes vanish, the paper's own light remains
// 2. morphological closing (max then min filter): wipes out bolder text and lines but, unlike a
//    plain max filter, keeps the outline of a shadow exactly where it is, so no grey band forms
//    along a shadow's edge
// 3. what is still very dark after that (logos, photos, filled boxes) is content, not light:
//    those cells are filled in from the paper around them
function paperLight(d, w, h){
  const f = Math.max(1, Math.round(Math.max(w, h) / 600)), sw = Math.ceil(w / f), sh = Math.ceil(h / f), n = sw * sh;
  const chs = [0, 1, 2].map(() => new Float32Array(n));
  for (let y = 0; y < h; y++){ const row = ((y / f) | 0) * sw;
    for (let x = 0; x < w; x++){ const si = row + ((x / f) | 0), p = (y*w + x) * 4;
      for (let c = 0; c < 3; c++){ const v = d[p+c]; if (v > chs[c][si]) chs[c][si] = v; } } }
  const r = Math.max(3, Math.round(Math.min(sw, sh) / 70));
  const closed = chs.map(a => minFilter(maxFilter(a, sw, sh, r), sw, sh, r));
  const L = new Float32Array(n); for (let i = 0; i < n; i++) L[i] = closed[0][i]*.299 + closed[1][i]*.587 + closed[2][i]*.114;
  const sorted = Float32Array.from(L).sort(), ref = sorted[Math.floor(n * .9)] || 255;
  // content test: much darker than the paper, or a strong colour (a logo) that paper light never has
  const known = new Uint8Array(n);
  for (let i = 0; i < n; i++){
    const mx = Math.max(closed[0][i], closed[1][i], closed[2][i]), mn = Math.min(closed[0][i], closed[1][i], closed[2][i]);
    known[i] = L[i] > ref * .3 && (mx - mn) < Math.max(40, mx * .35) ? 1 : 0;
  }
  const bgs = closed.map(a => { const filled = pullPush(a, known, sw, sh); return boxBlur(boxBlur(filled, sw, sh, 1), sw, sh, 1); });
  return { bgs, f, sw, sh };
}
function whiten(c, strong){
  const w = c.width, h = c.height, out = newCanvas(w, h), ox = out.getContext('2d');
  ox.drawImage(c, 0, 0);
  const id = ox.getImageData(0, 0, w, h), d = id.data;
  const { bgs, f, sw, sh } = paperLight(d, w, h);
  for (let y = 0; y < h; y++){
    const fy = Math.min(sh - 1.001, Math.max(0, (y + .5) / f - .5)), y0 = fy | 0, ty = fy - y0;
    for (let x = 0; x < w; x++){
      const fx = Math.min(sw - 1.001, Math.max(0, (x + .5) / f - .5)), x0 = fx | 0, tx = fx - x0;
      const i0 = y0*sw + x0, p = (y*w + x) * 4;
      for (let ch = 0; ch < 3; ch++){
        const B = bgs[ch], top = B[i0] + (B[i0+1] - B[i0]) * tx, bot = B[i0+sw] + (B[i0+sw+1] - B[i0+sw]) * tx;
        const bg = Math.max(30, top + (bot - top) * ty);
        d[p+ch] = d[p+ch] * 255 / bg;
      }
    }
  }
  // black point from the darkest ~1.5% of pixels, then a gamma that deepens ink but leaves paper white
  const hist = new Array(256).fill(0), n = w * h;
  for (let i = 0; i < n; i++) hist[(d[i*4] + d[i*4+1] + d[i*4+2]) / 3 | 0]++;
  let bp = 0, acc = 0; for (; bp < 255; bp++){ acc += hist[bp]; if (acc > n * .015) break; }
  bp = Math.min(bp, 110);
  // faint print (thermal receipts, worn copies): when even the ink sits in light grey, the black
  // point moves up to it so the print turns dark, and the show-through cleanup below is skipped
  // because it would erase that same pale ink
  let faint = false;
  { const ink = new Uint32Array(256); let inkN = 0;
    for (let i = 0; i < n; i++){ const m = (d[i*4] + d[i*4+1] + d[i*4+2]) / 3 | 0; if (m < 225){ ink[m]++; inkN++; } }
    if (inkN > n * .002){
      const q = f => { let a = 0; for (let v = 0; v < 256; v++){ a += ink[v]; if (a >= inkN * f) return v; } return 255; };
      const ink10 = q(.1), inkMed = q(.5);
      if (inkMed > 125){ faint = true; bp = Math.max(bp, Math.min(ink10, inkMed - 25)); }
    } }
  // two tone curves: grey pixels get a white point below 255, so paper grain and leftovers of
  // light turn clean white; coloured pixels (stamps, pen, logos) keep a gentler curve so pale
  // ink does not fade away
  const lut = new Uint8ClampedArray(256), lutC = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++){
    const t = Math.min(1, Math.max(0, (v - bp) / (236 - bp))), tc = Math.min(1, Math.max(0, (v - bp) / (252 - bp)));
    // faint print: whiter white point kept further from the ink and a curve that darkens the
    // middle tones, so thin pale strokes stay whole instead of breaking up
    const tf = Math.min(1, Math.max(0, (v - bp) / (250 - bp)));
    lut[v] = faint ? 255 * Math.pow(tf, .7) : 255 * Math.pow(t, 1.3); lutC[v] = 255 * Math.pow(tc, 1.15);
  }
  for (let i = 0; i < n; i++){
    const p = i * 4, sat0 = Math.max(d[p], d[p+1], d[p+2]) - Math.min(d[p], d[p+1], d[p+2]), k = Math.min(1, Math.max(0, (sat0 - 18) / 30));
    let r0 = lut[d[p]] * (1 - k) + lutC[d[p]] * k, g0 = lut[d[p+1]] * (1 - k) + lutC[d[p+1]] * k, b0 = lut[d[p+2]] * (1 - k) + lutC[d[p+2]] * k;
    const m = (r0 + g0 + b0) / 3;
    if (m > 238 && k < .5){ d[p] = d[p+1] = d[p+2] = 255; continue; }
    // show-through from the back of the sheet: pale and colourless, so it fades to paper;
    // black ink, blue pen and stamps (saturated) are left alone
    if (strong && !faint && m > 165){ const sat = Math.max(r0, g0, b0) - Math.min(r0, g0, b0);
      if (sat < 28){ const t = Math.min(1, (m - 165) / 40); r0 += (255 - r0) * t; g0 += (255 - g0) * t; b0 += (255 - b0) * t; } }
    d[p] = m + (r0 - m) * 1.25; d[p+1] = m + (g0 - m) * 1.25; d[p+2] = m + (b0 - m) * 1.25;
  }
  ox.putImageData(id, 0, 0);
  return out;
}
// Margins: a strip of table, a shadow or the edge of the sheet underneath often survives the
// crop. Each side is checked in short segments; where the outer few percent hold a band that
// runs along the side (many dark pixels in a column), that band is painted white.
function cleanEdges(c){
  const w = c.width, h = c.height, x = c.getContext('2d'), id = x.getImageData(0, 0, w, h), d = id.data;
  // first, any non-white blot that starts at the page edge and stays in the margin zone
  // (table, the stack underneath, a finger) is followed inward and wiped
  { const n = w * h, seen = new Uint8Array(n), st = new Int32Array(n); let sp = 0;
    const mx = w * .1, my = h * .08;
    const ok = p => { const xx = p % w, yy = (p / w) | 0; if (xx > mx && xx < w - mx && yy > my && yy < h - my) return false;
      const i = p * 4; return d[i]*.299 + d[i+1]*.587 + d[i+2]*.114 < 225; };
    const push = p => { if (!seen[p] && ok(p)){ seen[p] = 1; st[sp++] = p; } };
    for (let xx = 0; xx < w; xx++){ push(xx); push((h-1)*w + xx); }
    for (let yy = 0; yy < h; yy++){ push(yy*w); push(yy*w + w-1); }
    while (sp){ const p = st[--sp], xx = p % w; const i = p * 4; d[i] = d[i+1] = d[i+2] = 255;
      if (xx > 0) push(p-1); if (xx < w-1) push(p+1); if (p >= w) push(p-w); if (p < n-w) push(p+w); } }
  const dark = i => d[i]*.299 + d[i+1]*.587 + d[i+2]*.114 < 232;   // anything not paper-white
  const white = (x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) for (let xx = x0; xx < x1; xx++){ const i = (y*w + xx) * 4; d[i] = d[i+1] = d[i+2] = 255; } };
  const SEG = 10, dx = Math.round(w * .05), dy = Math.round(h * .04);
  for (let s = 0; s < SEG; s++){
    const y0 = Math.floor(h * s / SEG), y1 = Math.floor(h * (s + 1) / SEG), x0 = Math.floor(w * s / SEG), x1 = Math.floor(w * (s + 1) / SEG);
    for (const side of [0, 1]){
      let cut = -1;
      for (let k = 0; k < dx; k++){ const xx = side ? w - 1 - k : k; let n = 0, t = 0;
        for (let y = y0; y < y1; y += 2){ t++; if (dark((y*w + xx) * 4)) n++; } if (n / t > .35) cut = k; }
      if (cut >= 0){ const wd = Math.min(dx, cut + 3); side ? white(w - wd, y0, w, y1) : white(0, y0, wd, y1); }
      cut = -1;
      for (let k = 0; k < dy; k++){ const yy = side ? h - 1 - k : k; let n = 0, t = 0;
        for (let xx = x0; xx < x1; xx += 2){ t++; if (dark((yy*w + xx) * 4)) n++; } if (n / t > .35) cut = k; }
      if (cut >= 0){ const hd = Math.min(dy, cut + 3); side ? white(x0, h - hd, x1, h) : white(x0, 0, x1, hd); }
    }
  }
  x.putImageData(id, 0, 0);
}
// unsharp mask on brightness: crisper letter edges, colours untouched
function sharpen(c, amount){
  const w = c.width, h = c.height, x = c.getContext('2d'), id = x.getImageData(0, 0, w, h), d = id.data, n = w * h;
  const L = new Float32Array(n); for (let i = 0; i < n; i++) L[i] = d[i*4]*.299 + d[i*4+1]*.587 + d[i*4+2]*.114;
  const B = boxBlur(L, w, h, 1);
  for (let i = 0; i < n; i++){ const k = (L[i] - B[i]) * amount; if (k > -1 && k < 1) continue; const p = i * 4; d[p] += k; d[p+1] += k; d[p+2] += k; }
  x.putImageData(id, 0, 0);
}
// Does the page carry any real colour (logo, stamp, pen)? Counted on a reduced copy: pixels of
// mid brightness whose chroma stands clearly out. Below a tiny share the page is treated as
// black-and-white print, and shown in neutral grey so colour casts from shadows disappear.
function hasColour(c){
  const s = Math.min(1, 900 / Math.max(c.width, c.height)), w = Math.round(c.width * s), h = Math.round(c.height * s);
  const t = newCanvas(w, h), x = t.getContext('2d', { willReadFrequently: true }); x.drawImage(c, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data; let n = 0;
  for (let i = 0; i < d.length; i += 4){
    const r = d[i], g = d[i+1], b = d[i+2], y = .299*r + .587*g + .114*b;
    if (y < 35 || y > 215) continue;
    const cb = -.169*r - .331*g + .5*b, cr = .5*r - .419*g - .081*b;
    if (cb * cb + cr * cr > 15 * 15) n++;
  }
  return n / (w * h) > .0004;
}
// Sharpness of the photo (variance of the Laplacian on a reduced copy): low values mean a
// shaken or out-of-focus shot
function sharpness(c){
  const s = Math.min(1, 1000 / Math.max(c.width, c.height)), w = Math.round(c.width * s), h = Math.round(c.height * s);
  const t = newCanvas(w, h), x = t.getContext('2d', { willReadFrequently: true }); x.drawImage(c, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = .299*d[i*4] + .587*d[i*4+1] + .114*d[i*4+2];
  // strongest edges relative to the page's own contrast, so faint or nearly blank pages are not
  // mistaken for blur; returns null when there is too little print to judge
  const hist = new Uint32Array(256); for (let i = 0; i < w * h; i++) hist[Math.min(255, g[i] | 0)]++;
  const pct = q => { let a = 0; for (let v = 0; v < 256; v++){ a += hist[v]; if (a >= w * h * q) return v; } return 255; };
  const contrast = pct(.995) - pct(.01);
  if (contrast < 70) return null;
  const lap = [];
  for (let y = 1; y < h - 1; y += 1) for (let xx = 1; xx < w - 1; xx++){ const i = y*w + xx; lap.push(Math.abs(4*g[i] - g[i-1] - g[i+1] - g[i-w] - g[i+w])); }
  lap.sort((a, b) => a - b);
  return lap[Math.floor(lap.length * .998)] / contrast;
}
// Black and white in the way archive scanners do it: Sauvola's local threshold on the
// already flattened page (threshold = local mean * (1 + k * (local deviation / 128 - 1))),
// then isolated specks of noise smaller than a printed dot are removed.
function toBlackWhite(d, L, w, h){
  const n = w * h, f = 2, sw = Math.ceil(w / f), sh = Math.ceil(h / f);
  const a = new Float32Array(sw * sh), a2 = new Float32Array(sw * sh), cnt = new Float32Array(sw * sh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){ const k = ((y / f) | 0) * sw + ((x / f) | 0), v = L[y*w+x]; a[k] += v; a2[k] += v * v; cnt[k]++; }
  for (let k = 0; k < a.length; k++){ a[k] /= cnt[k]; a2[k] /= cnt[k]; }
  const r = Math.max(8, Math.round(Math.max(sw, sh) / 20));
  const m = boxBlur(a, sw, sh, r), m2 = boxBlur(a2, sw, sh, r);
  const ink = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){
    const k = ((y / f) | 0) * sw + ((x / f) | 0), mean = m[k], sd = Math.sqrt(Math.max(0, m2[k] - mean * mean));
    const t = mean * (1 + .25 * (sd / 128 - 1)), i = y*w + x;
    ink[i] = L[i] < t ? 1 : 0;
  }
  // despeckle: black specks smaller than a full stop at this resolution
  const minArea = Math.max(2, Math.round(12 * (Math.max(w, h) / 3508) ** 2));
  const seen = new Uint8Array(n), st = new Int32Array(n), small = [];
  for (let i = 0; i < n; i++){
    if (!ink[i] || seen[i]) continue;
    let sp = 0, area = 0; st[sp++] = i; seen[i] = 1; small.length = 0;
    while (sp){ const p = st[--sp], x = p % w; area++; if (area <= minArea) small.push(p);
      const nb = [x > 0 ? p-1 : -1, x < w-1 ? p+1 : -1, p >= w ? p-w : -1, p < n-w ? p+w : -1, p >= w && x > 0 ? p-w-1 : -1, p >= w && x < w-1 ? p-w+1 : -1, p < n-w && x > 0 ? p+w-1 : -1, p < n-w && x < w-1 ? p+w+1 : -1];
      for (const q of nb) if (q >= 0 && ink[q] && !seen[q]){ seen[q] = 1; st[sp++] = q; } }
    if (area <= minArea) for (const p of small) ink[p] = 0;
  }
  for (let i = 0; i < n; i++){ const v = ink[i] ? 0 : 255; d[i*4] = d[i*4+1] = d[i*4+2] = v; }
}
function filter(c, f){
  if (f === 'orig'){ const o = newCanvas(c.width, c.height); o.getContext('2d').drawImage(c, 0, 0); return o; }
  const out = whiten(c, f !== 'cinza');
  cleanEdges(out); sharpen(out, .55);
  { // a thin white frame wipes slivers of table or of the sheets underneath left at the very edge
    const bw = Math.max(2, Math.round(Math.min(out.width, out.height) * .008)), x = out.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, out.width, bw); x.fillRect(0, out.height - bw, out.width, bw); x.fillRect(0, 0, bw, out.height); x.fillRect(out.width - bw, 0, bw, out.height); }
  if (f === 'auto' && hasColour(out)) return out;
  const w = out.width, h = out.height, ox = out.getContext('2d'), id = ox.getImageData(0, 0, w, h), d = id.data, n = w * h;
  const L = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) L[i] = .299*d[i*4] + .587*d[i*4+1] + .114*d[i*4+2];
  if (f === 'pb') toBlackWhite(d, L, w, h);
  else for (let i = 0; i < n; i++) d[i*4] = d[i*4+1] = d[i*4+2] = L[i];   // grey (and colourless 'auto' pages)
  ox.putImageData(id, 0, 0);
  return out;
}

return { newCanvas, detectCorners, fullCorners, warp, flatten, straighten, dewarp, rotate, filter, whiten, sharpness, hasColour, boxBlur };
})();
