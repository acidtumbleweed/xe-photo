// The editor: the photo on a canvas, developed live as the settings change; edits saved as settings (never the file).
// A JPEG is worked on as the browser decodes it; a RAW file from its sensor data (GET /raw: half size for the view,
// full size when zoomed past 50% and for the export), with the headroom a JPEG doesn't have.
//
// Developing happens in a worker (develop-worker.js), one picture at a time, always with the latest settings, so the
// window never waits. The view: Fit, or a zoom level (device pixels per photo pixel) around a centre; the wheel zooms
// around the pointer, a drag moves the photo, and until the new pixels arrive the old ones are moved and scaled.
import { api, toast, desktop } from './ui.js';
import { makeDeveloper, openPhoto, developWhole, jpegOf } from './photo.js';
import {
  DEFAULTS, APERTURES, TEMPLATES, HIDDEN, RAW_BASELINE, clean, resolve, shrinkImg, reach, headroomOf, neutralFrom,
  autoWhite, drawHistogram,
} from './develop.js';

const root = document.querySelector('.editor');
const stage = document.querySelector('.stage');
const canvas = document.querySelector('canvas.picture');
// The whole photo as last developed at Fit, behind the sharp part when zoomed: no empty edges while new pixels come.
const backdrop = document.querySelector('canvas.backdrop');
const histCanvas = document.querySelector('canvas.histogram');
const loading = document.querySelector('.loading');
const hint = document.querySelector('.stage-hint');
const focusMark = document.querySelector('.focus-mark');
const saveState = document.querySelector('.save-state');
const zoomSelect = document.querySelector('[data-zoom-level]');
const path = root.dataset.path;
const flag = (v) => v === '1' || v === 'true';
const editable = flag(root.dataset.editable);
const rawUrl = root.dataset.rawData || '';           // set for a RAW file we can decode
const fromRaw = rawUrl !== '';
const baseline = fromRaw ? RAW_BASELINE : 0;
const shotAperture = Number(root.dataset.aperture) || 0;
const sliders = [...document.querySelectorAll('.slider input[type=range]:not([data-template-amount])')];
const ZOOMS = [0.25, 0.5, 1, 2, 4];
const MAX_ZOOM = 8;

let settings = clean(JSON.parse(root.dataset.settings || '{}'));
let ownTemplates = (() => { try { return JSON.parse(root.dataset.templates || '[]'); } catch { return []; } })();
let showOriginal = false;

let photo = null;         // { width, height, fitted(side), region(x, y, w, h, scale) }
let preview = null;       // Img at the Fit size
let dragImg = null;       // a smaller one, drawn while a slider is moving at Fit
let dragging = false;     // a slider being dragged
let view = { fit: true, level: 1, cx: 0, cy: 0 };   // level = device pixels per photo pixel
let drawn = null;         // what the canvas shows: { x0, y0, w, h } of the photo, at `level`

if (!editable) {
  document.querySelector('.panel').classList.add('locked');
  document.querySelectorAll('[data-export], [data-reset-all], [data-before], .zoom-control button, .zoom-control select').forEach((b) => { b.disabled = true; });
}

const dpr = () => window.devicePixelRatio || 1;

// region developing (in a worker; on this thread if workers can't start)

const worker = makeDeveloper();

// endregion

// region loading

async function open() {
  try {
    photo = await openPhoto({
      image: root.dataset.image, raw: rawUrl,
      onStatus: (text) => {
        // Before the picture is up the loading line says it; later (the full-size RAW) the hint on the stage.
        if (!photo) { if (text) loading.textContent = text; return; }
        hint.textContent = text || '';
        hint.hidden = !text;
      },
    });
  } catch (err) {
    loading.textContent = err.message || 'This photo couldn\'t be opened.';
    return;
  }
  loading.hidden = true;
  fitPreview();
}

// endregion

// region the view

function fitLevel() { return preview ? preview.width / photo.width : 1; }

function fitPreview() {
  if (!photo) return;
  const box = stage.getBoundingClientRect();
  // At most the stage's size in device pixels (sharp), and never more than 2200 (quick to develop).
  const scale = Math.min(1, (box.width - 32) * dpr() / photo.width, (box.height - 32) * dpr() / photo.height);
  const side = Math.min(2200, Math.max(64, Math.round(Math.max(photo.width, photo.height) * scale)));
  preview = photo.fitted(side);
  dragImg = shrinkImg(preview, Math.min(900, side));
  worker.set('fit', preview);
  worker.set('drag', dragImg);
  regionKey = '';
  if (view.fit) setView({ fit: true });
  else render();
}

