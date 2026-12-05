// Develops pictures off the window's thread, so sliders, scrolling and dragging never wait for the pixels.
// The editor sends each picture once (`set`, under a key: the view, the small one used while dragging, a zoomed part),
// then only settings (`develop`); each picture keeps its own stage cache here, so a later slider redoes little.
import { developImg } from './develop.js';

const pictures = new Map();   // key → { img, cache }

self.onmessage = ({ data: m }) => {
  if (m.op === 'set') {
    pictures.set(m.key, { img: m.img, cache: {} });
    return;
  }
  if (m.op === 'drop') {
    pictures.delete(m.key);
    return;
  }
  if (m.op === 'develop') {
    const p = pictures.get(m.key);
    if (!p) { self.postMessage({ id: m.id, error: 'gone' }); return; }
    try {
      const histogram = m.histogram ? [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)] : null;
      const bytes = developImg(p.img, m.settings, { ...m.opts, histogram, cache: p.cache });
      self.postMessage({ id: m.id, bytes, histogram, width: p.img.width, height: p.img.height }, [bytes.buffer]);
    } catch (err) {
      self.postMessage({ id: m.id, error: String(err && err.message || err) });
    }
  }
};
