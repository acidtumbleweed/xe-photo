// The editor: the photo on a canvas, developed live as the settings change; edits saved as settings (never the file).
// A JPEG is worked on as the browser decodes it; a RAW file from its sensor data (GET /raw: half size for the view,
// full size for 100% and the export), with the headroom a JPEG doesn't have.
// Before, Reset, 100% (Z), Export, white balance (As shot / Auto / Pick), the focus point, looks, ← → between photos.
import { api, toast, desktop } from './ui.js';
import {
  DEFAULTS, APERTURES, LOOKS, RAW_BASELINE, clean, developImg, fromImageData, parsePPM, cropU16, shrinkImg,
  reach, headroomOf, neutralFrom, autoWhite, drawHistogram, drawFitted,
} from './develop.js';

const root = document.querySelector('.editor');
const stage = document.querySelector('.stage');
const canvas = document.querySelector('canvas.picture');
const histCanvas = document.querySelector('canvas.histogram');
const loading = document.querySelector('.loading');
const hint = document.querySelector('.stage-hint');
const focusMark = document.querySelector('.focus-mark');
const saveState = document.querySelector('.save-state');
const path = root.dataset.path;
const flag = (v) => v === '1' || v === 'true';
const editable = flag(root.dataset.editable);
const rawUrl = root.dataset.rawData || '';           // set for a RAW file we can decode
const fromRaw = rawUrl !== '';
const baseline = fromRaw ? RAW_BASELINE : 0;
const shotAperture = Number(root.dataset.aperture) || 0;
const sliders = [...document.querySelectorAll('.slider input[type=range]')];

let settings = clean(JSON.parse(root.dataset.settings || '{}'));
let showOriginal = false;

// The photo: { full: () => Promise<source>, width, height } where a source is an <img> (JPEG) or a 16-bit PPM (RAW).
let photo = null;
let preview = null;       // Img at the view's size
let dragImg = null;       // a smaller one, drawn while a slider is moving
const previewCache = {};
const dragCache = {};
let dragging = false;     // a slider being dragged
let zoom = null;          // { cx, cy } in the photo's pixels, at 100%

if (!editable) {
  document.querySelectorAll('.panel fieldset').forEach((f) => { f.disabled = true; });
  document.querySelectorAll('[data-export], [data-reset-all], [data-before], [data-zoom]').forEach((b) => { b.disabled = true; });
}

const devOpts = (img, extra = {}) => ({
  fullW: photo.width, fullH: photo.height, scale: img.width / photo.width, shotAperture, baseline, ...extra,
});

// region loading

async function open() {
  try {
    photo = fromRaw ? await openRaw() : await openJpeg();
  } catch (err) {
    loading.textContent = err.message || 'This photo couldn\'t be opened.';
    return;
  }
  loading.hidden = true;
  fitPreview();
}

async function openJpeg() {
  const img = new Image();
  img.decoding = 'async';
  img.src = root.dataset.image;
  try {
    await img.decode();
  } catch {
    throw new Error('This photo couldn\'t be opened.');
  }
  return {
    width: img.naturalWidth, height: img.naturalHeight, picture: img,
    fitted: (side) => {
      const c = drawFitted(img, side);
      return fromImageData(c.getContext('2d').getImageData(0, 0, c.width, c.height));
    },
    // A part of the full-size picture as an Img.
    region: async (x, y, w, h) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, -x, -y);
      return fromImageData(ctx.getImageData(0, 0, w, h));
    },
  };
}

async function fetchPPM(size) {
  const r = await fetch(rawUrl + '&size=' + size);
  if (!r.ok) throw new Error((await r.text()) || 'The RAW file couldn\'t be decoded.');
  return parsePPM(await r.arrayBuffer());
}

async function openRaw() {
  loading.textContent = 'Developing the RAW file…';
  const half = await fetchPPM('half');
  let full = null;
  const getFull = async () => {
    if (!full) {
      hint.textContent = 'Loading the full-size RAW…';
      hint.hidden = false;
      try { full = await fetchPPM('full'); } finally { hint.hidden = true; }
      // Twice the half-size decode is the size to a pixel or two: from now on, the real one.
      p.width = full.width;
      p.height = full.height;
    }
    return full;
  };
  const p = {
    width: half.width * 2, height: half.height * 2,
    fitted: (side) => {
      const k = Math.max(1, Math.floor(Math.max(half.width, half.height) / side));
      return shrinkImg(cropU16(half, 0, 0, half.width, half.height, k), side);
    },
    region: async (x, y, w, h) => {
      const f = await getFull();
      // The full decode may differ from twice the half by a pixel or two: stay inside it.
      const cx = Math.min(x, f.width - w), cy = Math.min(y, f.height - h);
      return cropU16(f, Math.max(0, cx), Math.max(0, cy), Math.min(w, f.width), Math.min(h, f.height));
    },
  };
  return p;
}