/** Changes the view; the current pixels are moved and scaled to match at once, the new ones follow. */
function setView(v) {
  if (!photo || !preview) return;
  const fit = fitLevel();
  let level = v.fit ? fit : Math.min(MAX_ZOOM, Math.max(fit, v.level ?? view.level));
  const isFit = v.fit || level <= fit * 1.001;
  if (isFit) level = fit;
  view = { fit: isFit, level, cx: v.cx ?? view.cx, cy: v.cy ?? view.cy };
  clampView();
  stage.classList.toggle('zoomed', !isFit);
  stage.classList.toggle('pixels', level >= 2);
  showZoom();
  placeDrawn();
  render();
}

/** The photo's part the view shows: { x0, y0, w, h } in its pixels. */
function viewRect() {
  const box = stage.getBoundingClientRect();
  const w = Math.min(photo.width, box.width * dpr() / view.level);
  const h = Math.min(photo.height, box.height * dpr() / view.level);
  return { x0: view.cx - w / 2, y0: view.cy - h / 2, w, h };
}

function clampView() {
  if (view.fit) { view.cx = photo.width / 2; view.cy = photo.height / 2; return; }
  const r = viewRect();
  view.cx = Math.min(photo.width - r.w / 2, Math.max(r.w / 2, view.cx));
  view.cy = Math.min(photo.height - r.h / 2, Math.max(r.h / 2, view.cy));
}

/** Where a photo point is on the stage (CSS pixels from the stage's top-left), for the current view. */
function toStage(px, py) {
  const box = stage.getBoundingClientRect();
  return [box.width / 2 + (px - view.cx) * view.level / dpr(), box.height / 2 + (py - view.cy) * view.level / dpr()];
}
/** The photo point under a pointer event. */
function toPhoto(e) {
  const box = stage.getBoundingClientRect();
  return [view.cx + (e.clientX - box.left - box.width / 2) * dpr() / view.level,
    view.cy + (e.clientY - box.top - box.height / 2) * dpr() / view.level];
}

/** Positions the canvas (whatever it last drew) where the current view puts that part of the photo. */
function placeDrawn() {
  if (!drawn) return;
  place(backdrop, { x0: 0, y0: 0, w: photo.width, h: photo.height });
  backdrop.hidden = view.fit;
  place(canvas, drawn);
  placeFocusMark();
}

function place(el, part) {
  if (!el.width) return;
  const [left, top] = toStage(part.x0, part.y0);
  const cssW = part.w * view.level / dpr(), cssH = part.h * view.level / dpr();
  el.style.width = el.width / dpr() + 'px';
  el.style.height = el.height / dpr() + 'px';
  const sx = cssW / (el.width / dpr()), sy = cssH / (el.height / dpr());
  el.style.transform = `translate(${left}px, ${top}px) scale(${sx}, ${sy})`;
}

function showZoom() {
  const fit = fitLevel();
  const pct = (l) => Math.round(l * 100) + '%';
  const opts = [['fit', `Fit (${pct(fit)})`], ...ZOOMS.filter((z) => z > fit * 1.01).map((z) => [String(z), pct(z)])];
  if (!view.fit && !ZOOMS.includes(view.level)) opts.push([String(view.level), pct(view.level)]);
  opts.sort((a, b) => (a[0] === 'fit' ? -1 : b[0] === 'fit' ? 1 : Number(a[0]) - Number(b[0])));
  zoomSelect.innerHTML = '';
  for (const [value, label] of opts) zoomSelect.add(new Option(label, value));
  zoomSelect.value = view.fit ? 'fit' : String(view.level);
}

zoomSelect.addEventListener('change', () => {
  const v = zoomSelect.value;
  setView(v === 'fit' ? { fit: true } : { level: Number(v) });
  zoomSelect.blur();
});

/** Zooms by `factor` keeping the photo point under (clientX, clientY) where it is (the stage's middle without). */
function zoomBy(factor, e = null) {
  if (!preview || !editable) return;
  const level = Math.min(MAX_ZOOM, Math.max(fitLevel(), view.level * factor));
  if (!e) { setView({ level, fit: false }); return; }
  const [px, py] = toPhoto(e);
  const box = stage.getBoundingClientRect();
  const ox = (e.clientX - box.left - box.width / 2) * dpr(), oy = (e.clientY - box.top - box.height / 2) * dpr();
  setView({ level, fit: false, cx: px - ox / level, cy: py - oy / level });
}
/** The next level up or down the steps (Fit, 25%, 50%, 100%, 200%, 400%). */
function zoomStep(dir) {
  const fit = fitLevel();
  const steps = [fit, ...ZOOMS.filter((z) => z > fit * 1.01), MAX_ZOOM];
  const now = view.level;
  const to = dir > 0 ? steps.find((z) => z > now * 1.01) : [...steps].reverse().find((z) => z < now * 0.99);
  if (to === undefined) return;
  setView(to <= fit * 1.001 ? { fit: true } : { level: to, fit: false });
}

