// The library page: sources, the grid, importing from a card, and noticing cards coming and going.
import { api, toast, pickFolder, desktop, load, save } from './ui.js';
import { develop, isDefault } from './develop.js';

const app = document.querySelector('.app');

// Thumbnail size, remembered.
const zoom = document.querySelector('[data-zoom]');
const applyZoom = (v) => { document.documentElement.style.setProperty('--tile', v + 'px'); };
zoom.value = load('xe-photo.zoom', 200);
applyZoom(zoom.value);
zoom.addEventListener('input', () => { applyZoom(zoom.value); save('xe-photo.zoom', Number(zoom.value)); });

// Filters: All / Edited / RAW / Not imported.
const filters = document.querySelectorAll('[data-filter]');
function showOnly(filter) {
  app.dataset.filter = filter;
  filters.forEach((b) => b.classList.toggle('active', b.dataset.filter === filter));
  const match = { all: () => true, edited: (t) => t.classList.contains('edited'), raw: (t) => t.classList.contains('raw'),
    new: (t) => !t.classList.contains('imported') }[filter] || (() => true);
  document.querySelectorAll('.day').forEach((day) => {
    let any = false;
    day.querySelectorAll('.tile').forEach((t) => { const on = match(t); t.hidden = !on; any ||= on; });
    day.hidden = !any;
  });
}
filters.forEach((b) => b.addEventListener('click', () => showOnly(b.dataset.filter)));

// Edited photos: their thumbnails are drawn through the same develop step as the editor.
function developThumb(img) {
  const tile = img.closest('.tile');
  let settings;
  try { settings = JSON.parse(tile.dataset.settings || 'null'); } catch { settings = null; }
  if (!settings || isDefault(settings) || img.dataset.developed) return;
  img.dataset.developed = '1';
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  // A thumbnail is a small view of a photo some 6000 pixels across: sizes in the photo's pixels (sharpening, noise,
  // grain) shrink to match. A RAW file's thumbnail is its camera JPEG: the same settings, without the RAW baseline.
  ctx.putImageData(develop(data, data, settings, null, { scale: Math.min(1, canvas.width / 6000) }), 0, 0);
  canvas.toBlob((blob) => { if (blob) img.src = URL.createObjectURL(blob); }, 'image/jpeg', 0.9);
}
document.querySelectorAll('.tile.edited img').forEach((img) => {
  if (img.complete && img.naturalWidth) developThumb(img);
  else img.addEventListener('load', () => developThumb(img), { once: true });
});

// Cards coming and going: the server says which are in; a new one opens, a removed one sends you back.
let importing = false;
async function watchCards() {
  if (importing || document.hidden) return;
  try {
    const res = await fetch('/api/sources', { cache: 'no-store' });
    const { signature, cards } = await res.json();
    if (signature === app.dataset.signature) return;
    const before = new Set([...document.querySelectorAll('.source [data-eject]')].map((b) => b.dataset.eject));
    const added = cards.find((c) => !before.has(c.id));
    if (added) location.href = '/?source=' + encodeURIComponent(added.id);
    else if (app.dataset.source.startsWith('card-') && !cards.some((c) => c.id === app.dataset.source)) location.href = '/';
    else location.reload();
  } catch { /* the app is closing */ }
}
setInterval(watchCards, 2500);

// Import: every photo on this card that isn't in the library yet, one request each (so it shows progress and
// can stop between two).
const progress = document.querySelector('.progress');
let stop = false;
document.querySelector('[data-cancel-import]')?.addEventListener('click', () => { stop = true; });
document.querySelector('[data-import]')?.addEventListener('click', async (e) => {
  const button = e.currentTarget;
  const todo = [...document.querySelectorAll('.tile:not(.imported)')];
  if (!todo.length) return;
  importing = true;
  stop = false;
  button.disabled = true;
  progress.hidden = false;
  const bar = progress.querySelector('.progress-bar');
  const text = progress.querySelector('.progress-text');
  let done = 0;
  let copied = 0;
  let failed = null;
  for (const tile of todo) {
    if (stop) break;
    text.textContent = `Importing ${done + 1} of ${todo.length}: ${tile.querySelector('.tile-name').textContent}`;
    try {
      const r = await api('/api/import', { p: tile.dataset.path });
      tile.classList.add('imported');
      if (r.status === 'copied') copied++;
    } catch (err) {
      failed = err.message;
      break;
    }
    done++;
    bar.style.width = (100 * done / todo.length) + '%';
  }
  importing = false;
  progress.hidden = true;
  const message = failed ? `Stopped after ${done}: ${failed}` : stop ? `Stopped: ${copied} imported.` : `Imported ${copied} ${copied === 1 ? 'photo' : 'photos'}.`;
  if (desktop() && !failed) window.phpxe.notify('Import finished', message).catch(() => {});
  toast(message, failed ? 'error' : '');
  setTimeout(() => location.reload(), failed ? 4000 : 1200);
});

// Eject a card, add or forget a folder, move the library.
document.addEventListener('click', async (e) => {
  const eject = e.target.closest('[data-eject]');
  const remove = e.target.closest('[data-remove-folder]');
  try {
    if (eject) {
      eject.disabled = true;
      const r = await api('/api/eject', { source: eject.dataset.eject });
      toast(`${r.name} can be taken out.`);
      setTimeout(() => { location.href = '/'; }, 1200);
    } else if (remove) {
      await api('/api/folders/remove', { id: remove.dataset.removeFolder });
      location.href = '/';
    } else if (e.target.closest('[data-add-folder]')) {
      const path = await pickFolder('Show a folder of photos');
      if (!path) return;
      const r = await api('/api/folders', { path });
      location.href = '/?source=' + encodeURIComponent(r.source.id);
    } else if (e.target.closest('[data-change-library]')) {
      const path = await pickFolder('Import photos into');
      if (!path) return;
      await api('/api/library', { path });
      location.href = '/?source=library';
    }
  } catch (err) {
    if (eject) eject.disabled = false;
    toast(err.message, 'error');
  }
});