// endregion

// region showing it

function fitPreview() {
  if (!photo) return;
  const dpr = window.devicePixelRatio || 1;
  const box = stage.getBoundingClientRect();
  // At most the stage's size in device pixels (sharp), and never more than 2560 (fast sliders).
  const scale = Math.min(1, (box.width - 32) * dpr / photo.width, (box.height - 32) * dpr / photo.height);
  const side = Math.min(2560, Math.max(64, Math.round(Math.max(photo.width, photo.height) * scale)));
  preview = photo.fitted(side);
  dragImg = shrinkImg(preview, Math.min(1100, side));
  for (const c of [previewCache, dragCache]) for (const k of Object.keys(c)) delete c[k];
  render();
}

let frame = 0;
let zoomBusy = false;
function render() {
  if (!preview || frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    if (zoom) { renderZoom(); return; }
    const dpr = window.devicePixelRatio || 1;
    const img = dragging && dragImg !== preview ? dragImg : preview;
    const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    const bytes = developImg(img, showOriginal ? DEFAULTS : settings,
      devOpts(img, { histogram: hist, cache: img === preview ? previewCache : dragCache }));
    canvas.width = img.width;
    canvas.height = img.height;
    canvas.getContext('2d').putImageData(new ImageData(bytes, img.width, img.height), 0, 0);
    // Shown at the preview's size whichever was drawn (the small one is stretched while dragging).
    canvas.style.width = preview.width / dpr + 'px';
    canvas.style.height = preview.height / dpr + 'px';
    canvas.style.transform = '';
    drawHistogram(histCanvas, hist);
    placeFocusMark();
  });
}

/** 100%: one of the photo's pixels per screen pixel, around zoom.cx/cy; the parts outside the view feed the blurs. */
async function renderZoom() {
  if (zoomBusy) { zoomBusy = 'again'; return; }
  zoomBusy = true;
  try {
    const dpr = window.devicePixelRatio || 1;
    const box = stage.getBoundingClientRect();
    const vw = Math.min(photo.width, Math.round(box.width * dpr));
    const vh = Math.min(photo.height, Math.round(box.height * dpr));
    zoom.cx = Math.min(photo.width - vw / 2, Math.max(vw / 2, zoom.cx));
    zoom.cy = Math.min(photo.height - vh / 2, Math.max(vh / 2, zoom.cy));
    const x0 = Math.round(zoom.cx - vw / 2), y0 = Math.round(zoom.cy - vh / 2);
    const s = showOriginal ? DEFAULTS : settings;
    const m = reach(s, photo.width, photo.height, shotAperture);
    const rx = Math.max(0, x0 - m), ry = Math.max(0, y0 - m);
    const rw = Math.min(photo.width, x0 + vw + m) - rx, rh = Math.min(photo.height, y0 + vh + m) - ry;
    const img = await photo.region(rx, ry, rw, rh);
    const bytes = developImg(img, s, devOpts(img, {
      scale: 1, offX: rx, offY: ry, headroom: s.highlights < 0 ? headroomOf(preview, s, baseline) : undefined,
    }));
    const out = new ImageData(vw, vh);
    for (let y = 0; y < vh; y++) {
      const from = ((y + y0 - ry) * img.width + (x0 - rx)) * 4;
      out.data.set(bytes.subarray(from, from + vw * 4), y * vw * 4);
    }
    if (!zoom) return;
    canvas.width = vw;
    canvas.height = vh;
    canvas.getContext('2d').putImageData(out, 0, 0);
    canvas.style.width = vw / dpr + 'px';
    canvas.style.height = vh / dpr + 'px';
    canvas.style.transform = '';
    zoom.x0 = x0; zoom.y0 = y0;
  } catch (err) {
    toast(err.message, 'error');
    setZoom(null);
  } finally {
    const again = zoomBusy === 'again';
    zoomBusy = false;
    if (again) render();
  }
}

function setZoom(at) {
  zoom = at;
  stage.classList.toggle('zoomed', !!zoom);
  document.querySelector('[data-zoom]').classList.toggle('active', !!zoom);
  focusMark.hidden = true;
  render();
}