document.querySelector('[data-zoom-in]').addEventListener('click', () => zoomStep(1));
document.querySelector('[data-zoom-out]').addEventListener('click', () => zoomStep(-1));

stage.addEventListener('wheel', (e) => {
  if (!preview || !editable) return;
  e.preventDefault();
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
  zoomBy(Math.exp(-dy * 0.0018), e);
}, { passive: false });

new ResizeObserver(() => { if (photo) fitPreview(); }).observe(stage);

// endregion

// region drawing

let busy = false;
let again = false;
let regionKey = '';

function render() {
  if (!preview) return;
  if (busy) { again = true; return; }
  busy = true;
  again = false;
  draw().catch((err) => toast(err.message, 'error')).finally(() => {
    busy = false;
    if (again) render();
  });
}

async function draw() {
  const s = showOriginal ? DEFAULTS : settings;
  const base = { fullW: photo.width, fullH: photo.height, shotAperture, baseline };
  if (view.fit) {
    const small = dragging && dragImg !== preview;
    const img = small ? dragImg : preview;
    const r = await worker.develop(small ? 'drag' : 'fit', s, { ...base, scale: img.width / photo.width }, true);
    if (!view.fit) return;
    paint(r, { x0: 0, y0: 0, w: photo.width, h: photo.height });
    backdrop.width = canvas.width;
    backdrop.height = canvas.height;
    backdrop.getContext('2d').drawImage(canvas, 0, 0);
    drawHistogram(histCanvas, r.histogram);
    return;
  }
  // Zoomed: the part in view (with what the blurs need around it), at the view's scale up to 100%.
  const v = { ...view };
  const rect = viewRect();
  const scale = Math.min(1, v.level);
  const m = reach(s, photo.width, photo.height, shotAperture);
  const x0 = Math.max(0, Math.floor(rect.x0)), y0 = Math.max(0, Math.floor(rect.y0));
  const x1 = Math.min(photo.width, Math.ceil(rect.x0 + rect.w)), y1 = Math.min(photo.height, Math.ceil(rect.y0 + rect.h));
  const rx = Math.max(0, x0 - m), ry = Math.max(0, y0 - m);
  const rw = Math.min(photo.width, x1 + m) - rx, rh = Math.min(photo.height, y1 + m) - ry;
  const key = [rx, ry, rw, rh, scale, photo.width].join(',');
  let img = null;
  if (key !== regionKey) {
    img = await photo.region(rx, ry, rw, rh, scale);
    worker.set('view', img);
    regionKey = key;
    regionSize = [img.width, img.height];
  }
  const [iw, ih] = regionSize;
  const sx = iw / rw;
  const headroom = s.highlights < 0 ? headroomOf(preview, s, baseline) : undefined;
  const r = await worker.develop('view', s, { ...base, scale: sx, offX: rx, offY: ry, headroom }, false);
  if (view.fit) return;
  // Only the part in view goes on the canvas.
  const cx = Math.round((x0 - rx) * sx), cy = Math.round((y0 - ry) * sx);
  const cw = Math.max(1, Math.min(iw - cx, Math.round((x1 - x0) * sx))), ch = Math.max(1, Math.min(ih - cy, Math.round((y1 - y0) * sx)));
  const out = new ImageData(cw, ch);
  for (let y = 0; y < ch; y++) {
    const from = ((y + cy) * iw + cx) * 4;
    out.data.set(r.bytes.subarray(from, from + cw * 4), y * cw * 4);
  }
  paint({ bytes: out.data, width: cw, height: ch }, { x0, y0, w: x1 - x0, h: y1 - y0 });
}
let regionSize = [0, 0];

function paint(r, part) {
  if (canvas.width !== r.width || canvas.height !== r.height) {
    canvas.width = r.width;
    canvas.height = r.height;
  }
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.bytes.buffer, r.bytes.byteOffset, r.width * r.height * 4), r.width, r.height), 0, 0);
  drawn = part;
  placeDrawn();
}

function placeFocusMark() {
  const s = resolve(settings);
  focusMark.hidden = !photo || showOriginal || !(APERTURES[Math.round(s.aperture)] > 0);
  if (focusMark.hidden) return;
  const [x, y] = toStage(s.focus_x * photo.width, s.focus_y * photo.height);
  // The sharp zone's middle (develop.js lensBlur: r0 + half the ramp, as a fraction of the diagonal).
  const k = s.focus_size / 100;
  const d = 2 * (0.03 + k * 0.45 + (0.12 + k * 0.25) / 2) * Math.hypot(photo.width, photo.height) * view.level / dpr();
  Object.assign(focusMark.style, { left: x + 'px', top: y + 'px', width: d + 'px', height: d + 'px' });
}

