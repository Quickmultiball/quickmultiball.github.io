// glitch toTheMoon. Radiation in, one-bit pictures out. Decosa & Goodlife, https://character.vision/glitch-tothemoon
// Save it as glitch-tothemoon.mjs. No dependencies, no chance: the same readings always give the same bits. Runs in a browser and in Node 18 or newer.
//
//   import { storm, sun, render, png, Stream } from './glitch-tothemoon.mjs'
//   const bits = render(await storm(), 'xor-02')     // 2,097,152 bytes: 4096 x 4096 pixels, row by row, highest bit first, 1 = white
//   const live = render(await sun(), 'pwm-01')       // the Sun over the last 24 hours
//   const s = new Stream(); s.push(12.5)             // your own value in, one column of 4096 pixels (512 bytes) out
//
// A reading is [seconds, dose]. Dose is meant in microgray per hour, 0 to about 200. 30 or more is a hit.

export const N = 4096, ORBIT = 5580, DAY = 86400, HIT = 30; // ORBIT: seconds, about one turn of the ISS

/** The six pictures. columns: readings side by side. up: how far the periods are stretched. grid: sample and hold, 0 = full detail */
export const SERIES = {
  'xor-01': { process: 'xor', columns: 1024, up: 16, grid: 0 },
  'xor-02': { process: 'xor', columns: 64, up: 8, grid: 0 },
  'xor-03': { process: 'xor', columns: 1024, up: 16, grid: 32 },
  'pwm-01': { process: 'pwm', grid: 0 },
  'pwm-02': { process: 'page', grid: 0 },
  'pwm-03': { process: 'pwm', grid: 64 },
};
export const choose = (o) => {
  const c = typeof o === 'string' ? SERIES[o] : o && { columns: 1024, up: 16, grid: 0, ...o };
  if (!c || !['xor', 'pwm', 'page'].includes(c.process)) throw new Error(`unknown picture, try ${Object.keys(SERIES).join(', ')}`);
  if (![0, 8, 16, 32, 64, 128].includes(c.grid)) throw new Error('grid: 0, 8, 16, 32, 64 or 128');
  if (c.process === 'xor' && (![32, 64, 128, 256, 512, 1024].includes(c.columns) || ![1, 2, 4, 8, 16].includes(c.up))) throw new Error('columns: 32 to 1024, up: 1 to 16, powers of two');
  return c;
};

/** Everything a picture needs to know about the readings */
export function prepare(readings) {
  if (readings.t) return readings;
  const n = readings.length, t = readings.map((r) => r[0]), d = readings.map((r) => r[1]);
  if (!n || [...t, ...d].some((v) => !Number.isFinite(v))) throw new Error('readings: [[seconds, dose], ...]');
  const rank = new Float64Array(n);
  d.map((_, i) => i).sort((a, b) => d[a] - d[b] || a - b).forEach((i, place) => { rank[i] = place / n; });
  const cuts = []; let peak = 0;
  for (let i = 1; i < n; i++) { if (d[i] >= HIT && d[i - 1] < HIT) cuts.push(i); if (d[i] > d[peak]) peak = i; }
  return { n, t, d, rank, cuts, peak, raw: d.map((v) => Math.round(v * 10)), level: d.map(volume), from: readings.from ?? 0, live: readings.from !== undefined };
}
/** The Atari chip knows 16 volumes, 0 to 15 */
const volume = (v) => Math.min(15, Math.max(0, Math.round(15 * Math.log10(Math.max(1, v)) / Math.log10(200))));
/** The reading that is valid at second s */
function at(t, s) { let a = 0, b = t.length; while (a < b) { const m = (a + b) >> 1; if (t[m] <= s) a = m + 1; else b = m; } return Math.max(0, a - 1); }

