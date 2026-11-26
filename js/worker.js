// Background worker: runs the image engine off the screen's thread, so the app never freezes
// while a photo is detected, flattened or cleaned. Pages travel as ImageBitmaps.
'use strict';
importScripts('engine.js');
const flat = new Map();   // flattened pages kept here between filter requests, by key
const toCanvas = bm => { const c = Engine.newCanvas(bm.width, bm.height); c.getContext('2d').drawImage(bm, 0, 0); bm.close(); return c; };
self.onmessage = e => {
  const { id, op, a } = e.data;
  try {
    if (op === 'detect') return postMessage({ id, res: Engine.detectCorners(toCanvas(a.bitmap), a.size) });
    if (op === 'flatten'){
      const w = Engine.flatten(toCanvas(a.bitmap), a.corners, a.align);
      flat.set(a.key, w);
      return postMessage({ id, res: { w: w.width, h: w.height, sharp: Engine.sharpness(w) } });
    }
    if (op === 'filter'){
      const w = flat.get(a.key); if (!w) throw new Error('página não encontrada');
      const bm = Engine.filter(Engine.rotate(w, a.rot), a.filter).transferToImageBitmap();
      return postMessage({ id, res: bm }, [bm]);
    }
    if (op === 'drop'){ flat.delete(a.key); return postMessage({ id, res: true }); }
    if (op === 'ping') return postMessage({ id, res: true });
    throw new Error('operação desconhecida: ' + op);
  } catch (err) { postMessage({ id, err: String(err && err.message || err) }); }
};