// endregion

// region settings and the panel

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
    case 'toning_hue': return Math.round(v) + '°';
    case 'focus_size': case 'vignette_mid': case 'vignette_feather': return Math.round(v) + '%';
    case 'sharpen': case 'sharpen_masking': case 'noise': case 'noise_colour': case 'grain': case 'toning': return String(Math.round(v));
    default: return sign(v) + Math.abs(Math.round(v));
  }
}

/** The track's filled part: from the default to the value (so a ±100 slider fills out from its middle). */
function fill(input, value, def) {
  const min = Number(input.min), max = Number(input.max);
  const p = (v) => ((v - min) / (max - min)) * 100 + '%';
  const [a, b] = value < def ? [value, def] : [def, value];
  input.style.setProperty('--from', p(a));
  input.style.setProperty('--to', p(b));
}

const sections = [...document.querySelectorAll('.section')];
// The settings each section's ↺ puts back (its sliders and the ones a tool sets).
const TOOL_KEYS = { Colour: ['wb_r', 'wb_b'], Lens: ['focus_x', 'focus_y'] };
const sectionKeys = (sec) => [...sec.querySelectorAll('.slider input[name]')].map((i) => i.name).concat(TOOL_KEYS[sec.dataset.section] || []);

function showValues() {
  for (const s of sliders) {
    const v = settings[s.name], def = Number(s.dataset.default);
    s.value = v;
    document.getElementById('o-' + s.name).textContent = format(s.name, v);
    s.closest('.slider').classList.toggle('changed', v !== def);
    fill(s, v, def);
  }
  const wbShot = settings.wb_r === 1 && settings.wb_b === 1 && !settings.temperature && !settings.tint;
  document.querySelector('[data-wb="shot"]')?.classList.toggle('active', wbShot);
  for (const sec of sections) {
    const name = sec.dataset.section;
    const changed = name === 'Templates' ? !!settings.template
      : sectionKeys(sec).some((k) => settings[k] !== DEFAULTS[k]);
    sec.classList.toggle('changed', changed);
  }
  showTemplate();
}

function change(values) {
  settings = clean({ ...settings, ...values });
  showValues();
  render();
  scheduleSave();
}

for (const s of sliders) {
  s.addEventListener('input', () => change({ [s.name]: Number(s.value) }));
  // While dragging at Fit, the smaller picture keeps up; the full one is drawn on letting go.
  s.addEventListener('pointerdown', () => { dragging = true; });
  // Double-click the slider or its label: back to the default.
  const reset = () => change({ [s.name]: Number(s.dataset.default) });
  s.addEventListener('dblclick', reset);
  s.closest('.slider').querySelector('label').addEventListener('dblclick', reset);
}
const stopDragging = () => { if (dragging) { dragging = false; render(); } };
window.addEventListener('pointerup', stopDragging);
window.addEventListener('pointercancel', stopDragging);

document.querySelector('[data-reset-all]').addEventListener('click', () => { activeTemplate = null; change({ ...DEFAULTS, template: null }); });

// Sections: open or shut by a click on the heading, remembered; ↺ puts that section back.
const OPEN_DEFAULT = { AI: true, Templates: true, Light: true, Colour: true };
const openState = (() => { try { return JSON.parse(localStorage.getItem('xp-photo-sections') || '{}'); } catch { return {}; } })();
for (const sec of sections) {
  const name = sec.dataset.section;
  sec.open = openState[name] ?? !!OPEN_DEFAULT[name];
  sec.addEventListener('toggle', () => {
    openState[name] = sec.open;
    try { localStorage.setItem('xp-photo-sections', JSON.stringify(openState)); } catch { /* private window */ }
  });
  sec.querySelector('[data-section-reset]')?.addEventListener('click', (e) => {
    e.preventDefault();   // not a toggle of the section
    change(Object.fromEntries(sectionKeys(sec).map((k) => [k, DEFAULTS[k]])));
  });
}