/** Where on the photo (0..1 across and down) a pointer event is. */
function frameAt(e) {
  const r = canvas.getBoundingClientRect();
  const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
  if (zoom && zoom.x0 !== undefined) {
    return { fx: (zoom.x0 + px * canvas.width) / photo.width, fy: (zoom.y0 + py * canvas.height) / photo.height };
  }
  return { fx: px, fy: py };
}

function placeFocusMark() {
  const s = settings;
  focusMark.hidden = zoom || showOriginal || !(APERTURES[Math.round(s.aperture)] > 0);
  if (focusMark.hidden) return;
  const r = canvas.getBoundingClientRect(), sr = stage.getBoundingClientRect();
  // The sharp zone's middle (develop.js lensBlur: r0 + half the ramp, as a fraction of the diagonal).
  const k = s.focus_size / 100;
  const d = 2 * (0.03 + k * 0.45 + (0.12 + k * 0.25) / 2) * Math.hypot(r.width, r.height);
  Object.assign(focusMark.style, {
    left: r.left - sr.left + s.focus_x * r.width + 'px', top: r.top - sr.top + s.focus_y * r.height + 'px',
    width: d + 'px', height: d + 'px',
  });
}

new ResizeObserver(() => { if (zoom) render(); else fitPreview(); }).observe(stage);

// endregion

// region settings

const sign = (v) => (v > 0 ? '+' : v < 0 ? '−' : '');
function format(key, v) {
  switch (key) {
    case 'exposure': return sign(v) + Math.abs(v).toFixed(2) + ' EV';
    case 'aperture': {
      const n = APERTURES[Math.round(v)];
      if (!n) return 'As shot' + (shotAperture ? ` (f/${shotAperture})` : '');
      // Only wider than the shot adds blur.
      return 'f/' + n + (shotAperture && n >= shotAperture ? ` (shot at f/${shotAperture}: no change)` : '');
    }
    case 'sharpen_radius': return v.toFixed(1) + ' px';
    case 'focus_size': case 'vignette_mid': case 'vignette_feather': return Math.round(v) + '%';
    case 'sharpen': case 'sharpen_masking': case 'noise': case 'noise_colour': case 'grain': return String(Math.round(v));
    default: return sign(v) + Math.abs(Math.round(v));
  }
}

function showValues() {
  for (const s of sliders) {
    s.value = settings[s.name];
    document.getElementById('o-' + s.name).textContent = format(s.name, settings[s.name]);
    s.closest('.slider').classList.toggle('changed', settings[s.name] !== Number(s.dataset.default));
  }
  const wbShot = settings.wb_r === 1 && settings.wb_b === 1 && !settings.temperature && !settings.tint;
  document.querySelector('[data-wb="shot"]')?.classList.toggle('active', wbShot);
  for (const b of document.querySelectorAll('[data-look]')) {
    const look = LOOKS[b.dataset.look];
    b.classList.toggle('active', Object.keys(look).every((k) => settings[k] === look[k]));
  }
}

function change(values) {
  settings = clean({ ...settings, ...values });
  showValues();
  render();
  scheduleSave();
}

for (const s of sliders) {
  s.addEventListener('input', () => change({ [s.name]: Number(s.value) }));
  // While dragging, the smaller preview keeps up; the full one is drawn on letting go.
  s.addEventListener('pointerdown', () => { dragging = true; });
  const done = () => { if (dragging) { dragging = false; render(); } };
  s.addEventListener('pointerup', done);
  s.addEventListener('change', done);
  // Double-click the slider or its label: back to the default.
  const reset = () => change({ [s.name]: Number(s.dataset.default) });
  s.addEventListener('dblclick', reset);
  s.closest('.slider').querySelector('label').addEventListener('dblclick', reset);
}
window.addEventListener('pointerup', () => { if (dragging) { dragging = false; render(); } });

document.querySelector('[data-reset-all]').addEventListener('click', () => change({ ...DEFAULTS }));

// Looks: like a camera's picture styles; each sets only the settings it names.
const looks = document.querySelector('[data-looks]');
for (const name of Object.keys(LOOKS)) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = name;
  b.dataset.look = name;
  b.addEventListener('click', () => change(LOOKS[name]));
  looks.append(b);
}

