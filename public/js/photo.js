// A photo to develop, shared by the editor and the library's batch import/export: opening it (a JPEG as the browser
// decodes it, a RAW file from its sensor data), the developer (a worker, else this thread) and the whole photo
// developed at a size, a strip at a time.
import {
  RAW_BASELINE, developImg, fromImageData, parsePPM, cropU16, shrinkImg, reach, headroomOf, resolve, drawFitted,
} from './develop.js';

/**
 * The develop worker (develop-worker.js): pictures sent once under a key (`set`), then only settings (`develop`).
 * Without workers it develops here, the same way.
 */
export function makeDeveloper() {
  let w = null;
  try { w = new Worker(new URL('./develop-worker.js', import.meta.url), { type: 'module' }); } catch { w = null; }
  const waiting = new Map();
  let next = 1;
  const local = new Map();
  if (w) {
    w.onmessage = ({ data }) => {
      const p = waiting.get(data.id);
      waiting.delete(data.id);
      if (p) data.error ? p.reject(new Error(data.error)) : p.resolve(data);
    };
    w.onerror = () => { for (const p of waiting.values()) p.reject(new Error('The developer stopped.')); waiting.clear(); };
  }
  return {
    set(key, img) {
      if (w) w.postMessage({ op: 'set', key, img: { width: img.width, height: img.height, data: img.data } });
      else local.set(key, { img, cache: {} });
    },
    drop(key) {
      if (w) w.postMessage({ op: 'drop', key });
      else local.delete(key);
    },
    develop(key, s, opts, histogram) {
      if (!w) {
        const p = local.get(key);
        const hist = histogram ? [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)] : null;
        const bytes = developImg(p.img, s, { ...opts, histogram: hist, cache: p.cache });
        return Promise.resolve({ bytes, histogram: hist, width: p.img.width, height: p.img.height });
      }
      const id = next++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        w.postMessage({ op: 'develop', id, key, settings: s, opts, histogram });
      });
    },
    stop() { w?.terminate(); },
  };
}

/**
 * Opens a photo: `image` = its picture's URL (/image), `raw` = its sensor data's URL (/raw) when it's a RAW file
 * there's a decoder for. onStatus(text | null) says what takes a while.
 * @returns {{width, height, raw: boolean, fitted(side): Img, region(x, y, w, h, scale): Promise<Img>}}
 */
export async function openPhoto({ image, raw = '', onStatus = () => {} }) {
  return raw ? openRaw(raw, onStatus) : openJpeg(image);
}

async function openJpeg(url) {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  try {
    await img.decode();
  } catch {
    throw new Error('This photo couldn\'t be opened.');
  }
  return {
    width: img.naturalWidth, height: img.naturalHeight, raw: false,
    fitted: (side) => {
      const c = drawFitted(img, side);
      return fromImageData(c.getContext('2d').getImageData(0, 0, c.width, c.height));
    },
    // A part of the photo (in its pixels, fractions allowed) as an Img, `scale` of its size.
    region: async (x, y, w, h, scale = 1) => {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * scale));
      c.height = Math.max(1, Math.round(h * scale));
      const ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, x, y, w, h, 0, 0, c.width, c.height);
      return fromImageData(ctx.getImageData(0, 0, c.width, c.height));
    },
  };
}

async function fetchPPM(url, size) {
  const r = await fetch(url + '&size=' + size);
  if (!r.ok) {
    const text = await r.text();
    let message = text;
    try { message = JSON.parse(text).error || text; } catch { /* plain text */ }
    throw new Error(message || 'The RAW file couldn\'t be decoded.');
  }
  return parsePPM(await r.arrayBuffer());
}

