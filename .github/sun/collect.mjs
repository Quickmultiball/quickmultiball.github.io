// The Sun, day by day, for glitch toTheMoon. Takes NOAA's seven-day file and seals every finished UTC day once.
//   node collect.mjs <archive folder> <glitch-tothemoon.mjs>     save what is missing
//   node collect.mjs --check <archive folder>                    compute every picture again and compare
// Two sets per day: the whole day (00:00 to 24:00 UTC), and the moment (the 24 hours up to the minute with the highest reading).
// A sealed day is never changed. Missing minutes are written down, never filled in.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync, crc32 } from 'node:zlib';

const FEED = process.env.SUN_FEED || 'https://services.swpc.noaa.gov/json/goes/primary/xrays-7-day.json';
const DAY = 86400, LONG = '0.1-0.8nm', SMALL = 1024;
const sha = (v) => createHash('sha256').update(v).digest('hex');
const name = (s) => new Date(s * 1000).toISOString().slice(0, 10);
const clock = (s) => new Date(s * 1000).toISOString().slice(11, 16);
const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
const load = (f) => import(pathToFileURL(resolve(f)).href);
const save = (f, text) => writeFileSync(f, text);

async function feed() {
  if (!FEED.startsWith('http')) return read(FEED);
  for (let n = 1; ; n++) {
    try {
      const a = await fetch(FEED, { signal: AbortSignal.timeout(60000) });
      if (!a.ok) throw new Error(`NOAA answers ${a.status}`);
      return await a.json();
    } catch (e) { if (n === 4) throw e; await new Promise((ok) => setTimeout(ok, n * 15000)); }
  }
}

/** What render() gets: readings as stored, plus the left edge of the day */
const readingsOf = (d) => Object.assign(d.readings.map((r) => [...r]), { from: d.from });

/** Runs of minutes without a usable reading: [["03:10","03:14"], ...], both ends missing */
function gapsOf(seconds, start) {
  const have = new Set(seconds.map((s) => Math.floor((s - start) / 60))), runs = [];
  for (let m = 0; m < 1440; m++) if (!have.has(m)) { if (runs.at(-1)?.[1] === m - 1) runs.at(-1)[1] = m; else runs.push([m, m]); }
  return { missing: 1440 - have.size, runs: runs.map((r) => r.map((m) => clock(start + m * 60))) };
}

/** 1024 pixels, grey: each pixel is the mean of 4 x 4, otherwise fine lines turn into stripes */
function preview(bits) {
  const k = 4096 / SMALL, raw = Buffer.alloc((SMALL + 1) * SMALL);
  for (let y = 0; y < SMALL; y++) for (let x = 0; x < SMALL; x++) {
    let on = 0;
    for (let b = 0; b < k; b++) for (let a = 0; a < k; a++) { const px = x * k + a; on += bits[(y * k + b) * 512 + (px >> 3)] >> (7 - (px & 7)) & 1; }
    raw[y * (SMALL + 1) + 1 + x] = Math.round(on * 255 / (k * k));
  }
  const chunk = (type, body) => { const b = Buffer.alloc(body.length + 12); b.writeUInt32BE(body.length); b.write(type, 4, 'latin1'); body.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, -4)), b.length - 4); return b; };
  const head = Buffer.alloc(13); head.writeUInt32BE(SMALL); head.writeUInt32BE(SMALL, 4); head[8] = 8;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