// Before: hold the button (or \) to see the original.
const before = document.querySelector('[data-before]');
const setOriginal = (on) => { showOriginal = on; before.classList.toggle('active', on); render(); placeFocusMark(); };
before.addEventListener('pointerdown', () => setOriginal(true));
['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => before.addEventListener(ev, () => { if (showOriginal) setOriginal(false); }));

// endregion

// region templates: a set of settings applied by an amount (0% = the default, 100% = the template's values)

const list = document.querySelector('[data-templates-list]');
const amountRow = document.querySelector('.template-amount');
const amount = document.querySelector('[data-template-amount]');
const deleteButton = document.querySelector('[data-template-delete]');
const saveForm = document.querySelector('[data-template-save]');
// The chosen template stays chosen at 0% (the photo's settings drop it, the panel doesn't).
let activeTemplate = settings.template ? { name: settings.template.name, values: settings.template.values } : null;

function allTemplates() {
  return [
    ...Object.entries(TEMPLATES).map(([name, values]) => ({ name, values, builtin: true })),
    ...ownTemplates.map((t) => ({ ...t, builtin: false })),
  ];
}

function drawTemplates() {
  list.innerHTML = '';
  for (const t of allTemplates()) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = t.name;
    b.title = (t.builtin ? '' : 'Your template · ') + Object.keys(t.values).length + ' settings';
    b.classList.toggle('own', !t.builtin);
    b.addEventListener('click', () => {
      const same = activeTemplate && activeTemplate.name === t.name;
      activeTemplate = { name: t.name, values: t.values };
      const pct = same ? Number(amount.value) : 100;
      change({ template: { name: t.name, amount: pct, values: t.values } });
      offerFocus();
    });
    list.append(b);
  }
  showTemplate();
}

function showTemplate() {
  const name = activeTemplate?.name;
  for (const b of list.children) b.classList.toggle('active', b.textContent === name);
  amountRow.hidden = !activeTemplate;
  const pct = settings.template ? settings.template.amount : 0;
  amount.value = pct;
  fill(amount, pct, 0);
  document.getElementById('o-template-amount').textContent = Math.round(pct) + '%';
  amountRow.classList.toggle('changed', pct > 0);
  deleteButton.hidden = !activeTemplate || !ownTemplates.some((t) => t.name === name);
}

amount.addEventListener('input', () => {
  if (activeTemplate) change({ template: { ...activeTemplate, amount: Number(amount.value) } });
});
amount.addEventListener('pointerdown', () => { dragging = true; });
amount.addEventListener('dblclick', () => { if (activeTemplate) change({ template: { ...activeTemplate, amount: 100 } }); });
document.querySelector('[data-template-none]').addEventListener('click', (e) => {
  e.preventDefault();
  activeTemplate = null;
  change({ template: null });
});

// Save: what the photo looks like now (its settings with the template mixed in), minus white balance and focus.
document.querySelector('[data-template-save-open]').addEventListener('click', () => {
  saveForm.hidden = false;
  saveForm.name.value = activeTemplate && !TEMPLATES[activeTemplate.name] ? activeTemplate.name : '';
  saveForm.name.focus();
});
document.querySelector('[data-template-save-cancel]').addEventListener('click', () => { saveForm.hidden = true; });
/** Saves what the photo looks like now as the person's own template, and the photo then uses it at 100%. */
async function saveTemplate(name) {
  const now = resolve(settings);
  const values = Object.fromEntries(Object.keys(DEFAULTS).filter((k) => !HIDDEN.includes(k) && now[k] !== DEFAULTS[k]).map((k) => [k, now[k]]));
  const r = await api('/api/templates', { name, values });
  ownTemplates = r.templates;
  // The photo now uses it, at 100%, in place of its own settings for those keys.
  activeTemplate = { name: r.template.name, values: r.template.values };
  const reset = Object.fromEntries(Object.keys(r.template.values).map((k) => [k, DEFAULTS[k]]));
  change({ ...reset, template: { ...activeTemplate, amount: 100 } });
  drawTemplates();
  return r.template;
}

saveForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const t = await saveTemplate(saveForm.name.value);
    saveForm.hidden = true;
    toast(`Saved the template “${t.name}”.`);
  } catch (err) {
    toast(err.message, 'error');
  }
});
deleteButton.addEventListener('click', async () => {
  const t = ownTemplates.find((x) => x.name === activeTemplate?.name);
  if (!t) return;
  try {
    const r = await api('/api/templates/delete', { id: t.id });
    ownTemplates = r.templates;
    // Photos keep their own copy of its values: this one too.
    drawTemplates();
    toast(`Deleted the template “${t.name}” (photos edited with it keep their look).`);
  } catch (err) {
    toast(err.message, 'error');
  }
});

drawTemplates();

// endregion

// region ask AI: xe-agent (the person's own agents) sees the photo as it looks now and moves the settings,
// or gives feedback on it (which changes nothing)

