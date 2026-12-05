// The develop pipeline: settings → pixels. The editor's live preview, its 100% view, the export and the grid's
// edited thumbnails all use developImg(), so what you see is what you export.
//
// The working picture is linear light in floats (an `Img`: { width, height, data: Float32Array r,g,b,r,g,b… }):
// a JPEG is turned back into linear light, a RAW file arrives linear from the decoder with values past 1 where the
// sensor caught more than a JPEG keeps (that's what Highlights and Exposure − bring back).
//
// Order, as a camera and a raw developer do it:
//   1. noise reduction, then the simulated aperture (blur away from the focus point): on the picture as it came,
//      cached, since white balance and exposure don't change them (blur and scaling commute in linear light)
//   2. white balance (picker/auto multipliers, temperature, tint) and exposure: multipliers on linear light
//   3. tone: one curve on perceptual luminance (blacks, shadows, brightness, contrast, highlights, whites), applied
//      as a ratio so each pixel keeps its colour; then clarity (local contrast)
//   4. to sRGB; vibrance and saturation; sharpening (on luminance); vignette; grain
//
// Sizes that belong to the photo (sharpening radius, noise) are in the original's pixels and scaled to the working
// picture (`scale`), so a small preview shows them as they'd look at that size; sizes that belong to the frame
// (clarity, the aperture's blur, vignette) are fractions of the frame, so every view looks alike.

export const DEFAULTS = {
  exposure: 0, brightness: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  temperature: 0, tint: 0, vibrance: 0, saturation: 0, toning: 0, toning_hue: 38, wb_r: 1, wb_b: 1,
  clarity: 0, sharpen: 0, sharpen_radius: 1, sharpen_masking: 0, noise: 0, noise_colour: 0,
  aperture: 0, focus_size: 30, focus_x: 0.5, focus_y: 0.5, vignette: 0, vignette_mid: 50, vignette_feather: 50, grain: 0,
};

/** Each setting's range: [min, max]. Same as Develop::SLIDERS (a test compares them). */
export const RANGES = {
  exposure: [-5, 5], brightness: [-100, 100], contrast: [-100, 100], highlights: [-100, 100], shadows: [-100, 100],
  whites: [-100, 100], blacks: [-100, 100], temperature: [-100, 100], tint: [-100, 100], vibrance: [-100, 100],
  saturation: [-100, 100], toning: [0, 100], toning_hue: [0, 360], wb_r: [0.25, 4], wb_b: [0.25, 4],
  clarity: [-100, 100], sharpen: [0, 150], sharpen_radius: [0.5, 3], sharpen_masking: [0, 100], noise: [0, 100],
  noise_colour: [0, 100], aperture: [0, 10], focus_size: [0, 100], focus_x: [0, 1], focus_y: [0, 1],
  vignette: [-100, 100], vignette_mid: [0, 100], vignette_feather: [0, 100], grain: [0, 100],
};

/** Set by a tool on the photo (white balance picker, focus point): never part of a template. */
export const HIDDEN = ['wb_r', 'wb_b', 'focus_x', 'focus_y'];

/** The Aperture slider's stops (index = the setting): 0 = as shot. Same as Develop::APERTURES. */
export const APERTURES = [0, 16, 11, 8, 5.6, 4, 2.8, 2, 1.4, 1.2, 0.95];

/**
 * Built-in templates: where each setting it names goes at 100% (in between, it's that part of the way from the
 * default). They add to the photo's own settings, so the sliders stay the photo's own.
 */
export const TEMPLATES = {
  'B/W': { saturation: -100, contrast: 20, clarity: 15, blacks: -10 },
  Sepia: { saturation: -100, toning: 60, toning_hue: 38, contrast: 10, highlights: -15, vignette: -25, grain: 15 },
  Vivid: { contrast: 15, saturation: 20, vibrance: 25, clarity: 10, sharpen: 30 },
  Portrait: { contrast: -5, saturation: -5, vibrance: 10, clarity: -20, temperature: 5, shadows: 10 },
  Sport: { contrast: 20, clarity: 30, sharpen: 60, sharpen_masking: 30, vibrance: 25, saturation: 10, shadows: 15 },
  Environment: { vibrance: 35, saturation: 5, clarity: 25, highlights: -30, shadows: 25, sharpen: 40 },
  Indoor: { exposure: 0.3, temperature: -18, highlights: -15, shadows: 30, noise: 30, noise_colour: 40 },
  Sunset: { temperature: 30, tint: 10, vibrance: 30, saturation: 15, highlights: -40, contrast: 10, vignette: -20 },
  City: { clarity: 35, contrast: 15, temperature: -10, vibrance: -10, saturation: -10, sharpen: 40, blacks: -10 },
  'Rainy day': { temperature: -15, contrast: -10, saturation: -20, highlights: -20, shadows: 15, clarity: 10, vignette: -15 },
  Nighttime: { exposure: 0.5, highlights: -40, shadows: 30, blacks: -15, contrast: 10, temperature: -10, noise: 40, noise_colour: 60 },
};