// Before: hold the button (or \) to see the original.
const before = document.querySelector('[data-before]');
const setOriginal = (on) => { showOriginal = on; before.classList.toggle('active', on); render(); };
before.addEventListener('pointerdown', () => setOriginal(true));
['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => before.addEventListener(ev, () => { if (showOriginal) setOriginal(false); }));

// endregion

// region picking on the photo: white balance, focus point

let picking = null;   // 'wb' | 'focus'
function pick(what) {
  picking = picking === what ? null : what;
  stage.classList.toggle('picking', !!picking);
  document.querySelector('[data-wb="pick"]')?.classList.toggle('active', picking === 'wb');
  document.querySelector('[data-focus]')?.classList.toggle('active', picking === 'focus');
  hint.hidden = !picking;
  hint.textContent = picking === 'wb' ? 'Click something that should be white or grey (Esc to stop)'
    : 'Click what should stay sharp (Esc to stop)';
}

function sampleAt(fx, fy) {
  // The photo's own colour there (before any white balance): a 5×5 average of the preview.
  const x = Math.round(fx * preview.width), y = Math.round(fy * preview.height);
  let r = 0, g = 0, b = 0, n = 0;
  for (let yy = Math.max(0, y - 2); yy <= Math.min(preview.height - 1, y + 2); yy++) {
    for (let xx = Math.max(0, x - 2); xx <= Math.min(preview.width - 1, x + 2); xx++) {
      const i = (yy * preview.width + xx) * 3;
      r += preview.data[i]; g += preview.data[i + 1]; b += preview.data[i + 2]; n++;
    }
  }
  return n ? [r / n, g / n, b / n] : null;
}

document.querySelector('[data-wb="shot"]')?.addEventListener('click', () => change({ wb_r: 1, wb_b: 1, temperature: 0, tint: 0 }));
document.querySelector('[data-wb="auto"]')?.addEventListener('click', () => {
  if (preview) change({ ...autoWhite(preview), temperature: 0, tint: 0 });
});
document.querySelector('[data-wb="pick"]')?.addEventListener('click', () => pick('wb'));
document.querySelector('[data-focus]')?.addEventListener('click', () => pick('focus'));

canvas.addEventListener('click', (e) => {
  if (!picking || !preview || panMoved) return;
  const { fx, fy } = frameAt(e);
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return;
  if (picking === 'wb') {
    const c = sampleAt(fx, fy);
    if (!c || Math.max(...c) <= 0.002) { toast('That\'s too dark to judge: pick something lighter.', 'error'); return; }
    if (Math.max(...c) >= 0.98) { toast('That\'s too bright (clipped): pick something a little darker.', 'error'); return; }
    change({ ...neutralFrom(...c), temperature: 0, tint: 0 });
  } else {
    const values = { focus_x: fx, focus_y: fy };
    if (!(APERTURES[Math.round(settings.aperture)] > 0)) toast('Now open the Aperture (f/2.8, f/1.4…) to blur what\'s away from it.');
    change(values);
  }
  pick(null);
});

// endregion

// region 100%: double-click or Z; drag to look around

function toggleZoom(e) {
  if (!preview || !editable) return;
  if (zoom) { setZoom(null); return; }
  const at = e && e.clientX !== undefined ? frameAt(e) : { fx: 0.5, fy: 0.5 };
  setZoom({ cx: at.fx * photo.width, cy: at.fy * photo.height });
}

document.querySelector('[data-zoom]').addEventListener('click', () => toggleZoom());
canvas.addEventListener('dblclick', (e) => { if (!picking) toggleZoom(e); });

let pan = null;
let panMoved = false;
canvas.addEventListener('pointerdown', (e) => {
  panMoved = false;
  if (!zoom || picking || e.button !== 0) return;
  pan = { x: e.clientX, y: e.clientY, cx: zoom.cx, cy: zoom.cy };
  canvas.setPointerCapture(e.pointerId);
  stage.classList.add('dragging');
});
canvas.addEventListener('pointermove', (e) => {
  if (!pan) return;
  const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
  if (Math.abs(dx) + Math.abs(dy) > 3) panMoved = true;
  // Move the drawn picture now; develop the new part on letting go.
  canvas.style.transform = `translate(${dx}px, ${dy}px)`;
});
canvas.addEventListener('pointerup', (e) => {
  if (!pan) return;
  const dpr = window.devicePixelRatio || 1;
  zoom.cx = pan.cx - (e.clientX - pan.x) * dpr;
  zoom.cy = pan.cy - (e.clientY - pan.y) * dpr;
  pan = null;
  stage.classList.remove('dragging');
  if (panMoved) render();
});

// endregion

// region saving

let saveTimer = 0;
let pending = false;
function scheduleSave() {
  if (!editable) return;
  pending = true;
  saveState.textContent = 'Editing…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 500);
}

async function flush() {
  clearTimeout(saveTimer);
  if (!pending) return;
  pending = false;
  try {
    await api('/api/edits', { p: path, settings });
    saveState.textContent = 'Saved';
  } catch (err) {
    pending = true;
    saveState.textContent = 'Not saved';
    toast(err.message, 'error');
  }
}

// Leaving with a change not yet sent: send it on the way out.
window.addEventListener('pagehide', () => {
  if (pending) navigator.sendBeacon('/api/edits', new Blob([JSON.stringify({ p: path, settings })], { type: 'application/json' }));
});

// endregion

// region moving around and keys

async function go(url) {
  if (!url) return;
  await flush();
  location.href = url;
}

document.querySelectorAll('.nav-arrow, .editor-bar a.button').forEach((a) => a.addEventListener('click', (e) => {
  e.preventDefault();
  go(a.getAttribute('href'));
}));

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input:not([type=range]), textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
  const onSlider = e.target.matches('input[type=range]');
  if (e.key === 'ArrowLeft' && !onSlider && !zoom) go(root.dataset.prev);
  else if (e.key === 'ArrowRight' && !onSlider && !zoom) go(root.dataset.next);
  else if (e.key === 'Escape') { if (picking) pick(null); else if (zoom) setZoom(null); else go(root.dataset.back); }
  else if (e.key === '\\' && !e.repeat && editable) setOriginal(true);
  else if ((e.key === 'z' || e.key === 'Z') && editable) toggleZoom();
  else if ((e.key === 'i' || e.key === 'I') && editable) pick('wb');
  else if ((e.key === 'f' || e.key === 'F') && editable) pick('focus');
  else return;
  e.preventDefault();
});
document.addEventListener('keyup', (e) => { if (e.key === '\\' && showOriginal) setOriginal(false); });