/** XOR: the reading now, one orbit ago, two orbits ago, as square waves. What is the same cancels out, what differs stays */
export function xorLine(r, k, up) {
  const line = new Uint8Array(N);
  for (let v = 0; v < 3; v++) {
    const s = r.t[k] - v * ORBIT; if (s < r.t[0]) continue;
    const q = at(r.t, s), p = r.raw[q] * up, wide = p * r.level[q] / 30;
    if (r.level[q] && p > 3) for (let y = 0; y < N; y++) if (y % p < wide) line[y] ^= 1;
  }
  if (r.d[k] >= HIT) { // noise voice: only inside a hit, its bar is as wide as the seconds since the last reading
    const bar = Math.max(4, Math.floor(k ? r.t[k] - r.t[k - 1] : 100));
    for (let y = 0; y < N; y++) line[y] ^= Math.floor(y / bar) & 1;
  }
  return line;
}

/** A picture is a row of tiles, each one the same across its width. Tile i is what reading or moment i adds */
export function tiles(readings, picture) {
  const r = prepare(readings), c = choose(picture);
  if (c.process === 'xor') {
    const w = N / c.columns, first = c.columns >= r.n ? 0 : r.live ? r.n - c.columns : Math.min(r.n - c.columns, Math.max(0, r.peak - c.columns / 2)); // live: the newest, otherwise around the peak
    return { count: Math.min(c.columns, r.n - first), slots: c.columns, time: (i) => r.t[first + i], dose: (i) => r.d[first + i],
      tile: (i) => ({ x: i * w, y: 0, w, h: N, line: xorLine(r, first + i, c.up) }) };
  }
  if (c.process === 'page') {
    const first = Math.max(0, r.n - 1024);
    return { count: r.n - first, slots: 1024, time: (i) => r.t[first + i], dose: (i) => r.d[first + i],
      tile: (i) => ({ x: (i & 31) * 128, y: (i >> 5) * 128, w: 128, h: 128, line: Uint8Array.from({ length: 128 }, (_, y) => +((y + 0.5) / 128 < r.rank[first + i])) }) };
  }
  const edges = [0, ...r.cuts.map((i) => roundEven((r.t[i] - r.from) / DAY * 512))];
  const last = Math.min(512, Math.floor((Math.max(r.t[r.n - 1], r.from) - r.from) / DAY * 512) + 1);
  return { count: last, slots: 512, time: (i) => r.from + i / 512 * DAY, dose: (i) => r.d[at(r.t, r.from + i / 512 * DAY)],
    tile: (i) => {
      let j = 0; while (j + 1 < edges.length && edges[j + 1] <= i) j++;
      const p = 16 << (r.raw[j ? r.cuts[j - 1] : 0] % 4), line = new Uint8Array(N); // 16, 32, 64 or 128: taken from the reading that made the cut
      for (let y = 0; y < N; y += p) { // across: time. Down: the same place, up to one orbit earlier
        const dose = r.rank[at(r.t, r.from + i / 512 * DAY - y / N * ORBIT)];
        for (let a = 0; a < p && (a + 0.5) / p < dose; a++) line[y + a] = 1;
      }
      return { x: i * 8, y: 0, w: 8, h: N, line };
    } };
}
const roundEven = (v) => { const f = Math.floor(v), q = v - f; return q > 0.5 || (q === 0.5 && f % 2) ? f + 1 : f; };

/** The whole picture, packed: 2,097,152 bytes, row by row, highest bit first, 1 = white */
export function render(readings, picture = 'xor-02') {
  const c = choose(picture), set = tiles(readings, c), a = new Uint8Array(N * N), out = new Uint8Array(N * N / 8);
  for (let i = 0; i < set.count; i++) { const { x, y, w, h, line } = set.tile(i); for (let k = 0; k < h; k++) if (line[k]) a.fill(1, (y + k) * N + x, (y + k) * N + x + w); }
  const g = c.grid && N / c.grid, pick = g ? (v) => Math.floor(v / g) * g + (g >> 1) : (v) => v;
  for (let y = 0; y < N; y++) { const row = pick(y) * N; for (let x = 0; x < N; x++) if (a[row + pick(x)]) out[(y * N + x) >> 3] |= 128 >> (x & 7); }
  return out;
}

