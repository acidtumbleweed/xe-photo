// The develop pipeline's behaviour: node tests/develop.test.mjs
import { develop, isDefault, clean, DEFAULTS } from '../public/js/develop.js';

let fails = 0;
let count = 0;
const check = (what, ok, detail = '') => {
  count++;
  console.log((ok ? 'ok   ' : 'FAIL ') + what + (ok || !detail ? '' : ` (${detail})`));
  if (!ok) fails++;
};

// One pixel (or a row of them) through the pipeline.
const px = (rgb, settings) => {
  const src = { data: Uint8ClampedArray.from([...rgb, 255]), width: 1, height: 1 };
  const dst = { data: new Uint8ClampedArray(4), width: 1, height: 1 };
  return [...develop(src, dst, settings).data.slice(0, 3)];
};
const ramp = (settings) => {
  const n = 256;
  const src = { data: new Uint8ClampedArray(n * 4), width: n, height: 1 };
  for (let i = 0; i < n; i++) src.data.set([i, i, i, 255], i * 4);
  const dst = { data: new Uint8ClampedArray(n * 4), width: n, height: 1 };
  develop(src, dst, settings);
  return Array.from({ length: n }, (_, i) => dst.data[i * 4]);
};
const monotonic = (a) => a.every((v, i) => i === 0 || v >= a[i - 1]);

// Defaults change nothing (within rounding).
let maxDiff = 0;
for (let v = 0; v < 256; v += 5) for (const c of [[v, 0, 0], [0, v, 0], [0, 0, v], [v, v, v], [v, 255 - v, 128]]) {
  const out = px(c, DEFAULTS);
  maxDiff = Math.max(maxDiff, ...out.map((o, i) => Math.abs(o - c[i])));
}
check('defaults leave pixels as they are', maxDiff <= 1, `max diff ${maxDiff}`);

const grey = px([118, 118, 118], { exposure: 1 })[0];
check('+1 EV brightens middle grey a stop', grey > 155 && grey < 170, String(grey));
check('−1 EV darkens it', px([118, 118, 118], { exposure: -1 })[0] < 90);
check('exposure keeps black black', px([0, 0, 0], { exposure: 2 })[0] === 0);

const [r, , b] = px([128, 128, 128], { temperature: 60 });
check('warmer = more red than blue', r > b + 15, `${r} vs ${b}`);
const [r2, g2, b2] = px([128, 128, 128], { tint: 60 });
check('+tint = magenta (less green)', g2 < r2 && g2 < b2, `${r2} ${g2} ${b2}`);

const [sr, sg, sb] = px([200, 80, 40], { saturation: -100 });
check('saturation −100 = grey', Math.abs(sr - sg) <= 1 && Math.abs(sg - sb) <= 1, `${sr} ${sg} ${sb}`);
const vivid = px([150, 110, 100], { saturation: 60 });
check('saturation + spreads the channels', vivid[0] - vivid[2] > 50, vivid.join(' '));

const c = ramp({ contrast: 60 });
check('contrast +: darks darker, lights lighter', c[60] < 60 && c[200] > 200, `${c[60]} ${c[200]}`);
check('contrast − flattens', ramp({ contrast: -60 })[30] > 30);

const s = ramp({ shadows: 100 });
check('shadows + lifts the darker tones', s[60] > 70, String(s[60]));
check('shadows leave black and white', s[0] === 0 && s[255] === 255, `${s[0]} ${s[255]}`);
const h = ramp({ highlights: -100 });
check('highlights − pulls the lighter tones down', h[200] < 190, String(h[200]));
check('highlights leave white white', h[255] === 255, String(h[255]));

for (const k of ['contrast', 'highlights', 'shadows']) for (const v of [-100, 100]) {
  check(`${k} ${v > 0 ? '+' : ''}${v} keeps tones in order`, monotonic(ramp({ [k]: v })));
}
check('every slider at both ends together keeps tones in order',
  monotonic(ramp({ exposure: 1, contrast: 100, highlights: -100, shadows: 100 })) && monotonic(ramp({ exposure: -1, contrast: -100, highlights: 100, shadows: -100 })));

check('isDefault', isDefault({}) && isDefault(DEFAULTS) && !isDefault({ exposure: 0.05 }));
check('clean drops unknown keys and bad numbers', JSON.stringify(clean({ exposure: 'x', foo: 1, contrast: 5 })) === JSON.stringify({ ...DEFAULTS, contrast: 5 }));

// Speed: a 2-megapixel preview.
const big = { data: new Uint8ClampedArray(1920 * 1080 * 4).map((_, i) => (i * 7) & 255), width: 1920, height: 1080 };
const out = { data: new Uint8ClampedArray(big.data.length), width: 1920, height: 1080 };
const t0 = performance.now();
for (let i = 0; i < 5; i++) develop(big, out, { exposure: 0.3, contrast: 20, highlights: -30, shadows: 25, temperature: 10, tint: -5, saturation: 15 });
const ms = (performance.now() - t0) / 5;
check(`a 1920×1080 preview in ${ms.toFixed(0)} ms`, ms < 120);

console.log(fails ? `\n${fails} of ${count} failed.` : `\nAll ${count} passed.`);
process.exit(fails ? 1 : 0);
