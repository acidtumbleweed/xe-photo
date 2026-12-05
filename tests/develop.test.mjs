// The develop pipeline's behaviour: node tests/develop.test.mjs
import {
  develop, developImg, isDefault, clean, DEFAULTS, APERTURES, TEMPLATES, RANGES, resolve, parsePPM, cropU16, shrinkImg, reach, headroomOf,
  neutralFrom, autoWhite, RAW_BASELINE, blur,
} from '../public/js/develop.js';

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


{
  // A blur keeps a flat picture flat and a ramp's middle where it was, whatever the size (small = kernel, big = boxes).
  const ramp1 = Float32Array.from({ length: 200 }, (_, i) => (i < 100 ? 0.2 : 0.2 + (i - 100) * 0.001));
  for (const sigma of [1, 4, 12]) {
    const b = blur(new Float32Array(200).fill(0.3), 20, 10, sigma);
    const r = blur(ramp1, 200, 1, sigma);
    check(`blur σ=${sigma} keeps flat flat and a ramp's middle`, b.every((v) => Math.abs(v - 0.3) < 1e-5) && Math.abs(r[150] - ramp1[150]) < 1e-4, `${b[0]} ${r[150]}`);
  }
}

// region the DSLR controls, on linear pictures (Img) as the editor works

const W = 160, H = 120;
const img = (fn) => {
  const data = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set(fn(x, y), (y * W + x) * 3);
  return { width: W, height: H, data };
};
const flat = (v) => img(() => [v, v, v]);
const at = (bytes, x, y, c = 0) => bytes[(y * W + x) * 4 + c];
// A pattern with detail everywhere: stripes 2 px wide.
const stripes = img((x) => (((x >> 1) & 1) ? [0.4, 0.4, 0.4] : [0.1, 0.1, 0.1]));
const spread = (bytes, y, x0, x1) => { let mn = 255, mx = 0; for (let x = x0; x < x1; x++) { mn = Math.min(mn, at(bytes, x, y)); mx = Math.max(mx, at(bytes, x, y)); } return mx - mn; };
const variance = (bytes, x0, y0, n) => {
  let s = 0, s2 = 0, k = 0;
  for (let y = y0; y < y0 + n; y++) for (let x = x0; x < x0 + n; x++) { const v = at(bytes, x, y); s += v; s2 += v * v; k++; }
  return s2 / k - (s / k) ** 2;
};

{
  const v = developImg(flat(0.2), { vignette: -80 });
  check('vignette −: corners darker, centre as it was', at(v, 0, 0) < at(v, W / 2, H / 2) - 30 && Math.abs(at(v, W / 2, H / 2) - at(developImg(flat(0.2), {}), W / 2, H / 2)) <= 1,
    `${at(v, 0, 0)} vs ${at(v, W / 2, H / 2)}`);
  const v2 = developImg(flat(0.2), { vignette: 80 });
  check('vignette +: corners lighter', at(v2, 0, 0) > at(v2, W / 2, H / 2) + 30);
  const wide = developImg(flat(0.2), { vignette: -80, vignette_mid: 10 }), narrow = developImg(flat(0.2), { vignette: -80, vignette_mid: 90 });
  check('vignette midpoint: smaller = reaches further in', at(wide, 40, 30) < at(narrow, 40, 30), `${at(wide, 40, 30)} vs ${at(narrow, 40, 30)}`);
}

{
  const plain = developImg(stripes, {}), sharp = developImg(stripes, { sharpen: 120 });
  check('sharpening adds edge contrast', spread(sharp, 60, 40, 80) > spread(plain, 60, 40, 80) + 10, `${spread(sharp, 60, 40, 80)} vs ${spread(plain, 60, 40, 80)}`);
  const smooth = img((x, y) => [0.2 + 0.01 * Math.sin(x * 2.1 + y), 0.2, 0.2]);
  const masked = developImg(smooth, { sharpen: 150, sharpen_masking: 100 }), unmasked = developImg(smooth, { sharpen: 150 });
  check('masking leaves flat areas alone', variance(masked, 40, 40, 30) <= variance(unmasked, 40, 40, 30), `${variance(masked, 40, 40, 30).toFixed(2)} vs ${variance(unmasked, 40, 40, 30).toFixed(2)}`);
}