const clampTo = (k, v) => Math.min(RANGES[k][1], Math.max(RANGES[k][0], v));

/** Only known template values, within range, never the hidden ones. */
export function templateValues(values) {
  const out = {};
  for (const [k, v] of Object.entries(values || {})) {
    if (k in DEFAULTS && !HIDDEN.includes(k) && Number.isFinite(Number(v))) out[k] = clampTo(k, Number(v));
  }
  return out;
}

/**
 * The settings, known keys only, plus the template the photo uses (`template`: { name, amount 0..100, values }:
 * a copy of the template's values, so changing a template later never changes photos already edited with it).
 */
export function clean(settings) {
  const out = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) {
    const v = Number(settings?.[k]);
    if (settings && k in settings && Number.isFinite(v)) out[k] = v;
  }
  const t = settings?.template;
  if (t && typeof t === 'object' && Number(t.amount) > 0) {
    const values = templateValues(t.values);
    if (Object.keys(values).length) out.template = { name: String(t.name || '').slice(0, 60), amount: Math.min(100, Number(t.amount)), values };
  }
  return out;
}

/** What gets developed: the photo's settings with its template added, that part of the way. */
export function resolve(settings) {
  const s = clean(settings);
  const t = s.template;
  delete s.template;
  if (!t) return s;
  const f = t.amount / 100;
  for (const [k, v] of Object.entries(t.values)) {
    // Toning's hue is a direction, not an amount: the template's hue, unless the photo picked its own.
    if (k === 'toning_hue') { if (s.toning_hue === DEFAULTS.toning_hue) s.toning_hue = v; continue; }
    s[k] = clampTo(k, s[k] + (v - DEFAULTS[k]) * f);
  }
  return s;
}

export function isDefault(settings) {
  const s = clean(settings);
  return !s.template && Object.keys(DEFAULTS).every((k) => Math.abs(s[k] - DEFAULTS[k]) < 1e-9);
}

// region transfer functions

const LMAX = 6;        // linear values above this are treated as this (about 2.6 stops over white)
const VMAX = 2;        // perceptual ("encoded") values run 0..VMAX; 1 = white
const N = 4096;

function srgb(x) { return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055; }
function srgbInv(v) { return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
// linear → encoded: one fine table over 0..LMAX (no square root or branch per call: it's 4 calls a pixel)
const NE = 16384;
const ENC = new Float32Array(LMAX * NE + 2);
for (let i = 0; i < ENC.length; i++) ENC[i] = srgb(i / NE);
// encoded → linear, indexed by v / VMAX
const DEC = new Float32Array(N + 1);
for (let i = 0; i <= N; i++) DEC[i] = srgbInv((i / N) * VMAX);

function enc(x) {
  if (x <= 0) return 0;
  if (x >= LMAX) return ENC[LMAX * NE];
  const f = x * NE;
  const i = f | 0;
  return ENC[i] + (ENC[i + 1] - ENC[i]) * (f - i);
}
function dec(v) {
  if (v <= 0) return 0;
  if (v >= VMAX) return DEC[N];
  const f = (v / VMAX) * N;
  const i = f | 0;
  return DEC[i] + (DEC[i + 1] - DEC[i]) * (f - i);
}

/** 8-bit sRGB → linear. */
export const LINEAR8 = new Float32Array(256);
for (let i = 0; i < 256; i++) LINEAR8[i] = srgbInv(i / 255);

// endregion

// region making working pictures

/** ImageData (or anything with data/width/height, 8-bit RGBA) → Img. */
export function fromImageData(id) {
  const n = id.width * id.height;
  const out = new Float32Array(n * 3);
  const a = id.data;
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    out[j] = LINEAR8[a[i * 4]];
    out[j + 1] = LINEAR8[a[i * 4 + 1]];
    out[j + 2] = LINEAR8[a[i * 4 + 2]];
  }
  return { width: id.width, height: id.height, data: out };
}

/**
 * A binary 16-bit PPM (what the server's RAW decoder writes: linear) → { width, height, data: Uint16Array r,g,b… }.
 */
export function parsePPM(buffer) {
  const bytes = new Uint8Array(buffer);
  let p = 0;
  const token = () => {
    while (p < bytes.length) {
      const c = bytes[p];
      if (c === 35) { while (p < bytes.length && bytes[p] !== 10) p++; } // # comment
      else if (c === 32 || c === 9 || c === 10 || c === 13) p++;
      else break;
    }
    let s = '';
    while (p < bytes.length && bytes[p] > 32) s += String.fromCharCode(bytes[p++]);
    return s;
  };
  if (token() !== 'P6') throw new Error('Not a PPM picture.');
  const width = Number(token());
  const height = Number(token());
  const max = Number(token());
  p++; // the one whitespace byte before the data
  if (!(width > 0 && height > 0) || max < 256) throw new Error('Not a 16-bit PPM picture.');
  const n = width * height * 3;
  if (bytes.length - p < n * 2) throw new Error('The decoded picture is cut short.');
  const data = new Uint16Array(n);
  for (let i = 0, q = p; i < n; i++, q += 2) data[i] = (bytes[q] << 8) | bytes[q + 1];
  return { width, height, max, data };
}