const aiSection = document.querySelector('.section.ai');
const aiForm = document.querySelector('[data-ai-form]');
const aiState = document.querySelector('[data-ai-state]');
const aiBusy = document.querySelector('[data-ai-busy]');
const aiLog = document.querySelector('[data-ai-log]');
const aiButtons = [...aiSection.querySelectorAll('button')];
const aiHistory = [];   // earlier turns, so "a bit more" means something
let aiWorking = false;

const labelOf = (key) => document.querySelector(`label[for="s-${key}"] span`)?.textContent || key;

function aiShowState(state) {
  aiState.textContent = state.message || '';
  aiState.hidden = !state.message;
  // Pending: asking still works (it tells them where to allow it); not running or blocked: nothing to ask.
  const off = !state.running || state.status === 'blocked' || !state.vision;
  for (const b of aiButtons) b.disabled = off || aiWorking || !editable;
}

async function aiCheck() {
  try {
    const r = await fetch('/api/ai', { cache: 'no-store' });
    aiShowState(await r.json());
  } catch { /* closing */ }
}

/** The photo as it looks now (the whole frame), at most 1024 px across, as base64 JPEG. */
async function snapshot() {
  const src = view.fit ? canvas : backdrop;
  const k = Math.min(1, 1024 / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(src.width * k));
  c.height = Math.max(1, Math.round(src.height * k));
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  const blob = await jpegOf(c, 0.85);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function changeChips(changes) {
  const box = el('div', 'ai-changes');
  for (const [k, v] of Object.entries(changes)) {
    if (k === 'focus_y') continue;   // the focus point is one chip
    const chip = el('span');
    if (k === 'focus_x') chip.append(el('b', '', 'Focus point'), ' placed');
    else chip.append(labelOf(k) + ' ', el('b', '', format(k, v)));
    box.append(chip);
  }
  return box;
}

/** Applies changes the way a slider would, and returns how to put things back. */
function applyChanges(changes) {
  const before = { settings: { ...settings }, template: activeTemplate };
  change(changes);
  if ('focus_x' in changes) showFocusMark();
  else if ('aperture' in changes) offerFocus();
  return () => {
    if (picking === 'focus') pick(null);
    activeTemplate = before.template;
    change({ ...before.settings, template: before.settings.template ?? null });
    drawTemplates();
    if (!blurs()) focusOffered = false;   // back at As shot: it may ask again
  };
}

/** For an answer that blurs the background: put the focus somewhere else by hand. */
function moveFocusButton() {
  const b = el('button', 'link-button', 'Move focus');
  b.type = 'button';
  b.title = 'Then click what should stay sharp (F)';
  b.addEventListener('click', () => { if (picking !== 'focus') pick('focus'); });
  return b;
}

function suggestionCard(sg, turn) {
  const card = el('div', 'ai-suggestion');
  const h = el('h4');
  const apply = el('button', '', 'Apply');
  apply.type = 'button';
  h.append(el('span', '', sg.title), apply);
  card.append(h);
  if (sg.why) card.append(el('p', '', sg.why));
  card.append(changeChips(sg.changes));
  const move = 'aperture' in sg.changes || 'focus_x' in sg.changes ? moveFocusButton() : null;
  if (move) { move.hidden = true; card.append(move); }
  let undo = null;
  apply.addEventListener('click', () => {
    if (move) move.hidden = !!undo;
    if (undo) { undo(); undo = null; apply.textContent = 'Apply'; card.classList.remove('applied'); return; }
    // One suggestion at a time: undo another one applied from this answer first.
    turn.querySelector('.ai-suggestion.applied button')?.click();
    undo = applyChanges(sg.changes);
    apply.textContent = 'Undo';
    card.classList.add('applied');
  });
  return card;
}

/** Feedback's parts under the reply: what works, what to improve, what to try next time (empty ones left out). */
function feedbackPoints(r) {
  const box = el('div', 'ai-feedback');
  const part = (title, items) => {
    if (!items.length) return;
    const ul = el('ul');
    ul.append(...items);
    box.append(el('h4', '', title), ul);
  };
  part('What works', r.strengths.map((s) => el('li', '', s)));
  part('To improve', r.improvements.map(({ title, advice }) => {
    const li = el('li');
    if (title) li.append(el('b', '', title), ': ');
    li.append(advice);
    return li;
  }));
  part('Next time', r.next_time ? [el('li', '', r.next_time)] : []);
  if (r.suggestions.length) box.append(el('h4', '', 'Edits to try'));
  return box;
}

/** What each way of asking is called in the log, and what it says without words of the person's. */
const AI_MODES = {
  edit: { who: 'You', ask: '', reply: 'Done.' },
  suggest: { who: 'Suggest', ask: 'looks for this photo', reply: 'Some looks to try:' },
  feedback: { who: 'Feedback', ask: 'on this photo', reply: '' },
};

/** An answer as a line of the conversation, so a follow-up knows what was said. */
function aiRemember(r) {
  const changes = Object.entries(r.changes ?? {}).map(([k, v]) => `${k}=${v}`).join(', ');
  return r.reply + (changes ? ` [Set: ${changes}]` : '')
    + (r.improvements?.length ? ' [To improve: ' + r.improvements.map((x) => `${x.title}: ${x.advice}`).join(' ') + ']' : '')
    + (r.strengths?.length ? ' [What works: ' + r.strengths.join(' ') + ']' : '')
    + (r.next_time ? ` [Next time: ${r.next_time}]` : '')
    + (r.suggestions.length ? ' [Suggested: ' + r.suggestions.map((x) => x.title).join(', ') + ']' : '');
}

async function askAi(mode) {
  if (aiWorking || !photo) return;
  const prompt = aiForm.prompt.value.trim();
  if (mode === 'edit' && !prompt) { aiForm.prompt.focus(); return; }
  aiWorking = true;
  aiButtons.forEach((b) => { b.disabled = true; });
  aiBusy.textContent = 'Asking your agent… (xe-agent may ask you to approve it in its own window)';
  aiBusy.hidden = false;
  const turn = el('div', 'ai-turn');
  const ask = el('p', 'ai-ask');
  ask.append(el('b', '', AI_MODES[mode].who), ': ' + (prompt || AI_MODES[mode].ask));
  turn.append(ask);
  try {
    await flush();
    const r = await api(mode === 'feedback' ? '/api/ai/feedback' : '/api/ai/edit', { p: path, mode, prompt, settings, image: await snapshot(), history: aiHistory });
    turn.append(el('p', 'ai-reply', r.reply || AI_MODES[mode].reply));
    if (mode === 'feedback') turn.append(feedbackPoints(r));
    const changed = Object.keys(r.changes ?? {}).length > 0;
    let saved = null;
    let undo = null;
    if (changed) {
      undo = applyChanges(r.changes);
      turn.append(changeChips(r.changes));
    }
    if (r.template) {
      try {
        saved = await saveTemplate(r.template);
      } catch (err) {
        turn.append(el('p', 'ai-reply error', 'Couldn\'t save the template: ' + err.message));
      }
    }
    if (r.suggestions.length) {
      const box = el('div', 'ai-suggestions');
      for (const sg of r.suggestions) box.append(suggestionCard(sg, turn));
      turn.append(box);
    }
    const meta = el('div', 'ai-meta');
    if (undo) {
      const b = el('button', 'link-button', 'Undo');
      b.type = 'button';
      const move = 'aperture' in r.changes || 'focus_x' in r.changes ? moveFocusButton() : null;
      b.addEventListener('click', () => { undo(); b.remove(); move?.remove(); });
      meta.append(b);
      if (move) meta.append(move);
    }
    if (saved) meta.append(el('span', '', `Saved as the template “${saved.name}”`));
    meta.append(el('span', '', [r.agent, r.effort].filter(Boolean).join(' · ')));
    turn.append(meta);
    aiHistory.push({
      ask: { edit: '', suggest: 'Suggest looks. ', feedback: 'Give me feedback on this photo. ' }[mode] + prompt,
      reply: aiRemember(r),
    });
    if (mode !== 'suggest') aiForm.prompt.value = '';
  } catch (err) {
    turn.append(el('p', 'ai-reply error', err.message));
  } finally {
    aiLog.prepend(turn);
    aiBusy.hidden = true;
    aiWorking = false;
    aiCheck();
  }
}

aiForm.addEventListener('submit', (e) => { e.preventDefault(); askAi('edit'); });
aiSection.querySelector('[data-ai-suggest]').addEventListener('click', () => askAi('suggest'));
aiSection.querySelector('[data-ai-feedback]').addEventListener('click', () => askAi('feedback'));
aiForm.prompt.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); askAi('edit'); }
});
aiSection.addEventListener('toggle', () => { if (aiSection.open) aiCheck(); });
if (aiSection.open) aiCheck();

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