{
  const s = { aperture: APERTURES.indexOf(1.4), focus_x: 0.5, focus_y: 0.5, focus_size: 0 };
  const o = { shotAperture: 8 };
  const sharpCentre = spread(developImg(stripes, s, o), 60, 74, 86), plainCentre = spread(developImg(stripes, {}), 60, 74, 86);
  const edge = spread(developImg(stripes, s, o), 5, 2, 30), plainEdge = spread(developImg(stripes, {}), 5, 2, 30);
  check('aperture: the focus point stays sharp', sharpCentre >= plainCentre - 25, `${sharpCentre} vs ${plainCentre}`);
  check('aperture: away from it is blurred', edge < plainEdge * 0.5, `${edge} vs ${plainEdge}`);
  check('aperture: no blur when it isn\'t wider than the shot', spread(developImg(stripes, s, { shotAperture: 1.2 }), 5, 2, 30) === plainEdge);
  const moved = developImg(stripes, { ...s, focus_x: 0.05, focus_y: 0.05 }, o);
  check('aperture: the focus point moves the sharp part', spread(moved, 5, 2, 30) > edge + 20);
}

{
  const noisy = img((x, y) => { const n = ((x * 7919 + y * 104729) % 97) / 97 - 0.5; return [0.25 + n * 0.08, 0.25 + n * 0.08, 0.25 + n * 0.08]; });
  check('noise reduction smooths', variance(developImg(noisy, { noise: 80 }), 40, 40, 30) < variance(developImg(noisy, {}), 40, 40, 30) * 0.6);
  const blotchy = img((x, y) => { const n = ((x * 31 + y * 17) % 13) / 13 - 0.5; return [0.25 + n * 0.1, 0.25, 0.25 - n * 0.1]; });
  const chroma = (bytes) => { let s = 0; for (let y = 40; y < 70; y++) for (let x = 40; x < 70; x++) s += Math.abs(at(bytes, x, y, 0) - at(bytes, x, y, 2)); return s / 900; };
  check('colour noise takes out colour blotches', chroma(developImg(blotchy, { noise_colour: 100 })) < chroma(developImg(blotchy, {})) * 0.5);
  check('grain adds texture', variance(developImg(flat(0.2), { grain: 80 }), 40, 40, 30) > 4);
}

{
  const soft = img((x) => [x < W / 2 ? 0.15 : 0.25, x < W / 2 ? 0.15 : 0.25, x < W / 2 ? 0.15 : 0.25]);
  const c1 = developImg(soft, { clarity: 100 }), c0 = developImg(soft, {});
  check('clarity: more local contrast at an edge', at(c1, W / 2 + 2, 60) - at(c1, W / 2 - 3, 60) > at(c0, W / 2 + 2, 60) - at(c0, W / 2 - 3, 60));
}

{
  const b0 = at(developImg(flat(0.18), {}), 10, 10), b1 = at(developImg(flat(0.18), { brightness: 60 }), 10, 10);
  check('brightness + lifts the midtones', b1 > b0 + 15, `${b0} → ${b1}`);
  check('brightness keeps white white', at(developImg(flat(1), { brightness: -60 }), 10, 10) === 255);
  check('whites +: the light end brighter', at(developImg(flat(0.6), { whites: 80 }), 10, 10) > at(developImg(flat(0.6), {}), 10, 10));
  check('blacks −: the darkest tones darker', at(developImg(flat(0.01), { blacks: -80 }), 10, 10) < at(developImg(flat(0.01), {}), 10, 10));
  const vib = developImg(img(() => [0.2, 0.15, 0.13]), { vibrance: 80 }), dull = developImg(img(() => [0.2, 0.15, 0.13]), {});
  check('vibrance: muted colours get more colour', at(vib, 5, 5, 0) - at(vib, 5, 5, 2) > at(dull, 5, 5, 0) - at(dull, 5, 5, 2));
}

{
  // White balance: a grey under orange light.
  const cast = img(() => [0.3, 0.2, 0.1]);
  const fixed = developImg(cast, neutralFrom(0.3, 0.2, 0.1));
  check('picking a neutral makes it grey', Math.abs(at(fixed, 5, 5, 0) - at(fixed, 5, 5, 2)) <= 2, `${at(fixed, 5, 5, 0)} ${at(fixed, 5, 5, 1)} ${at(fixed, 5, 5, 2)}`);
  const auto = autoWhite(cast);
  check('auto white balance finds the cast', auto.wb_r < 1 && auto.wb_b > 1, JSON.stringify(auto));
  check('templates only name known settings, within range', Object.values(TEMPLATES).every((l) => Object.entries(l).every(([k, v]) => k in DEFAULTS && v >= RANGES[k][0] && v <= RANGES[k][1])));
}

