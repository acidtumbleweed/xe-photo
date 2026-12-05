// The editor: the photo on a canvas, developed live as the sliders move; edits saved as settings (never the file);
// Before, Reset, Export, and ← → to move through the source's photos.
import { api, toast, desktop } from './ui.js';
import { develop, drawFitted, drawHistogram, clean, DEFAULTS } from './develop.js';

const root = document.querySelector('.editor');
const stage = document.querySelector('.stage');
const canvas = document.querySelector('canvas.picture');
const histCanvas = document.querySelector('canvas.histogram');
const loading = document.querySelector('.loading');
const saveState = document.querySelector('.save-state');
const raw = root.dataset.raw === '1';
const path = root.dataset.path;
const sliders = [...document.querySelectorAll('.slider input[type=range]')];

let settings = clean(JSON.parse(root.dataset.settings || '{}'));
let picture = null;   // the decoded photo (an <img>, full size, the right way up)
let base = null;      // ImageData of the photo at preview size
let showOriginal = false;

if (raw) {
  document.querySelectorAll('.panel fieldset').forEach((f) => { f.disabled = true; });
  document.querySelectorAll('[data-export], [data-reset-all], [data-before]').forEach((b) => { b.disabled = true; });
}

// region showing it

function fitBase() {
  if (!picture) return;
  const dpr = window.devicePixelRatio || 1;
  const box = stage.getBoundingClientRect();
  // At most the stage's size in device pixels (a sharp preview), and never more than 2560 (fast sliders).
  const scale = Math.min(1, (box.width - 32) * dpr / picture.naturalWidth, (box.height - 32) * dpr / picture.naturalHeight);
  const side = Math.min(2560, Math.max(64, Math.round(Math.max(picture.naturalWidth, picture.naturalHeight) * scale)));
  const fitted = drawFitted(picture, side);
  base = fitted.getContext('2d').getImageData(0, 0, fitted.width, fitted.height);
  canvas.width = fitted.width;
  canvas.height = fitted.height;
  canvas.style.width = fitted.width / dpr + 'px';
  canvas.style.height = fitted.height / dpr + 'px';
  render();
}

let frame = 0;
function render() {
  if (!base || frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const out = new ImageData(base.width, base.height);
    const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    develop(base, out, showOriginal ? DEFAULTS : settings, hist);
    canvas.getContext('2d').putImageData(out, 0, 0);
    drawHistogram(histCanvas, hist);
  });
}

async function open() {
  const img = new Image();
  img.decoding = 'async';
  img.src = root.dataset.image;
  try {
    await img.decode();
  } catch {
    loading.textContent = 'This photo couldn\'t be opened.';
    return;
  }
  picture = img;
  loading.hidden = true;
  fitBase();
}

new ResizeObserver(() => fitBase()).observe(stage);

// endregion

// region sliders

function format(key, v) {
  if (key === 'exposure') return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2) + ' EV';
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(Math.round(v));
}

function showValues() {
  for (const s of sliders) {
    s.value = settings[s.name];
    document.getElementById('o-' + s.name).textContent = format(s.name, settings[s.name]);
    s.closest('.slider').classList.toggle('changed', settings[s.name] !== Number(s.dataset.default));
  }
}

function change(key, value) {
  settings = { ...settings, [key]: value };
  showValues();
  render();
  scheduleSave();
}

for (const s of sliders) {
  s.addEventListener('input', () => change(s.name, Number(s.value)));
  // Double-click the slider or its label: back to the default.
  const reset = () => change(s.name, Number(s.dataset.default));
  s.addEventListener('dblclick', reset);
  s.closest('.slider').querySelector('label').addEventListener('dblclick', reset);
}

document.querySelector('[data-reset-all]').addEventListener('click', () => {
  settings = { ...DEFAULTS };
  showValues();
  render();
  scheduleSave();
});

// Before: hold the button (or \) to see the original.
const before = document.querySelector('[data-before]');
const setOriginal = (on) => { showOriginal = on; before.classList.toggle('active', on); render(); };
before.addEventListener('pointerdown', () => setOriginal(true));
['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => before.addEventListener(ev, () => { if (showOriginal) setOriginal(false); }));

// endregion

// region saving

let saveTimer = 0;
let pending = false;
function scheduleSave() {
  if (raw) return;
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

// region moving around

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
  if (e.key === 'ArrowLeft' && !e.target.matches('input[type=range]')) go(root.dataset.prev);
  else if (e.key === 'ArrowRight' && !e.target.matches('input[type=range]')) go(root.dataset.next);
  else if (e.key === 'Escape') go(root.dataset.back);
  else if (e.key === '\\' && !e.repeat && !raw) setOriginal(true);
  else return;
  e.preventDefault();
});
document.addEventListener('keyup', (e) => { if (e.key === '\\' && showOriginal) setOriginal(false); });

// endregion

// region export

document.querySelector('[data-export]').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  if (!picture) return;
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
    // The whole photo, full size, through the same develop step as the preview.
    const full = document.createElement('canvas');
    full.width = picture.naturalWidth;
    full.height = picture.naturalHeight;
    const ctx = full.getContext('2d');
    ctx.drawImage(picture, 0, 0);
    const data = ctx.getImageData(0, 0, full.width, full.height);
    ctx.putImageData(develop(data, data, settings), 0, 0);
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
