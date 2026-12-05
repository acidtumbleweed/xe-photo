// Small helpers both pages share.

/** POSTs JSON (or a Blob) and returns the JSON answer; an { error } answer throws it. */
export async function api(url, body) {
  const blob = body instanceof Blob;
  const res = await fetch(url, {
    method: 'POST',
    headers: blob ? { 'Content-Type': body.type || 'application/octet-stream' } : { 'Content-Type': 'application/json' },
    body: blob ? body : JSON.stringify(body ?? {}),
  });
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || data?.error) throw new Error(data?.error || `${res.status} ${res.statusText}`);
  return data;
}

let toastTimer = 0;
/** A message at the bottom for a few seconds. */
export function toast(text, kind = '') {
  const el = document.querySelector('.toast');
  if (!el) return;
  el.textContent = text;
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, kind === 'error' ? 6000 : 3500);
}

/** In phpxe-desktop's window (window.phpxe is there), not in a browser. */
export const desktop = () => !!window.phpxe;

/** A folder from the desktop's picker (or typed, in a browser). Null when cancelled. */
export async function pickFolder(title) {
  if (desktop()) {
    const paths = await window.phpxe.dialog.open({ directory: true, title });
    return paths && paths.length ? paths[0] : null;
  }
  const typed = window.prompt(title + ' (full path)');
  return typed ? typed.trim() : null;
}

export function load(key, fallback) {
  try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
}

export function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
}