{
  // A RAW picture: values past white, brought back by Highlights −.
  const bright = img((x) => [x * 0.02, x * 0.02, x * 0.02]);   // up to 3.2 (past white)
  const as = developImg(bright, {}), rec = developImg(bright, { highlights: -100 });
  const clipped = (b) => { let n = 0; for (let x = 0; x < W; x++) n += at(b, x, 0) >= 254 ? 1 : 0; return n; };
  check('highlights − brings back what\'s past white (RAW headroom)', clipped(rec) < clipped(as) / 3, `${clipped(as)} → ${clipped(rec)} clipped`);
  check('…and keeps the tones in order', monotonic(Array.from({ length: W }, (_, x) => at(rec, x, 0))));
  check('RAW baseline: brighter by RAW_BASELINE stops', at(developImg(flat(0.05), {}, { baseline: RAW_BASELINE }), 5, 5) === at(developImg(flat(0.05), { exposure: RAW_BASELINE }), 5, 5));
}

{
  // A 16-bit PPM like the decoder's (big-endian), its crops and shrinking.
  const w = 4, h = 2, head = `P6\n${w} ${h}\n65535\n`;
  const buf = new Uint8Array(head.length + w * h * 6);
  buf.set(new TextEncoder().encode(head));
  for (let i = 0; i < w * h * 3; i++) { const v = i * 1000; buf[head.length + i * 2] = v >> 8; buf[head.length + i * 2 + 1] = v & 255; }
  const ppm = parsePPM(buf.buffer);
  check('parsePPM reads 16-bit big-endian', ppm.width === 4 && ppm.height === 2 && ppm.data[5] === 5000);
  const c = cropU16(ppm, 1, 0, 2, 2);
  check('cropU16 takes the part asked, as 0..1', c.width === 2 && Math.abs(c.data[0] - 3000 / 65535) < 1e-6);
  const half = cropU16(ppm, 0, 0, 4, 2, 2);
  check('cropU16 shrinks by averaging', half.width === 2 && half.height === 1 && Math.abs(half.data[0] - (0 + 3000 + 12000 + 15000) / 4 / 65535) < 1e-6);
  check('shrinkImg fits the long side', shrinkImg(stripes, 40).width === 40 && shrinkImg(stripes, 40).height === 30);
  let bad = false; try { parsePPM(new TextEncoder().encode('P6\n2 2\n255\n').buffer); } catch { bad = true; }
  check('parsePPM refuses 8-bit or cut-short files', bad);
}

{
  // The export works in strips: with reach() rows around each, the seams can't be seen.
  const scene = img((x, y) => [0.05 + 0.4 * (((x >> 2) + (y >> 3)) & 1), 0.1 + 0.002 * x, 0.3 - 0.001 * y]);
  const s = { clarity: 60, sharpen: 80, noise: 40, noise_colour: 40, aperture: 8, focus_x: 0.3, vignette: -50, grain: 30, highlights: -40 };
  const o = { shotAperture: 8 };
  const whole = developImg(scene, s, o);
  const m = reach(s, W, H, 8), headroom = headroomOf(scene, s);
  let worst = 0;
  for (let y0 = 0; y0 < H; y0 += 40) {
    const ry = Math.max(0, y0 - m), rh = Math.min(H, y0 + 40 + m) - ry;
    const part = { width: W, height: rh, data: scene.data.slice(ry * W * 3, (ry + rh) * W * 3) };
    const bytes = developImg(part, s, { ...o, fullW: W, fullH: H, offY: ry, scale: 1, headroom });
    for (let y = y0; y < y0 + 40; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++)
      worst = Math.max(worst, Math.abs(bytes[((y - ry) * W + x) * 4 + c] - whole[(y * W + x) * 4 + c]));
  }
  check('an export in strips matches the whole picture', worst <= 2, `differs by up to ${worst}`);
}

// endregion