/**
 * The part (x, y, w, h) of a 16-bit linear picture as an Img, shrunk by `shrink` (a whole number: averages
 * shrink×shrink blocks, which is right in linear light).
 */
export function cropU16(src, x, y, w, h, shrink = 1) {
  const ow = Math.max(1, Math.floor(w / shrink));
  const oh = Math.max(1, Math.floor(h / shrink));
  const out = new Float32Array(ow * oh * 3);
  const k = 1 / ((src.max || 65535) * shrink * shrink);
  const sw = src.width;
  const d = src.data;
  for (let oy = 0; oy < oh; oy++) {
    for (let ox = 0; ox < ow; ox++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < shrink; dy++) {
        let i = ((y + oy * shrink + dy) * sw + x + ox * shrink) * 3;
        for (let dx = 0; dx < shrink; dx++, i += 3) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      }
      const o = (oy * ow + ox) * 3;
      out[o] = r * k; out[o + 1] = g * k; out[o + 2] = b * k;
    }
  }
  return { width: ow, height: oh, data: out };
}

/** An Img shrunk so its long side is at most `max` (area average: right for linear light). */
export function shrinkImg(img, max) {
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  if (scale >= 1) return img;
  const ow = Math.max(1, Math.round(img.width * scale));
  const oh = Math.max(1, Math.round(img.height * scale));
  const out = new Float32Array(ow * oh * 3);
  const fx = img.width / ow;
  const fy = img.height / oh;
  const d = img.data;
  for (let oy = 0; oy < oh; oy++) {
    const y0 = Math.floor(oy * fy), y1 = Math.max(y0 + 1, Math.floor((oy + 1) * fy));
    for (let ox = 0; ox < ow; ox++) {
      const x0 = Math.floor(ox * fx), x1 = Math.max(x0 + 1, Math.floor((ox + 1) * fx));
      let r = 0, g = 0, b = 0;
      for (let y = y0; y < y1; y++) {
        let i = (y * img.width + x0) * 3;
        for (let x = x0; x < x1; x++, i += 3) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (oy * ow + ox) * 3;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n;
    }
  }
  return { width: ow, height: oh, data: out };
}

// endregion

// region blurs

/** Box sizes whose three passes approximate a Gaussian of sigma (Kovesi). */
function boxes(sigma) {
  const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1);
  let wl = Math.floor(ideal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - 3 * wl * wl - 4 * 3 * wl - 3 * 3) / (-4 * wl - 4));
  return [0, 1, 2].map((i) => ((i < m ? wl : wu) - 1) / 2);
}

function boxH(src, dst, w, h, r, stride, off) {
  const iarr = 1 / (r + r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const first = src[row * stride + off];
    const last = src[(row + w - 1) * stride + off];
    let acc = first * r;   // the r pixels before the edge; the loop adds src[x + r] first
    for (let x = 0; x < r; x++) acc += src[(row + Math.min(x, w - 1)) * stride + off];
    for (let x = 0; x < w; x++) {
      const add = x + r < w ? src[(row + x + r) * stride + off] : last;
      acc += add;
      dst[(row + x) * stride + off] = acc * iarr;
      const sub = x - r >= 0 ? src[(row + x - r) * stride + off] : first;
      acc -= sub;
    }
  }
}

function boxV(src, dst, w, h, r, stride, off) {
  const iarr = 1 / (r + r + 1);
  for (let x = 0; x < w; x++) {
    const first = src[x * stride + off];
    const last = src[((h - 1) * w + x) * stride + off];
    let acc = first * r;   // the r pixels before the edge; the loop adds src[x + r] first
    for (let y = 0; y < r; y++) acc += src[(Math.min(y, h - 1) * w + x) * stride + off];
    for (let y = 0; y < h; y++) {
      const add = y + r < h ? src[((y + r) * w + x) * stride + off] : last;
      acc += add;
      dst[(y * w + x) * stride + off] = acc * iarr;
      const sub = y - r >= 0 ? src[((y - r) * w + x) * stride + off] : first;
      acc -= sub;
    }
  }
}

function gaussKernel(sigma) {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(r * 2 + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); sum += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
}

function convH(src, dst, w, h, k, stride, off) {
  const r = (k.length - 1) / 2;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) {
        const xx = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i;
        acc += src[(row + xx) * stride + off] * k[i + r];
      }
      dst[(row + x) * stride + off] = acc;
    }
  }
}

function convV(src, dst, w, h, k, stride, off) {
  const r = (k.length - 1) / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) {
        const yy = y + i < 0 ? 0 : y + i >= h ? h - 1 : y + i;
        acc += src[(yy * w + x) * stride + off] * k[i + r];
      }
      dst[(y * w + x) * stride + off] = acc;
    }
  }
}

/**
 * A Gaussian blur (sigma in pixels) of `src` (`stride` values a pixel; every channel), into a new array. Small
 * sigmas use a real kernel, bigger ones three box passes (the same cost whatever the size).
 */
