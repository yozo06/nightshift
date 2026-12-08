// Counts what a run used, from its own session record. No model involved; prints counts only.
//   node tools/usage.mjs --run run-YYYYMMDDTHHMMSS [--prev]   merge usage into log/runs/<id>/run.json
//   node tools/usage.mjs --day YYYY-MM-DD                      print the IST-day totals over all run.json files
// NS_ROOT: the tool's folder (default: the one above tools/). NS_RECORDS_ROOT: where session records sit (default: the recordsRoot setting). NS_NOW: a fixed "now" (tests).
import fs from 'node:fs';
import { NS, die, readJsonOr, writeJson } from './lib.mjs';
import { recordsRoot } from './settings.mjs';

const ROOT = process.env.NS_ROOT || NS, RUNS = ROOT + '/log/runs';
const RUN_RE = /^run-\d{8}T\d{6}$/, FAMS = ['opus', 'sonnet', 'haiku', 'other'];
const nowMs = () => { const n = Date.parse(process.env.NS_NOW || ''); return isFinite(n) ? n : Date.now(); };
const num = v => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const zero = () => ({ in: 0, out: 0, cacheRead: 0, cacheWrite: 0 });
const family = m => { const s = String(m || '').toLowerCase(); return FAMS.slice(0, 3).find(f => s.includes(f)) || 'other'; };

// every .jsonl under a folder, to depth 6 (the same walk as check-write.mjs); records of agents sit in "subagents" folders
function walk(d, depth, out, skipSub) {
  let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return out; }
  for (const f of list) {
    const full = d + '/' + f.name;
    if (f.isDirectory()) { if (depth < 6 && f.name !== 'tool-results' && !(skipSub && f.name === 'subagents')) walk(full, depth + 1, out, skipSub); continue; }
    if (f.isFile() && f.name.endsWith('.jsonl')) out.push(full);
  }
  return out;
}
const lines = file => { try { return fs.readFileSync(file, 'utf8').split('\n'); } catch (e) { return []; } };
const parse = line => { try { return JSON.parse(line); } catch (e) { return null; } };

// the session record whose earliest line naming the run id is first (agents' own records are never the main one)
function findMain(id, sinceMs) {
  let best = null;
  for (const file of walk(recordsRoot(), 0, [], true)) {
    let info = null; try { info = fs.statSync(file); } catch (e) { continue; }
    if (info.mtimeMs < sinceMs || info.size > 400e6) continue;
    for (const line of lines(file)) {
      if (!line.includes(id)) continue;
      const o = parse(line), at = Date.parse(o && o.timestamp || '');
      if (isFinite(at) && at >= sinceMs && (!best || at < best.at)) best = { file, at };
      if (isFinite(at)) break;
    }
  }
  return best && best.file;
}

// message id seen once only; lines outside [from, to] are skipped
function sumFile(file, from, to, seen, onMsg) {
  let first = null;
  for (const line of lines(file)) {
    if (!line.includes('"usage"') && first != null) continue;
    const o = parse(line); if (!o || typeof o !== 'object') continue;
    const at = Date.parse(o.timestamp || ''); if (!isFinite(at)) continue;
    if (first == null) first = at;
    const m = o.message; if (at < from || at > to || !m || typeof m !== 'object' || !m.usage || typeof m.usage !== 'object') continue;
    if (typeof m.id === 'string' && m.id) { if (seen.has(m.id)) continue; seen.add(m.id); }
    onMsg(m, m.usage);
  }
  return first;
}

