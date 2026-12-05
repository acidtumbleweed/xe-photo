// The develop pipeline: slider values → pixels. The editor's live preview, the export and the grid's edited
// thumbnails all use this one function, so what you see is what you export. It's per pixel (no neighbours yet:
// sharpening and the like come later), done mostly through lookup tables, so a screen-sized preview takes
// milliseconds and a 24-megapixel export about a second.
//
// Order: white balance and exposure on linear light, then back to sRGB for highlights/shadows (by luminance,
// keeping each pixel's hue), contrast (around middle grey) and saturation.

export const DEFAULTS = {
  exposure: 0, contrast: 0, highlights: 0, shadows: 0, temperature: 0, tint: 0, saturation: 0,
};

export function clean(settings) {
  const out = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) {
    const v = Number(settings?.[k]);
    if (Number.isFinite(v)) out[k] = v;
  }
  return out;
}

export function isDefault(settings) {
  const s = clean(settings);
  return Object.keys(DEFAULTS).every((k) => Math.abs(s[k] - DEFAULTS[k]) < 1e-9);
}

const TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

const ENC = 4096; // linear → sRGB table resolution
const TO_SRGB = new Float32Array(ENC + 1);
for (let i = 0; i <= ENC; i++) {
  const c = i / ENC;
  TO_SRGB[i] = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function encode(linear) {
  if (linear <= 0) return 0;
  if (linear >= 1) return 1;
  return TO_SRGB[(linear * ENC + 0.5) | 0];
}

const TONE = 1024; // luminance table resolution

/** Everything that only depends on the settings, worked out once per change. */
export function prepare(settings) {
  const s = clean(settings);
  const gain = Math.pow(2, s.exposure);
  // Warmer = more red, less blue; tint + = magenta (less green). Gentle: ±25% at the ends.
  const t = s.temperature / 100;
  const g = s.tint / 100;
  const mul = [Math.exp(0.22 * t) * gain, Math.exp(-0.18 * g) * gain, Math.exp(-0.22 * t) * gain];
  // Per channel: 8-bit in → sRGB 0..1 after white balance and exposure.
  const first = [new Float32Array(256), new Float32Array(256), new Float32Array(256)];
  for (let c = 0; c < 3; c++) for (let i = 0; i < 256; i++) first[c][i] = encode(TO_LINEAR[i] * mul[c]);

  // Highlights/shadows: a ratio by luminance. Shadows move the darker tones (peak at ⅓), highlights the lighter
  // ones (peak at ⅔); black and white stay where they are.
  const sh = s.shadows / 100;
  const hi = s.highlights / 100;
  const tone = new Float32Array(TONE + 1);
  for (let i = 0; i <= TONE; i++) {
    const L = i / TONE;
    const lifted = L + 0.25 * sh * 4 * L * (1 - L) * (1 - L) + 0.25 * hi * 4 * L * L * (1 - L);
    tone[i] = L > 1e-4 ? Math.max(0, lifted) / L : 1;
  }

  // Contrast: around middle grey, ×½ to ×2.
  const k = Math.pow(2, s.contrast / 100);
  const curve = new Float32Array(TONE + 1);
  for (let i = 0; i <= TONE; i++) curve[i] = (i / TONE - 0.5) * k + 0.5;

  return {
    first, tone, curve,
    toneOn: sh !== 0 || hi !== 0,
    contrastOn: s.contrast !== 0,
    sat: 1 + s.saturation / 100,
  };
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Develops `src` (ImageData) into `dst` (ImageData, same size). With `histogram` (three Uint32Array(256)), counts
 * the result's red, green and blue.
 */
export function develop(src, dst, settings, histogram = null) {
  const p = prepare(settings);
  const [fr, fg, fb] = p.first;
  const { tone, curve, toneOn, contrastOn, sat } = p;
  const a = src.data;
  const o = dst.data;
  const [hr, hg, hb] = histogram || [];
  for (let i = 0, n = a.length; i < n; i += 4) {
    let r = fr[a[i]];
    let g = fg[a[i + 1]];
    let b = fb[a[i + 2]];
    if (toneOn) {
      const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const f = tone[(clamp01(L) * TONE + 0.5) | 0];
      r *= f; g *= f; b *= f;
    }
    if (contrastOn) {
      r = curve[(clamp01(r) * TONE + 0.5) | 0];
      g = curve[(clamp01(g) * TONE + 0.5) | 0];
      b = curve[(clamp01(b) * TONE + 0.5) | 0];
    }
    if (sat !== 1) {
      const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = L + (r - L) * sat;
      g = L + (g - L) * sat;
      b = L + (b - L) * sat;
    }
    const R = (clamp01(r) * 255 + 0.5) | 0;
    const G = (clamp01(g) * 255 + 0.5) | 0;
    const B = (clamp01(b) * 255 + 0.5) | 0;
    o[i] = R; o[i + 1] = G; o[i + 2] = B; o[i + 3] = a[i + 3];
    if (histogram) { hr[R]++; hg[G]++; hb[B]++; }
  }
  return dst;
}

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
  const w = picture.width;
  const h = picture.height;
  const scale = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas;
}