export function blur(src, w, h, sigma, stride = 1) {
  const out = new Float32Array(src.length);
  if (!(sigma > 0.05)) { out.set(src); return out; }
  const tmp = new Float32Array(src.length);
  for (let c = 0; c < stride; c++) {
    if (sigma < 2.5) {
      const k = gaussKernel(sigma);
      convH(src, tmp, w, h, k, stride, c);
      convV(tmp, out, w, h, k, stride, c);
    } else {
      const [a, b, d] = boxes(sigma);
      boxH(src, tmp, w, h, a, stride, c); boxV(tmp, out, w, h, a, stride, c);
      boxH(out, tmp, w, h, b, stride, c); boxV(tmp, out, w, h, b, stride, c);
      boxH(out, tmp, w, h, d, stride, c); boxV(tmp, out, w, h, d, stride, c);
    }
  }
  return out;
}

// endregion

// region sizes

const smoothstep = (a, b, x) => { const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a); return t * t * (3 - 2 * t); };

/** How far, in the original's pixels, the spatial steps reach (an export strip's margin). */
export function reach(settings, fullW, fullH, shotAperture) {
  const s = resolve(settings);
  const diag = Math.hypot(fullW, fullH);
  let sigma = 0;
  if (s.noise > 0) sigma = Math.max(sigma, 1.5);
  if (s.noise_colour > 0) sigma = Math.max(sigma, 4);
  if (s.sharpen > 0) sigma = Math.max(sigma, s.sharpen_radius);
  if (s.clarity !== 0) sigma = Math.max(sigma, clarityFrac * diag);
  sigma = Math.max(sigma, lensSigma(s, diag, shotAperture));
  return sigma > 0 ? Math.ceil(sigma * 3) + 4 : 0;
}

const clarityFrac = 0.012;

/** The simulated aperture's widest blur (sigma, in the original's pixels): none at or past the shot's own f-number. */
export function lensSigma(s, diag, shotAperture) {
  const n = APERTURES[Math.round(s.aperture)] || 0;
  const n0 = shotAperture > 0 ? shotAperture : 8;
  if (!n || n >= n0) return 0;
  // A blur circle grows as 1/N: what's added on top of the shot's own blur.
  const extra = Math.sqrt((n0 / n) ** 2 - 1);
  return Math.min(0.02, 0.0014 * extra) * diag;
}

// endregion

/** White balance × exposure for each channel. `baseline` = EV added for every RAW file (see RAW_BASELINE). */
function multipliers(s, baseline = 0) {
  const gain = Math.pow(2, s.exposure + baseline);
  const t = s.temperature / 100;
  const g = s.tint / 100;
  return [s.wb_r * Math.exp(0.35 * t) * gain, Math.exp(-0.25 * g) * gain, s.wb_b * Math.exp(-0.35 * t) * gain];
}

/**
 * A RAW decoder's linear output sits 1.5–2 stops under the camera's own JPEG (which adds a tone curve too); RAW
 * files start this much brighter (what other raw developers call baseline exposure). What's past white is kept.
 */
export const RAW_BASELINE = 1.5;

/**
 * How far past white `img` goes with these settings (for `opts.headroom`: an export in strips measures it once on
 * the preview, so every strip rolls highlights back alike).
 */
export function headroomOf(img, settings, baseline = 0) {
  const [mr, mg, mb] = multipliers(resolve(settings), baseline);
  return headroom(img.data, mr, mg, mb);
}

/**
 * Develops `img` (an Img) with `settings`. Returns RGBA bytes (width × height × 4).
 * opts: fullW/fullH = the whole photo's size in its own pixels, offX/offY = where this picture's top-left is in it
 * (in those pixels), scale = this picture's pixels per original pixel, shotAperture = the f-number it was shot at,
 * histogram = three Uint32Array(256) to count into, cache = an object kept between calls on the same picture,
 * baseline = EV added (RAW_BASELINE for RAW files), headroom = headroomOf() for a picture developed in parts.
 */