async function openRaw(url, onStatus) {
  onStatus('Developing the RAW file…');
  const half = await fetchPPM(url, 'half');
  onStatus(null);
  let full = null;
  let loadingFull = null;
  const getFull = () => {
    loadingFull ??= (async () => {
      onStatus('Loading the full-size RAW…');
      try { full = await fetchPPM(url, 'full'); } finally { onStatus(null); }
      // Twice the half-size decode is the size to a pixel or two: from now on, the real one.
      p.width = full.width;
      p.height = full.height;
      return full;
    })();
    return loadingFull;
  };
  const p = {
    width: half.width * 2, height: half.height * 2, raw: true,
    fitted: (side) => {
      const k = Math.max(1, Math.floor(Math.max(half.width, half.height) / side));
      return shrinkImg(cropU16(half, 0, 0, half.width, half.height, k), side);
    },
    region: async (x, y, w, h, scale = 1) => {
      // Up to 50% the half-size decode has every pixel needed; past it, the full one.
      const fromHalf = scale <= 0.5 && !full;
      const src = fromHalf ? half : await getFull();
      const f = fromHalf ? 0.5 : 1;
      const sx = Math.max(0, Math.min(Math.round(x * f), src.width - 1));
      const sy = Math.max(0, Math.min(Math.round(y * f), src.height - 1));
      const sw = Math.max(1, Math.min(Math.round(w * f), src.width - sx));
      const sh = Math.max(1, Math.min(Math.round(h * f), src.height - sy));
      const k = Math.max(1, Math.floor(f / scale));
      const part = cropU16(src, sx, sy, sw, sh, k);
      return shrinkImg(part, Math.max(1, Math.round(Math.max(w, h) * scale)));
    },
  };
  return p;
}

/**
 * The whole photo, `scale` of its size (0 < scale ≤ 1), through the same develop step, a strip at a time (a 24 MP
 * photo in floats at once would be several hundred MB), each strip with enough rows around it for the blurs to
 * match across the seams. `preview` = an Img of the whole photo (for the highlights' headroom; made when missing).
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function developWhole(photo, settings, developer, { scale = 1, shotAperture = 0, preview = null, key = 'export', onProgress = () => {} } = {}) {
  if (photo.raw && scale > 0.5) await photo.region(0, 0, 1, 1, 1);   // the full-size RAW, for its exact size
  const baseline = photo.raw ? RAW_BASELINE : 0;
  const W = photo.width, H = photo.height;
  const OW = Math.max(1, Math.round(W * scale)), OH = Math.max(1, Math.round(H * scale));
  const s = settings;
  // reach() is in the original's pixels; the strips are in the output's.
  const m = Math.ceil(reach(s, W, H, shotAperture) * scale) + 2;
  const headroom = resolve(s).highlights < 0 ? headroomOf(preview ?? photo.fitted(1024), s, baseline) : undefined;
  const out = document.createElement('canvas');
  out.width = OW;
  out.height = OH;
  const ctx = out.getContext('2d');
  const rows = Math.max(64, Math.floor(4e6 / OW));
  try {
    for (let y = 0; y < OH; y += rows) {
      const h = Math.min(rows, OH - y);
      const ry = Math.max(0, y - m), rh = Math.min(OH, y + h + m) - ry;
      const img = await photo.region(0, ry / scale, W, rh / scale, scale);
      developer.set(key, img);
      const r = await developer.develop(key, s, { fullW: W, fullH: H, scale: img.width / W, offX: 0, offY: ry / scale, shotAperture, baseline, headroom }, false);
      const from = (y - ry) * r.width * 4;
      const n = Math.min(h, r.height - (y - ry));
      if (n > 0) ctx.putImageData(new ImageData(new Uint8ClampedArray(r.bytes.buffer, r.bytes.byteOffset + from, r.width * n * 4), r.width, n), 0, y);
      onProgress((y + h) / OH);
    }
  } finally {
    developer.drop(key);
  }
  return out;
}

/** A canvas as a JPEG Blob, quality 0–1. */
export async function jpegOf(canvas, quality = 0.92) {
  const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', quality));
  if (!blob) throw new Error('The picture couldn\'t be encoded.');
  return blob;
}