// Where a run's window stops: its end. A run that never got one (a crash, a stop) and has a later run folder stops at the
// earlier of two times: where the next run folder starts, and its own last line in the main record that names the run id
// plus a margin (every step of a recipe carries the run id, so that line is the run's last step). So the owner's own work in
// the same session after the run stopped is not counted as the run's. No line names the run id: the next run's start.
// A run with no later run folder is still going or the newest: its window runs to now.
const MARGIN_MS = 120000;
const mains = new Map();
function lastNamed(id, from) {
  const key = id + '@' + from;
  if (!mains.has(key)) {
    const main = findMain(id, from - 60000); let last = null;
    if (main) for (const line of lines(main)) {
      if (!line.includes(id)) continue;
      const at = Date.parse((parse(line) || {}).timestamp || '');
      if (isFinite(at) && (last == null || at > last)) last = at;
    }
    mains.set(key, last);
  }
  return mains.get(key);
}
function windowEnd(id, run) {
  const e = Date.parse(run.end || ''); if (isFinite(e)) return e;
  let names = []; try { names = fs.readdirSync(RUNS).filter(n => RUN_RE.test(n) && n > id).sort(); } catch (e2) { names = []; }
  for (const n of names) {
    const s = Date.parse((readJsonOr(RUNS + '/' + n + '/run.json', {}) || {}).start || ''); if (!isFinite(s)) continue;
    const last = lastNamed(id, Date.parse(run.start));
    return last == null ? s : Math.min(s, last + MARGIN_MS);
  }
  return null;
}
function compute(id, run) {
  const from = Date.parse(run.start), to = windowEnd(id, run) ?? nowMs();
  if (!isFinite(from) || to < from) return null;
  const main = findMain(id, from - 60000); if (!main) return null;
  const seen = new Set(), mainSum = zero(), perModel = new Map();
  const subs = Object.fromEntries(FAMS.map(f => [f, Object.assign({ n: 0 }, zero())]));
  const add = (t, u) => { t.in += num(u.input_tokens); t.out += num(u.output_tokens); t.cacheRead += num(u.cache_read_input_tokens); t.cacheWrite += num(u.cache_creation_input_tokens); };
  sumFile(main, from, to, seen, (m, u) => {
    add(mainSum, u);
    if (typeof m.model === 'string' && m.model && m.model[0] !== '<') perModel.set(m.model, (perModel.get(m.model) || 0) + num(u.output_tokens));
  });
  let model = 'unknown', top = -1;
  for (const [k, v] of perModel) if (v > top) { top = v; model = k; }
  for (const file of walk(main.slice(0, -'.jsonl'.length), 0, [], false)) {
    let fam = null;
    const first = sumFile(file, from, to, seen, (m, u) => { fam = fam || family(m.model); add(subs[family(m.model)], u); });
    if (first != null && first >= from && first <= to) subs[fam || 'other'].n++;
  }
  return { main: Object.assign({ model: model.slice(0, 60) }, mainSum), subs, minutes: Math.round((to - from) / 60000), from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

function doRun(id) {
  const dir = RUNS + '/' + id, run = readJsonOr(dir + '/run.json', null);
  if (!run || typeof run !== 'object') return 'missing';
  const u = compute(id, run); if (!u) return 'none';
  writeJson(dir + '/run.json', Object.assign(run, { usage: u }));
  return u;
}
const show = (id, u) => console.log(id + ': ' + (typeof u === 'string' ? 'no usage (' + u + ')' : 'main out ' + u.main.out + ', in ' + u.main.in + ', cache read ' + u.main.cacheRead + ', cache write ' + u.main.cacheWrite
  + '; ' + FAMS.map(f => f + ' n ' + u.subs[f].n + ' out ' + u.subs[f].out).join('; ') + '; minutes ' + u.minutes));

const arg = k => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : null; };
const ist = ms => new Date(ms + 330 * 60000).toISOString().slice(0, 10);

if (arg('day')) {
  const day = arg('day'); if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) die(64, '--day must look like 2026-12-07');
  const tot = { day, runs: 0, withoutUsage: 0, minutes: 0, main: zero(), subs: Object.fromEntries(FAMS.map(f => [f, Object.assign({ n: 0 }, zero())])) };
  let names = []; try { names = fs.readdirSync(RUNS); } catch (e) { names = []; }
  for (const id of names.filter(n => RUN_RE.test(n))) {
    const run = readJsonOr(RUNS + '/' + id + '/run.json', null), s = Date.parse(run && run.start || '');
    if (!isFinite(s) || ist(s) !== day) continue;
    tot.runs++; const u = run.usage;
    if (!u || !u.main || !u.subs) { tot.withoutUsage++; continue; }
    tot.minutes += num(u.minutes);
    for (const k of Object.keys(zero())) { tot.main[k] += num(u.main[k]); for (const f of FAMS) tot.subs[f][k] += num(u.subs[f] && u.subs[f][k]); }
    for (const f of FAMS) tot.subs[f].n += num(u.subs[f] && u.subs[f].n);
  }
  console.log(JSON.stringify(tot));
} else if (arg('run')) {
  const id = arg('run'); if (!RUN_RE.test(id)) die(64, '--run must look like run-20261205T181203');
  if (!fs.existsSync(RUNS + '/' + id + '/run.json')) die(64, 'no such run: ' + id);
  if (process.argv.includes('--prev')) {
    // every earlier run of the last 14 days whose usage is missing or stops short of its window, newest first, at most 10:
    // a stopped night (VPN off) is never "the previous run" of the night after it, and would otherwise stay uncounted
    const cut = nowMs() - 14 * 864e5;
    const prevs = fs.readdirSync(RUNS).filter(n => RUN_RE.test(n) && n < id).sort().reverse().filter(n => {
      const r = readJsonOr(RUNS + '/' + n + '/run.json', {}) || {}, e = windowEnd(n, r), st = Date.parse(r.start || '');
      return isFinite(st) && st >= cut && !(r.usage && e != null && Date.parse(r.usage.to) >= e - 1000);
    }).slice(0, 10);
    for (const prev of prevs) show(prev, doRun(prev));
  }
  const u = doRun(id); show(id, u);
  if (typeof u === 'string') process.exit(65);
} else die(64, 'usage: usage.mjs --run <run id> [--prev] | --day YYYY-MM-DD');