export function developImg(img, settings, opts = {}) {
  const s = resolve(settings);
  const { width: w, height: h } = img;
  const n = w * h;
  const scale = opts.scale ?? 1;
  const fullW = opts.fullW ?? w / scale;
  const fullH = opts.fullH ?? h / scale;
  const offX = opts.offX ?? 0;
  const offY = opts.offY ?? 0;
  const diagFull = Math.hypot(fullW, fullH);
  const cache = opts.cache || {};

  // 1. Noise reduction and the aperture, on the picture as it came (cached between slider moves).
  let base = img.data;
  const nrKey = `${s.noise}|${s.noise_colour}|${scale}`;
  if (s.noise > 0 || s.noise_colour > 0) {
    if (cache.nrKey !== nrKey || cache.nrFor !== img) {
      cache.nr = denoise(img, s, scale);
      cache.nrKey = nrKey;
      cache.nrFor = img;
      cache.lensKey = null;
    }
    base = cache.nr;
  }
  const sigmaLens = lensSigma(s, diagFull, opts.shotAperture) * scale;
  if (sigmaLens > 0.3) {
    const lensKey = `${nrKey}|${s.aperture}|${s.focus_x}|${s.focus_y}|${s.focus_size}|${sigmaLens}|${offX}|${offY}`;
    if (cache.lensKey !== lensKey || cache.lensFor !== img) {
      cache.lens = lensBlur(base, w, h, s, sigmaLens, { fullW, fullH, offX, offY, scale });
      cache.lensKey = lensKey;
      cache.lensFor = img;
    }
    base = cache.lens;
  }

  // Each stage's result is kept (with `cache`) under a key of what it depends on: moving a later slider
  // (sharpening, vignette, grain, saturation…) only redoes the steps from there.
  const baseKey = `${base === cache.nr ? cache.nrKey : ''}|${base === cache.lens ? cache.lensKey : ''}|${scale}|${offX}|${offY}|${fullW}|${fullH}|${opts.baseline}`;
  const same = (k, key) => cache.stageFor === img && cache[k] === key;

  // 2. White balance and exposure.
  const [mr, mg, mb] = multipliers(s, opts.baseline);

  // 3. Tone: the curve on perceptual luminance, then clarity.
  const toneKey = [baseKey, mr, mg, mb, s.blacks, s.shadows, s.brightness, s.contrast, s.highlights, s.whites,
    s.clarity, opts.headroom].join('|');
  let V, L0;
  if (same('toneKey', toneKey)) ({ V, L0 } = cache);
  else {
    V = new Float32Array(n);   // perceptual luminance after the curve
    L0 = new Float32Array(n);  // linear luminance before it
    // Highlights − brings back what's past white (a RAW's headroom): measure how far it goes first.
    const curve = toneCurve(s, s.highlights < 0 ? (opts.headroom ?? headroom(base, mr, mg, mb)) : 1);
    balance(base, L0, V, mr, mg, mb, curve);
    if (s.clarity !== 0) {
      const sigma = clarityFrac * diagFull * scale;
      if (sigma > 0.5) {
        const Vb = blur(V, w, h, sigma);
        const k = s.clarity / 100 * (s.clarity > 0 ? 0.9 : 0.6);
        for (let i = 0; i < n; i++) {
          const v = V[i];
          const m = v <= 0 ? 0 : v >= 1 ? 0 : 4 * v * (1 - v); // midtones most
          V[i] = Math.max(0, v + k * (v - Vb[i]) * m);
        }
      }
    }
    Object.assign(cache, { V, L0, toneKey, colourKey: null, stageFor: img });
  }

  // 4. To sRGB, colour and toning, then sharpening, vignette and grain.
  const colourKey = [toneKey, s.saturation, s.vibrance, s.toning, s.toning_hue].join('|');
  let E;
  if (same('colourKey', colourKey)) E = cache.E;
  else {
    E = new Float32Array(n * 3);
    toColour(base, mr, mg, mb, L0, V, E, 1 + s.saturation / 100, s.vibrance / 100);
    if (s.toning > 0) tone(E, s.toning / 100, s.toning_hue);
    Object.assign(cache, { E, colourKey, sharpKey: null });
  }

  const sharpKey = [colourKey, s.sharpen, s.sharpen_radius, s.sharpen_masking].join('|');
  let sharpDiff = null;
  if (same('sharpKey', sharpKey)) sharpDiff = cache.sharpDiff;
  else if (s.sharpen > 0) {
    const sigma = s.sharpen_radius * scale;
    if (sigma > 0.15) {
      const Y = new Float32Array(n);
      for (let i = 0, j = 0; i < n; i++, j += 3) Y[i] = 0.2126 * E[j] + 0.7152 * E[j + 1] + 0.0722 * E[j + 2];
      const Yb = blur(Y, w, h, Math.max(0.4, sigma));
      sharpDiff = new Float32Array(n);
      const amount = s.sharpen / 100 * 1.4;
      const mask = s.sharpen_masking / 100;
      for (let i = 0; i < n; i++) {
        let d = Y[i] - Yb[i];
        if (mask > 0) {
          // Masking: only where there's an edge (flat areas, sky and skin, stay smooth).
          const edge = Math.abs(d) * 25;
          d *= smoothstep(mask * 0.6, mask * 0.6 + 0.4, edge);
        }
        sharpDiff[i] = d * amount;
      }
    }
  }
  Object.assign(cache, { sharpDiff, sharpKey });

  const out = new Uint8ClampedArray(n * 4);
  finish(E, sharpDiff, out, w, h, s, scale, fullW, fullH, offX, offY, opts.histogram || []);
  return out;
}

// The per-pixel loops live in small functions of their own: the engine optimises those far better than one long one.

function balance(base, L0, V, mr, mg, mb, curve) {
  const n = V.length;
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    const L = 0.2126 * base[j] * mr + 0.7152 * base[j + 1] * mg + 0.0722 * base[j + 2] * mb;
    L0[i] = L;
    V[i] = curve === null ? enc(L) : lookup(curve, enc(L));
  }
}