{
  // Templates: applied by an amount, from the default to the template's values, on top of the photo's own.
  const t = { name: 'Sunset', amount: 50, values: TEMPLATES.Sunset };
  const r = resolve({ temperature: 10, template: t });
  check('a template at 50% goes half way (added to the photo\'s own)', r.temperature === 10 + 15 && r.highlights === -20, JSON.stringify(r));
  check('…at 100% all the way, clamped to the range', resolve({ temperature: 90, template: { ...t, amount: 100 } }).temperature === 100);
  check('…at 0% it\'s gone', !('template' in clean({ template: { ...t, amount: 0 } })) && isDefault({ template: { ...t, amount: 0 } }));
  check('a template makes a photo edited', !isDefault({ template: t }));
  check('template values: only known, never the white balance or focus point', JSON.stringify(clean({ template: { name: 'x', amount: 100, values: { wb_r: 2, foo: 1, exposure: 9 } } }).template.values) === '{"exposure":5}');
  const bw = developImg(img(() => [0.3, 0.15, 0.08]), { template: { name: 'B/W', amount: 100, values: TEMPLATES['B/W'] } });
  check('B/W is grey', Math.abs(at(bw, 5, 5, 0) - at(bw, 5, 5, 2)) <= 1);
  const sep = developImg(img(() => [0.18, 0.18, 0.18]), { template: { name: 'Sepia', amount: 100, values: TEMPLATES.Sepia } });
  check('Sepia is warm brown', at(sep, 80, 60, 0) > at(sep, 80, 60, 1) && at(sep, 80, 60, 1) > at(sep, 80, 60, 2) + 8, `${at(sep, 80, 60, 0)} ${at(sep, 80, 60, 1)} ${at(sep, 80, 60, 2)}`);
  const cool = developImg(flat(0.18), { toning: 80, toning_hue: 210 });
  check('toning: another hue, another colour (210° = blue)', at(cool, 80, 60, 2) > at(cool, 80, 60, 0) + 8);
  check('toning keeps black black', at(developImg(flat(0), { toning: 100 }), 5, 5, 0) === 0);
}

{
  // The stage cache: whatever is moved and in whatever order, the same as developing from nothing.
  const scene = img((x, y) => [0.05 + 0.4 * (((x >> 2) + (y >> 3)) & 1), 0.1 + 0.002 * x, 0.3 - 0.001 * y]);
  const cache = {};
  const steps = [{ exposure: 0.5 }, { exposure: 0.5, saturation: 30 }, { exposure: 0.5, saturation: 30, sharpen: 50 },
    { exposure: 0.5, saturation: 30, sharpen: 50, vignette: -40 }, { exposure: 0.5, noise: 30, saturation: 30 },
    { exposure: 0.5, saturation: 30 }, { contrast: 20, aperture: 8, toning: 30 }, { contrast: 20, toning: 30 }, {}];
  let ok = true, which = '';
  for (const st of steps) {
    const a = developImg(scene, st, { cache, shotAperture: 8 }), b = developImg(scene, st, { shotAperture: 8 });
    if (a.some((v, i) => v !== b[i])) { ok = false; which = JSON.stringify(st); break; }
  }
  check('stage cache = developing from nothing, step after step', ok, which);
}

// Speed: a 2-megapixel preview.
const big = { data: new Uint8ClampedArray(1920 * 1080 * 4).map((_, i) => (i * 7) & 255), width: 1920, height: 1080 };
const out = { data: new Uint8ClampedArray(big.data.length), width: 1920, height: 1080 };
const t0 = performance.now();
for (let i = 0; i < 5; i++) develop(big, out, { exposure: 0.3, contrast: 20, highlights: -30, shadows: 25, temperature: 10, tint: -5, saturation: 15 });
const ms = (performance.now() - t0) / 5;
// Against this machine's speed: writing 6 M floats (the preview's RGB) once. The float pipeline does ~10 table lookups a
// pixel, about 12× that; 20× means something got slower (the editor drags at a smaller size anyway).
const cal = (() => {
  const t = performance.now();
  for (let k = 0; k < 5; k++) { const a = new Float32Array(1920 * 1080 * 3); for (let i = 0; i < a.length; i++) a[i] = i * 1.1; globalThis.calSink = a; }
  return (performance.now() - t) / 5;
})();
check(`a 1920×1080 preview in ${ms.toFixed(0)} ms (${(ms / cal).toFixed(1)}× writing its pixels once, ${cal.toFixed(0)} ms)`, ms < cal * 20);

{
  const cache = {};
  const set = { exposure: 0.3, contrast: 20, highlights: -30, shadows: 25, temperature: 10, tint: -5, saturation: 15 };
  const bigImg = { width: 1920, height: 1080, data: new Float32Array(1920 * 1080 * 3).fill(0.2) };
  developImg(bigImg, set, { cache });
  const t1 = performance.now();
  for (let v = 1; v <= 5; v++) developImg(bigImg, { ...set, vignette: -10 * v }, { cache });
  const later = (performance.now() - t1) / 5;
  check(`moving a later slider (vignette) redoes only the last step: ${later.toFixed(0)} ms vs ${ms.toFixed(0)}`, later < ms * 0.4);
}

console.log(fails ? `\n${fails} of ${count} failed.` : `\nAll ${count} passed.`);
process.exit(fails ? 1 : 0);