// endregion

// region export

/**
 * The whole photo at full size through the same develop step, a strip at a time (a 24 MP photo in floats at once
 * would be several hundred MB), each strip with enough rows around it for the blurs to match across the seams.
 */
async function developFull(onProgress) {
  const W = photo.width, H = photo.height;
  const s = settings;
  const m = reach(s, W, H, shotAperture);
  const headroom = s.highlights < 0 ? headroomOf(preview, s, baseline) : undefined;
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const ctx = out.getContext('2d');
  const rows = Math.max(64, Math.floor(4e6 / W));
  for (let y = 0; y < H; y += rows) {
    const h = Math.min(rows, H - y);
    const ry = Math.max(0, y - m), rh = Math.min(H, y + h + m) - ry;
    const img = await photo.region(0, ry, W, rh);
    const bytes = developImg(img, s, devOpts(img, { scale: 1, offX: 0, offY: ry, headroom }));
    const from = (y - ry) * img.width * 4;
    const part = new ImageData(new Uint8ClampedArray(bytes.buffer, bytes.byteOffset + from, img.width * h * 4), img.width, h);
    ctx.putImageData(part, 0, y);
    onProgress((y + h) / H);
    await new Promise((ok) => setTimeout(ok, 0));   // let the window breathe
  }
  return out;
}

document.querySelector('[data-export]').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  if (!photo) return;
  let to = null;
  if (desktop()) {
    to = await window.phpxe.dialog.save({
      title: 'Export a copy',
      name: root.dataset.exportName,
      path: root.dataset.exportDir,
      filters: [{ name: 'JPEG', extensions: ['jpg', 'jpeg'] }],
    });
    if (!to) return;
    if (!/\.jpe?g$/i.test(to)) to += '.jpg';
  }
  button.disabled = true;
  saveState.textContent = 'Exporting…';
  try {
    await flush();
    const full = await developFull((f) => { saveState.textContent = `Exporting… ${Math.round(f * 100)}%`; });
    const blob = await new Promise((ok) => full.toBlob(ok, 'image/jpeg', 0.92));
    if (!blob) throw new Error('The picture couldn\'t be encoded.');
    if (to) {
      const r = await api('/api/export?' + new URLSearchParams({ p: path, to }), blob);
      toast(`Exported ${r.to.split('/').pop()} (${r.size}).`);
    } else {
      // In a browser: a download.
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = root.dataset.exportName;
      a.click();
    }
    saveState.textContent = 'Exported';
  } catch (err) {
    saveState.textContent = '';
    toast(err.message, 'error');
  } finally {
    button.disabled = false;
  }
});

// endregion

showValues();
open();