/**
 * Toning: every pixel towards its own lightness in one colour (hue in degrees: ~38 = sepia, ~210 = cyanotype),
 * `a` of the way. On a black and white picture that's a toned print; on a colour one, a colour grade.
 */
function tone(E, a, hue) {
  const h = (hue % 360) / 60;
  const x = 1 - Math.abs((h % 2) - 1);
  const [r0, g0, b0] = h < 1 ? [1, x, 0] : h < 2 ? [x, 1, 0] : h < 3 ? [0, 1, x] : h < 4 ? [0, x, 1] : h < 5 ? [x, 0, 1] : [1, 0, x];
  // A soft version of that colour (a third of the way from white), scaled so its lightness is 1.
  let tr = 1 + (r0 - 1) * 0.35, tg = 1 + (g0 - 1) * 0.35, tb = 1 + (b0 - 1) * 0.35;
  const l = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb;
  tr /= l; tg /= l; tb /= l;
  for (let j = 0; j < E.length; j += 3) {
    const L = 0.2126 * E[j] + 0.7152 * E[j + 1] + 0.0722 * E[j + 2];
    // Strongest in the midtones: black stays black, white stays (nearly) white, as a toned print.
    const k = a * Math.min(1, 4 * L * (1 - Math.min(1, L)) + 0.25);
    E[j] += (L * tr - E[j]) * k; E[j + 1] += (L * tg - E[j + 1]) * k; E[j + 2] += (L * tb - E[j + 2]) * k;
  }
}

/** Back to RGB with each pixel's new luminance (hue and saturation kept), past white eased, then colour. */
function toColour(base, mr, mg, mb, L0, V, E, sat, vib) {
  const n = V.length;
  const colourOn = sat !== 1 || vib !== 0;
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    const L = L0[i];
    let r, gg, b;
    if (L > 1e-6) {
      const f = dec(V[i]) / L;
      r = enc(base[j] * mr * f); gg = enc(base[j + 1] * mg * f); b = enc(base[j + 2] * mb * f);
    } else r = gg = b = V[i];
    // Past white: ease towards white instead of clipping each channel to a different hue.
    const mx = r > gg ? (r > b ? r : b) : (gg > b ? gg : b);
    if (mx > 1) {
      const k = Math.min(1, (mx - 1) * 1.5);
      r += (mx - r) * k; gg += (mx - gg) * k; b += (mx - b) * k;
    }
    if (colourOn) {
      const Le = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
      let k = sat;
      if (vib !== 0) {
        const mn = r < gg ? (r < b ? r : b) : (gg < b ? gg : b);
        const chroma = Math.min(1, Math.max(0, (Math.min(1, mx) - mn)));
        k *= 1 + vib * (1 - chroma) * (vib > 0 ? 1 : 0.8);
      }
      r = Le + (r - Le) * k; gg = Le + (gg - Le) * k; b = Le + (b - Le) * k;
    }
    E[j] = r; E[j + 1] = gg; E[j + 2] = b;
  }
}

/** Sharpening, vignette and grain, then 8-bit RGBA (and the histogram). */
function finish(E, sharpDiff, out, w, h, s, scale, fullW, fullH, offX, offY, histogram) {
  const [hr, hg, hb] = histogram;
  const vig = s.vignette / 100;
  const mid = s.vignette_mid / 100;
  const feather = Math.max(0.02, s.vignette_feather / 100);
  // Grain is two original pixels across: a smaller view averages it away as a print would.
  const grain = s.grain / 100 * 0.12 * Math.min(1, 2 * scale);
  for (let y = 0, i = 0; y < h; y++) {
    const fy = ((y + 0.5) / scale + offY) / fullH - 0.5;
    for (let x = 0; x < w; x++, i++) {
      const j = i * 3;
      let r = E[j], gg = E[j + 1], b = E[j + 2];
      if (sharpDiff) { const d = sharpDiff[i]; r += d; gg += d; b += d; }
      if (vig !== 0) {
        const fx = ((x + 0.5) / scale + offX) / fullW - 0.5;
        // Elliptical, following the frame; 0 at the centre, 1 in the corners.
        const d = Math.sqrt(fx * fx + fy * fy) / Math.SQRT1_2;
        const start = 0.2 + mid * 0.8 - feather * 0.5;
        const t2 = smoothstep(start, start + feather, d);
        if (vig < 0) { const k = 1 + vig * t2 * 0.9; r *= k; gg *= k; b *= k; }
        else { const k = vig * t2 * 0.9; r += (1 - r) * k; gg += (1 - gg) * k; b += (1 - b) * k; }
      }
      if (grain > 0) {
        const gx = Math.floor((x + 0.5) / scale + offX);
        const gy = Math.floor((y + 0.5) / scale + offY);
        const noise = (hash(gx >> 1, gy >> 1) - 0.5) * grain;
        r += noise; gg += noise; b += noise;
      }
      const R = clamp8(r), G = clamp8(gg), B = clamp8(b);
      const o = i * 4;
      out[o] = R; out[o + 1] = G; out[o + 2] = B; out[o + 3] = 255;
      if (hr) { hr[R]++; hg[G]++; hb[B]++; }
    }
  }
}