/** True while the Aperture blurs anything (it's wider than the shot's own). */
function blurs() {
  const n = APERTURES[Math.round(resolve(settings).aperture)];
  return n > 0 && !(shotAperture && n >= shotAperture);
}

/**
 * The background just started to blur: ask what should stay sharp, unless a focus point was already chosen. Once: after
 * Esc it doesn't ask again until the Aperture has been back at As shot.
 */
let focusOffered = false;
function offerFocus() {
  if (!blurs()) {
    if (focusOffered && picking === 'focus') pick(null);
    focusOffered = false;
    return;
  }
  const chosen = settings.focus_x !== DEFAULTS.focus_x || settings.focus_y !== DEFAULTS.focus_y;
  if (chosen || focusOffered || picking) return;
  focusOffered = true;
  pick('focus');
}
document.getElementById('s-aperture')?.addEventListener('change', offerFocus);
amount.addEventListener('change', offerFocus);

/** Shows the ring around what's sharp for a moment (it's also there while the pointer is on the photo). */
let focusTimer = 0;
function showFocusMark() {
  focusMark.classList.add('show');
  clearTimeout(focusTimer);
  focusTimer = setTimeout(() => focusMark.classList.remove('show'), 2500);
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

function pickAt(e) {
  const [px, py] = toPhoto(e);
  const fx = px / photo.width, fy = py / photo.height;
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return;
  if (picking === 'wb') {
    const c = sampleAt(fx, fy);
    if (!c || Math.max(...c) <= 0.002) { toast('That\'s too dark to judge: pick something lighter.', 'error'); return; }
    if (Math.max(...c) >= 0.98) { toast('That\'s too bright (clipped): pick something a little darker.', 'error'); return; }
    change({ ...neutralFrom(...c), temperature: 0, tint: 0 });
  } else {
    if (!(APERTURES[Math.round(resolve(settings).aperture)] > 0)) toast('Now open the Aperture (f/2.8, f/1.4…) to blur what\'s away from it.');
    change({ focus_x: fx, focus_y: fy });
    showFocusMark();
  }
  pick(null);
}

// endregion

// region the mouse on the photo: drag to move it around (zoomed), click to pick, double-click for Fit ↔ 100%

let pan = null;
stage.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !preview || e.target.closest('.nav-arrow')) return;
  pan = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy, moved: false, id: e.pointerId };
});
stage.addEventListener('pointermove', (e) => {
  if (!pan || view.fit) return;
  const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
  if (!pan.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
  if (!pan.moved) { pan.moved = true; stage.setPointerCapture(pan.id); stage.classList.add('dragging'); }
  view.cx = pan.cx - dx * dpr() / view.level;
  view.cy = pan.cy - dy * dpr() / view.level;
  clampView();
  placeDrawn();
  render();
});
const endPan = (e) => {
  if (!pan) return;
  const wasClick = !pan.moved;
  pan = null;
  stage.classList.remove('dragging');
  if (wasClick && picking && e.type === 'pointerup') pickAt(e);
};
stage.addEventListener('pointerup', endPan);
stage.addEventListener('pointercancel', endPan);

stage.addEventListener('dblclick', (e) => {
  if (picking || !preview || !editable || e.target.closest('.nav-arrow')) return;
  if (!view.fit) { setView({ fit: true }); return; }
  const [px, py] = toPhoto(e);
  const box = stage.getBoundingClientRect();
  const ox = (e.clientX - box.left - box.width / 2) * dpr(), oy = (e.clientY - box.top - box.height / 2) * dpr();
  setView({ level: 1, fit: false, cx: px - ox, cy: py - oy });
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
  if (e.target.matches('input:not([type=range]), textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
  const onSlider = e.target.matches('input[type=range]');
  if (e.key === 'ArrowLeft' && !onSlider && view.fit) go(root.dataset.prev);
  else if (e.key === 'ArrowRight' && !onSlider && view.fit) go(root.dataset.next);
  else if (e.key === 'Escape') { if (picking) pick(null); else if (!view.fit) setView({ fit: true }); else go(root.dataset.back); }
  else if (!editable) return;
  else if (e.key === '\\' && !e.repeat) setOriginal(true);
  else if (e.key === 'z' || e.key === 'Z') setView(view.fit ? { level: 1, fit: false } : { fit: true });
  else if (e.key === '+' || e.key === '=') zoomStep(1);
  else if (e.key === '-' || e.key === '_') zoomStep(-1);
  else if (e.key === '0') setView({ fit: true });
  else if (e.key === '1') setView({ level: 1, fit: false });
  else if (e.key === 'i' || e.key === 'I') pick('wb');
  else if (e.key === 'f' || e.key === 'F') pick('focus');
  else return;
  e.preventDefault();
});
document.addEventListener('keyup', (e) => { if (e.key === '\\' && showOriginal) setOriginal(false); });

// endregion

// region export

/** The whole photo at full size, through the same develop step (photo.js developWhole). */
const developFull = (onProgress) => developWhole(photo, settings, worker, { shotAperture, preview, onProgress });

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
    const blob = await jpegOf(full, 0.92);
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