async function collect(out, modulePath) {
  const m = await load(modulePath), moduleSha = sha(readFileSync(modulePath));
  const rows = await feed(), sec = (r) => Date.parse(r.time_tag) / 1000;
  const long = rows.filter((r) => r.energy === LONG).sort((a, b) => sec(a) - sec(b));
  if (!long.length || long.some((r) => !Number.isFinite(sec(r)) || !('flux' in r))) throw new Error('NOAA has changed its file, nothing saved');
  const first = sec(long[0]), last = sec(long.at(-1));
  for (const d of ['days', 'moments', 'raw', 'preview', 'module']) mkdirSync(join(out, d), { recursive: true });

  for (let start = Math.ceil(first / DAY) * DAY; start + DAY + 3600 <= last; start += DAY) { // an hour later nothing of that day is still on its way
    const day = name(start), file = join(out, 'days', `${day}.json`);
    if (existsSync(file)) continue;
    const mine = rows.filter((r) => sec(r) >= start && sec(r) < start + DAY);
    const good = long.filter((r) => sec(r) >= start && sec(r) < start + DAY && r.flux > 0);
    if (!good.length) { console.log(day, 'no readings at all'); continue; }
    const peak = good.reduce((a, b) => (b.flux > a.flux ? b : a)), top = sec(peak), raw = JSON.stringify(mine).replaceAll('},{', '},\n{') + '\n';
    const pair = (r) => [sec(r), m.doseOf(r.flux)], today = good.map(pair);
    /** One set of six: 24 hours, the left edge as sun() sets it, the bits and the previews */
    const set = (begin, readings, extra, label) => {
      const gaps = gapsOf(readings.map((r) => r[0]), begin);
      const d = {
        day, ...extra, source: 'NOAA SWPC, GOES X-ray flux 0.1-0.8 nm, primary satellite', satellites: [...new Set(good.map((r) => r.satellite))],
        from: begin + DAY / 512 - 60, missing: gaps.missing, gaps: gaps.runs, peak: { time: clock(top), flux: peak.flux, class: m.flare(peak.flux) },
        raw: sha(raw), module: moduleSha, node: process.version, sealed: new Date().toISOString(), bits: {}, readings,
      };
      for (const p of Object.keys(m.SERIES)) { const bits = m.render(readingsOf(d), p); d.bits[p] = sha(bits); save(join(out, 'preview', `${day}-${label}${p}.png`), preview(bits)); }
      return d;
    };
    const d = set(start, today, {}, '');
    const begin = top - DAY + 60, before = join(out, 'days', `${name(start - DAY)}.json`); // the evening before: from the archive, else from the feed
    const evening = existsSync(before) ? read(before).readings : long.filter((r) => sec(r) >= start - DAY && sec(r) < start && r.flux > 0).map(pair);
    const moment = set(begin, [...evening, ...today].filter((r) => r[0] >= begin && r[0] <= top), { moment: new Date(top * 1000).toISOString() }, 'moment-');
    save(join(out, 'raw', `${day}.json`), raw);
    save(join(out, 'module', `${moduleSha}.mjs`), readFileSync(modulePath));
    save(join(out, 'moments', `${day}.json`), JSON.stringify(moment) + '\n');
    save(file, JSON.stringify(d) + '\n'); // last: only a complete day counts as sealed
    console.log(day, d.readings.length, 'readings,', d.missing, 'missing, peak', d.peak.class);
  }
  index(out);
  const due = name(Date.now() / 1000 - DAY - 12 * 3600); // noon UTC: yesterday has to be here
  if (!process.env.SUN_FEED && !existsSync(join(out, 'days', `${due}.json`))) { console.error(`${due} is missing`); process.exitCode = 1; }
}

function momentOf(out, f) {
  const text = readFileSync(join(out, 'moments', f)), d = JSON.parse(text);
  return { time: d.moment, readings: d.readings.length, gaps: d.missing, data: sha(text), bits: d.bits };
}