const clamp8 = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0);

function hash(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// region tone

const CURVE = 2048;

/** The tone curve over perceptual 0..VMAX, or null when every tone slider is at 0. */
export function toneCurve(s, headroom = 1) {
  if (!s.blacks && !s.shadows && !s.brightness && !s.contrast && !s.highlights && !s.whites) return null;
  const c = new Float32Array(CURVE + 1);
  const bl = s.blacks / 100, sh = s.shadows / 100, br = s.brightness / 100, co = s.contrast / 100;
  const hi = s.highlights / 100, wh = s.whites / 100;
  const gamma = Math.pow(2, -br * 0.8);
  const k = Math.pow(2, co * 1.2);
  // Highlights −: tones past white (up to `headroom`) roll back under it, at −100 all of them.
  const H = Math.min(VMAX, headroom);
  const knee = 0.75;
  const roll = hi < 0 && H > 1.001 ? -hi * (H - 1) / ((1 - knee) * (H - knee)) : 0;
  for (let i = 0; i <= CURVE; i++) {
    let v = (i / CURVE) * VMAX;
    if (roll > 0 && v > knee) v = knee + (v - knee) / (1 + roll * (v - knee));
    // Highlights: the light tones down (−) or up (+); white stays white.
    if (hi !== 0 && v < 1) v += 0.25 * hi * 4 * v * v * (1 - v);
    // Whites: move the top end (and how much past-white comes back).
    if (wh !== 0) v = v < 1 ? v + 0.12 * wh * v ** 4 : v + 0.12 * wh;
    // Shadows and blacks: the dark tones and the very bottom.
    if (v < 1) {
      v += 0.25 * sh * 4 * v * (1 - v) * (1 - v);
      // Blacks: the darkest tones (peak near 15%), black itself stays black.
      if (bl !== 0 && v > 0) v += 1.06 * bl * v * Math.pow(1 - v, 6);
    }
    // Brightness: the midtones (a gamma: black and white stay put).
    if (gamma !== 1 && v > 0 && v < 1) v = Math.pow(v, gamma);
    // Contrast: an S around middle grey (k > 1) or its inverse; black and white stay put.
    if (k !== 1 && v > 0 && v < 1) v = v < 0.5 ? 0.5 * Math.pow(2 * v, k) : 1 - 0.5 * Math.pow(2 - 2 * v, k);
    c[i] = Math.max(0, v);
  }
  // Keep tones in order whatever the mix.
  for (let i = 1; i <= CURVE; i++) if (c[i] < c[i - 1]) c[i] = c[i - 1];
  return c;
}

/** The encoded value 99.8% of the pixels stay under, from a sample (how far past white the photo goes). */
function headroom(base, mr, mg, mb) {
  const n = base.length / 3;
  const bins = new Uint32Array(257);
  const step = Math.max(1, (n / 200000) | 0);
  let total = 0;
  for (let i = 0; i < n; i += step) {
    const j = i * 3;
    const v = enc(0.2126 * base[j] * mr + 0.7152 * base[j + 1] * mg + 0.0722 * base[j + 2] * mb);
    bins[Math.min(256, (v / VMAX * 256) | 0)]++;
    total++;
  }
  let left = total * 0.002;
  for (let b = 256; b > 0; b--) { left -= bins[b]; if (left <= 0) return b / 256 * VMAX; }
  return 0;
}

function lookup(curve, v) {
  if (v <= 0) return curve[0];
  if (v >= VMAX) return curve[CURVE] + (v - VMAX);
  const f = (v / VMAX) * CURVE;
  const i = f | 0;
  return curve[i] + (curve[i + 1] - curve[i]) * (f - i);
}

// endregion

// region spatial steps

/** Luminance noise (edge-aware) and colour noise (chroma blurred). On linear light; returns a new array. */
function denoise(img, s, scale) {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const out = new Float32Array(data);
  const Y = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 3) Y[i] = 0.2126 * data[j] + 0.7152 * data[j + 1] + 0.0722 * data[j + 2];
  if (s.noise_colour > 0) {
    const sigma = 4 * scale;
    if (sigma > 0.3) {
      const C = new Float32Array(n * 2);
      for (let i = 0, j = 0; i < n; i++, j += 3) { C[i * 2] = data[j] - Y[i]; C[i * 2 + 1] = data[j + 2] - Y[i]; }
      const Cb = blur(C, w, h, sigma, 2);
      const a = s.noise_colour / 100;
      for (let i = 0, j = 0; i < n; i++, j += 3) {
        const cr = C[i * 2] + (Cb[i * 2] - C[i * 2]) * a;
        const cb = C[i * 2 + 1] + (Cb[i * 2 + 1] - C[i * 2 + 1]) * a;
        const r = Y[i] + cr, b = Y[i] + cb;
        out[j] = r; out[j + 2] = b; out[j + 1] = (Y[i] - 0.2126 * r - 0.0722 * b) / 0.7152;
      }
    }
  }
  if (s.noise > 0) {
    const sigma = 1.5 * scale;
    if (sigma > 0.3) {
      // In a square-root space, where noise is about even from shadows to highlights.
      const S = new Float32Array(n);
      for (let i = 0; i < n; i++) S[i] = Math.sqrt(Math.max(0, Y[i]));
      const Sb = blur(S, w, h, sigma);
      const a = s.noise / 100;
      const t = 0.01 + 0.03 * a;
      for (let i = 0, j = 0; i < n; i++, j += 3) {
        const d = Sb[i] - S[i];
        const wgt = a * Math.exp(-(d * d) / (t * t));
        const s2 = S[i] + d * wgt;
        const f = Y[i] > 1e-7 ? (s2 * s2) / Y[i] : 1;
        out[j] *= f; out[j + 1] *= f; out[j + 2] *= f;
      }
    }
  }
  return out;
}

