// The library page: sources, the grid, importing from a card, and noticing cards coming and going.
import { api, toast, pickFolder, desktop, load, save } from './ui.js';
import { develop, isDefault, clean } from './develop.js';
import { makeDeveloper, openPhoto, developWhole, jpegOf } from './photo.js';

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

// region batch: import or export many photos at once, from a plan the person checks (filled in by AI, or by hand)

const batch = document.querySelector('[data-batch]');
const askForm = document.querySelector('[data-batch-ask]');
const plan = document.querySelector('[data-batch-form]');
const aiState = batch.querySelector('[data-ai-state]');
const aiBusy = batch.querySelector('[data-ai-busy]');
const replyEl = batch.querySelector('[data-batch-reply]');
const runButton = batch.querySelector('[data-batch-run]');
const note = batch.querySelector('[data-batch-note]');
const onLibrary = app.dataset.sourceKind === 'library';
const onCard = app.dataset.sourceKind === 'card';

const SCOPES = {
  all: () => true,
  new: (t) => !t.classList.contains('imported'),
  edited: (t) => t.classList.contains('edited'),
  raw: (t) => t.classList.contains('raw'),
  jpeg: (t) => !t.classList.contains('raw'),
};
const tilesIn = (scope) => [...document.querySelectorAll('.tile')].filter(SCOPES[scope] || SCOPES.all);

// What can be done here: the library's photos are imported already; only a card has "not imported yet".
plan.action.querySelector('[value=import]').disabled = onLibrary;
plan.scope.querySelector('[value=new]').hidden = !onCard;
for (const o of plan.scope.options) o.textContent += ` (${tilesIn(o.value).length})`;
plan.action.value = onLibrary ? 'export' : 'import';
plan.folder.value = app.dataset.exports;

/** Shows the fields that matter for this plan and says what Run will do. */
function showPlan() {
  const exporting = plan.action.value === 'export';
  const jpeg = exporting || plan.format.value === 'jpeg';
  if (exporting) plan.format.value = 'jpeg';
  if (!onCard && plan.scope.value === 'new') plan.scope.value = 'all';
  const field = (name) => plan.querySelector(`[data-field=${name}]`);
  field('format').hidden = exporting;
  for (const f of ['quality', 'scale', 'edits']) field(f).hidden = !jpeg;
  field('folder').hidden = !exporting;
  const n = tilesIn(plan.scope.value).length;
  const what = `${n} ${n === 1 ? 'photo' : 'photos'}`;
  runButton.textContent = exporting ? `Export ${what}` : `Import ${what}`;
  runButton.disabled = n === 0 || (!exporting && onLibrary) || (exporting && !plan.folder.value.trim());
  note.textContent = jpeg
    ? `As new JPEGs at ${plan.quality.value}% quality, ${plan.scale.value}% size${plan.apply_edits.checked ? ', with their edits' : ''}.`
    : 'Exact copies, by date, into your library.';
}
plan.addEventListener('input', showPlan);
plan.addEventListener('change', showPlan);

function openBatch() {
  batch.hidden = false;
  showPlan();
  askForm.prompt.focus();
  fetch('/api/ai', { cache: 'no-store' }).then((r) => r.json()).then((st) => {
    const off = !st.running || st.status === 'blocked';
    aiState.textContent = st.running && st.status === 'allowed' ? '' : st.message;
    aiState.hidden = !aiState.textContent;
    batch.querySelector('[data-batch-plan]').disabled = off;
    askForm.prompt.placeholder = off ? 'AI isn\'t available: fill in the plan below' : askForm.prompt.placeholder;
  }).catch(() => {});
}
document.querySelector('[data-batch-open]').addEventListener('click', () => (batch.hidden ? openBatch() : (batch.hidden = true)));
batch.querySelector('[data-batch-close]').addEventListener('click', () => { batch.hidden = true; });
batch.addEventListener('keydown', (e) => { if (e.key === 'Escape') batch.hidden = true; });

batch.querySelector('[data-batch-folder]').addEventListener('click', async () => {
  const folder = await pickFolder('Export the copies into');
  if (folder) { plan.folder.value = folder; showPlan(); }
});

askForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const prompt = askForm.prompt.value.trim();
  if (!prompt) return;
  const button = batch.querySelector('[data-batch-plan]');
  button.disabled = true;
  aiBusy.textContent = 'Asking your agent… (xe-agent may ask you to approve it in its own window)';
  aiBusy.hidden = false;
  replyEl.hidden = true;
  try {
    const r = await api('/api/ai/plan', { prompt, source: app.dataset.source });
    replyEl.textContent = r.reply;
    replyEl.classList.remove('error');
    replyEl.hidden = !r.reply;
    if (r.action !== 'none') {
      plan.action.value = r.action;
      plan.scope.value = r.scope;
      plan.format.value = r.format;
      plan.quality.value = r.quality;
      plan.scale.value = r.scale;
      plan.apply_edits.checked = r.apply_edits;
      if (r.folder) plan.folder.value = r.folder;
    }
    showPlan();
    runButton.focus();
  } catch (err) {
    replyEl.textContent = err.message;
    replyEl.classList.add('error');
    replyEl.hidden = false;
  } finally {
    aiBusy.hidden = true;
    button.disabled = false;
  }
});

/** One photo developed at the plan's size and quality: a JPEG Blob. */
async function developed(tile, p, developer) {
  let settings = {};
  if (p.edits) { try { settings = JSON.parse(tile.dataset.settings || '{}') || {}; } catch { settings = {}; } }
  let photo;
  try {
    photo = await openPhoto({ image: tile.dataset.image, raw: tile.dataset.rawData });
  } catch (err) {
    // A RAW file the decoder can't read: the preview the camera stored inside it, as its thumbnail does.
    if (!tile.dataset.rawData) throw err;
    photo = await openPhoto({ image: tile.dataset.image });
  }
  const canvas = await developWhole(photo, clean(settings), developer, { scale: p.scale / 100 });
  const blob = await jpegOf(canvas, p.quality / 100);
  canvas.width = canvas.height = 0;   // let the pixels go now, not at the next collection
  return blob;
}

plan.addEventListener('submit', async (e) => {
  e.preventDefault();
  const p = {
    action: plan.action.value, format: plan.action.value === 'export' ? 'jpeg' : plan.format.value,
    quality: Math.max(1, Math.min(100, Number(plan.quality.value) || 92)),
    scale: Math.max(1, Math.min(100, Number(plan.scale.value) || 100)),
    edits: plan.apply_edits.checked, folder: plan.folder.value.trim(),
  };
  const todo = tilesIn(plan.scope.value);
  if (!todo.length) return;
  const exporting = p.action === 'export';
  importing = true;   // the card watcher waits
  stop = false;
  runButton.disabled = true;
  batch.hidden = true;
  progress.hidden = false;
  const bar = progress.querySelector('.progress-bar');
  const text = progress.querySelector('.progress-text');
  const developer = p.format === 'jpeg' ? makeDeveloper() : null;
  let done = 0, written = 0, skipped = 0, lastDir = '';
  const failed = [];   // [name, why]: the rest go on
  for (const tile of todo) {
    if (stop) break;
    const name = tile.querySelector('.tile-name').textContent;
    text.textContent = `${exporting ? 'Exporting' : 'Importing'} ${done + 1} of ${todo.length}: ${name}`;
    try {
      let r;
      if (p.format === 'original') r = await api('/api/import', { p: tile.dataset.path });
      else {
        const blob = await developed(tile, p, developer);
        r = exporting
          ? await api('/api/export?' + new URLSearchParams({ p: tile.dataset.path, dir: p.folder }), blob)
          : await api('/api/import-jpeg?' + new URLSearchParams({ p: tile.dataset.path }), blob);
      }
      if (r.status === 'skipped') skipped++;
      else { written++; lastDir = (r.to || '').replace(/\/[^/]*$/, ''); }
      if (!exporting) tile.classList.add('imported');
    } catch (err) {
      failed.push([name, err.message]);
    }
    done++;
    bar.style.width = (100 * done / todo.length) + '%';
  }
  developer?.stop();
  importing = false;
  progress.hidden = true;
  bar.style.width = '0';
  const verb = exporting ? 'Exported' : 'Imported';
  const counted = `${written} ${written === 1 ? 'photo' : 'photos'}` + (skipped ? ` (${skipped} already there)` : '');
  const problems = failed.length ? ` ${failed.length} couldn't be done: ` + failed.map(([n, why]) => `${n} (${why})`).slice(0, 3).join('; ')
    + (failed.length > 3 ? '…' : '') : '';
  const message = (stop ? `Stopped: ${verb.toLowerCase()} ${counted}.` : `${verb} ${counted}.`) + problems;
  if (desktop()) window.phpxe.notify(exporting ? 'Export finished' : 'Import finished', message + (exporting && lastDir ? ' ' + lastDir : '')).catch(() => {});
  toast(message, failed.length ? 'error' : '');
  if (!exporting) setTimeout(() => location.reload(), failed.length ? 6000 : 1500);
  runButton.disabled = false;
});

// endregion