/** Your own values, one at a time. Every push gives one XOR column back: 512 bytes, top to bottom, highest bit first, 1 = white */
export class Stream {
  constructor({ up = 16 } = {}) { this.up = up; this.readings = []; }
  push(dose, seconds = this.readings.length ? this.readings.at(-1)[0] + 100 : 0) {
    const before = this.readings.at(-1);
    if (!Number.isFinite(dose) || dose < 0 || !Number.isFinite(seconds) || (before && seconds <= before[0])) throw new Error('push(dose, seconds): dose 0 or more, seconds must grow');
    this.readings.push([seconds, dose]); if (this.readings.length > 2048) this.readings.shift();
    const q = this.readings, r = { t: q.map((v) => v[0]), d: q.map((v) => v[1]), raw: q.map((v) => Math.round(v[1] * 10)), level: q.map((v) => volume(v[1])) };
    const line = xorLine(r, q.length - 1, this.up), out = new Uint8Array(N / 8);
    for (let y = 0; y < N; y++) if (line[y]) out[y >> 3] |= 128 >> (y & 7);
    return out;
  }
}

/** 11 May 2024: 1,004 readings of the detector DosTel1 in Columbus, ISS. Courtesy of the RadLab Portal, NASA Open Science Data Repository */
export async function storm(url = import.meta.url.startsWith('http') ? new URL('../data/tothemoon-storm.json', import.meta.url) : 'https://character.vision/assets/data/tothemoon-storm.json') {
  const answer = await fetch(url); if (!answer.ok) throw new Error(`storm: ${answer.status}`);
  return (await answer.json()).readings;
}
/** The Sun now: X-ray flux, one reading a minute, last 24 hours, GOES satellite, NOAA Space Weather Prediction Center.
    Flux becomes dose by a fixed rule: 1e-7 W/m2 is 1, 1e-4 (class X) is 200. A flare of about class M is a hit */
export async function sun(url = 'https://services.swpc.noaa.gov/json/goes/primary/xrays-1-day.json') {
  const answer = await fetch(url); if (!answer.ok) throw new Error(`sun: ${answer.status}`);
  const rows = (await answer.json()).filter((r) => r.energy === '0.1-0.8nm' && r.flux > 0);
  const readings = rows.map((r) => [Date.parse(r.time_tag) / 1000, doseOf(r.flux)]).sort((a, b) => a[0] - b[0]);
  if (!readings.length) throw new Error('sun: no readings');
  readings.from = readings.at(-1)[0] - DAY + DAY / 512; return readings;
}
export const doseOf = (flux) => 200 ** ((Math.log10(flux) + 7) / 3);
export const fluxOf = (dose) => 10 ** (Math.log(dose) / Math.log(200) * 3 - 7);
/** C1.1, M2.0 and so on */
export function flare(flux) { const k = Math.max(0, Math.min(4, Math.floor(Math.log10(flux)) + 8)); return 'ABCMX'[k] + (flux / 10 ** (k - 8)).toFixed(1); }

/** One-bit PNG of packed bits */
export async function png(bits) {
  const row = N / 8, raw = new Uint8Array((row + 1) * N); for (let y = 0; y < N; y++) raw.set(bits.subarray(y * row, (y + 1) * row), y * (row + 1) + 1);
  const data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const head = new Uint8Array(13), v = new DataView(head.buffer); v.setUint32(0, N); v.setUint32(4, N); head[8] = 1;
  const chunk = (name, body) => {
    const b = new Uint8Array(body.length + 12), w = new DataView(b.buffer); w.setUint32(0, body.length); for (let i = 0; i < 4; i++) b[4 + i] = name.charCodeAt(i); b.set(body, 8);
    let c = ~0; for (let i = 4; i < body.length + 8; i++) { c ^= b[i]; for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); } w.setUint32(body.length + 8, ~c >>> 0); return b;
  };
  return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', data), chunk('IEND', new Uint8Array())], { type: 'image/png' });
}