/**
 * The simulated aperture: the picture blurred more the further it is from the focus point (two blur levels mixed
 * by distance), in linear light so bright spots spread like a lens's.
 */
function lensBlur(data, w, h, s, sigma, f) {
  const half = blur(data, w, h, sigma / 2, 3);
  const full = blur(data, w, h, sigma, 3);
  const out = new Float32Array(data.length);
  const r0 = 0.03 + (s.focus_size / 100) * 0.45;
  const ramp = 0.12 + (s.focus_size / 100) * 0.25;
  const diag = Math.hypot(f.fullW, f.fullH);
  const cx = s.focus_x * f.fullW, cy = s.focus_y * f.fullH;
  for (let y = 0, i = 0; y < h; y++) {
    const dy = (y + 0.5) / f.scale + f.offY - cy;
    for (let x = 0; x < w; x++, i += 3) {
      const dx = (x + 0.5) / f.scale + f.offX - cx;
      const m = smoothstep(r0, r0 + ramp, Math.sqrt(dx * dx + dy * dy) / diag);
      for (let c = 0; c < 3; c++) {
        const a = data[i + c], b = half[i + c], d = full[i + c];
        out[i + c] = m < 0.5 ? a + (b - a) * m * 2 : b + (d - b) * (m * 2 - 1);
      }
    }
  }
  return out;
}

// endregion

// region the grid's thumbnails and the tests' pixels

/**
 * Develops 8-bit `src` (ImageData-like) into `dst` (same size). `opts` as developImg's; with neither scale nor
 * full size, it's taken as the whole photo at its own size.
 */
export function develop(src, dst, settings, histogram = null, opts = {}) {
  const img = fromImageData(src);
  const bytes = developImg(img, settings, { ...opts, histogram });
  dst.data.set(bytes);
  return dst;
}

/** White balance multipliers (wb_r, wb_b) that make the given linear colour neutral. */
export function neutralFrom(r, g, b) {
  const clampWb = (v) => Math.min(4, Math.max(0.25, v));
  return { wb_r: clampWb(g / Math.max(r, 1e-6)), wb_b: clampWb(g / Math.max(b, 1e-6)) };
}

/** Auto white balance: the average of the picture's mid-bright, unclipped pixels taken as neutral (grey world). */
export function autoWhite(img) {
  const d = img.data;
  let r = 0, g = 0, b = 0, n = 0;
  const step = Math.max(1, Math.floor(img.width * img.height / 200000)) * 3;
  for (let i = 0; i < d.length; i += step) {
    const L = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    if (L < 0.02 || L > 0.9 || d[i] > 0.98 || d[i + 1] > 0.98 || d[i + 2] > 0.98) continue;
    r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
  }
  return n ? neutralFrom(r, g, b) : { wb_r: 1, wb_b: 1 };
}

// endregion

/** Draws a 256-bin RGB histogram on `canvas` (additive, so overlaps turn white). */
export function drawHistogram(canvas, histogram) {
  const ctx = canvas.getContext('2d');
  const { width: w, height: h } = canvas;
  ctx.clearRect(0, 0, w, h);
  let max = 1;
  // Ignore the very ends when scaling: clipped pixels would flatten the rest.
  for (const ch of histogram) for (let i = 2; i < 254; i++) if (ch[i] > max) max = ch[i];
  ctx.globalCompositeOperation = 'lighter';
  const colours = ['rgba(255,70,70,0.75)', 'rgba(70,220,90,0.75)', 'rgba(80,130,255,0.75)'];
  histogram.forEach((ch, c) => {
    ctx.fillStyle = colours[c];
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let i = 0; i < 256; i++) ctx.lineTo((i / 255) * w, h - Math.min(1, ch[i] / max) * h);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
  });
  ctx.globalCompositeOperation = 'source-over';
}

/** A picture (ImageBitmap/img) drawn at most `max` pixels on its long side, as a canvas. */
export function drawFitted(picture, max) {
  const w = picture.naturalWidth || picture.width;
  const h = picture.naturalHeight || picture.height;
  const scale = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas;
}