function index(out) {
  const files = readdirSync(join(out, 'days')).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort();
  const days = files.map((f) => { const text = readFileSync(join(out, 'days', f)), d = JSON.parse(text); return { day: d.day, readings: d.readings.length, gaps: d.missing, peak: d.peak.class, data: sha(text), module: d.module, bits: d.bits, moment: momentOf(out, f) }; }).reverse();
  const lost = [];
  if (days.length) for (let s = Date.parse(days.at(-1).day) / 1000; name(s) < days[0].day; s += DAY) if (!files.includes(`${name(s)}.json`)) lost.push(name(s));
  save(join(out, 'index.json'), JSON.stringify({ lost, days }, null, 1) + '\n');
  const p = days.length ? Object.keys(days[0].bits) : [];
  save(join(out, 'README.md'), `# The Sun, day by day

Readings for [glitch toTheMoon](https://character.vision/glitch-tothemoon), Decosa & Goodlife. X-ray flux of the Sun, measured by GOES, published by the NOAA Space Weather Prediction Center. One file per UTC day, 00:00 to 24:00, sealed after the day is over. Missing minutes are listed, never filled in.

- \`index.json\` all days, newest first. \`gaps\`: minutes without a reading. \`data\`: SHA-256 of the day's file. \`bits\`: SHA-256 of each packed picture, 2,097,152 bytes
- \`moments/\` the same for the 24 hours up to the strongest minute of the day, previews named \`-moment-\`
- \`days/\` readings as [seconds, dose] for \`render()\`. \`raw/\` NOAA's rows, all fields. \`module/\` the code that made the pictures, named by its SHA-256. \`preview/\` 1024 pixels
- The same bits again: \`render(Object.assign(day.readings, { from: day.from }), 'pwm-01')\`
${lost.length ? `\nDays without data: ${lost.join(', ')}\n` : ''}
| Day | ${p.map((k) => k.toUpperCase().replace('-', ' ')).join(' | ')} |
|---|${p.map(() => '---').join('|')}|
${days.slice(0, 16).flatMap((d) => [['', `${d.day}<br>${d.peak}${d.gaps ? `<br>${d.gaps} min missing` : ''}`], ['moment-', `moment<br>${d.moment.time.slice(11, 16)} UTC`]].map(([w, text]) => `| ${text} | ${p.map((k) => `<img src="preview/${d.day}-${w}${k}.png" width="128" alt="${k}, ${w && 'moment, '}${d.day}">`).join(' | ')} |`)).join('\n')}
`);
}

async function check(out) {
  let bad = 0;
  for (const e of read(join(out, 'index.json')).days) {
    const text = readFileSync(join(out, 'days', `${e.day}.json`)), d = JSON.parse(text), file = join(out, 'module', `${d.module}.mjs`), m = await load(file);
    const wrong = Object.keys(d.bits).filter((p) => sha(m.render(readingsOf(d), p)) !== d.bits[p]);
    if (sha(text) !== e.data) wrong.push('day file');
    const late = readFileSync(join(out, 'moments', `${e.day}.json`)), q = JSON.parse(late);
    if (sha(late) !== e.moment.data) wrong.push('moment file');
    for (const p of Object.keys(q.bits)) if (sha(m.render(readingsOf(q), p)) !== q.bits[p]) wrong.push(`moment ${p}`);
    if (sha(readFileSync(join(out, 'raw', `${e.day}.json`))) !== d.raw) wrong.push('raw file');
    if (sha(readFileSync(file)) !== d.module) wrong.push('module');
    const flux = read(join(out, 'raw', `${e.day}.json`)).filter((r) => r.energy === LONG && r.flux > 0).sort((a, b) => a.time_tag < b.time_tag ? -1 : 1);
    if (flux.length !== d.readings.length || flux.some((r, i) => Date.parse(r.time_tag) / 1000 !== d.readings[i][0] || Math.abs(m.doseOf(r.flux) - d.readings[i][1]) > 1e-9)) wrong.push('raw and readings differ');
    bad += wrong.length; console.log(e.day, wrong.length ? `WRONG: ${wrong.join(', ')}` : 'same bits');
  }
  if (bad) process.exitCode = 1;
}

const [a, b] = process.argv.slice(2);
if (a === '--check') await check(b); else await collect(a, b);
