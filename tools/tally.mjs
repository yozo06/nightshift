#!/usr/bin/env node
// The day tally, the mechanical part. One document a day (days/<IST date>), recomputed from its sources every time, so a
// number can be rebuilt and never depends on what an earlier run counted. The model copies the ops file this script
// writes into one db_write, unchanged. Contract: ../contracts/days.md.
//
//   node tally.mjs need    --run <id>                         (the day documents to db_get first, and state/now)
//   node tally.mjs build   --run <id>                         (writes out/day.ops.json: the days, then the final state/now)
//   node tally.mjs confirm --run <id> --written yes|no        (only yes is remembered, in log/days.jsonl)
//
// Page documents are read only through the reader in lib.mjs (the model db_gets and db_lists them; the answers are in
// this session's own record). The merged-pull-request list is found in the same record. Nothing here lists notes,
// questions, chats, replies or visits, and nothing here deletes. Outside a night run it takes the sweep lock itself.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { die, readJsonOr, writeJson, lockHolder, readPageAnswers, preferRunRecord } from './lib.mjs';
import { recordsRoot } from './settings.mjs';
import { root, runsDir, RUN_ID, say, isObj, isoMs, nowMs, iso, dayOf, isDay, dayStart, addDays, argvOf, optOf, readRun, kindOf, readConfig, gateFor, cleanDeep, dirtyTexts,
  validNow, planFacts, staleFor, readDoc, writeOps, setOp, opsKey, LOCK_MS, reviewsWrite } from './now.mjs';

const SOURCES = ['merged', 'marks', 'answers', 'claims', 'flags', 'requests', 'settings', 'runs', 'usage'];   // the words `missing` may hold
const FAM = ['opus', 'sonnet', 'haiku', 'other'];
// Counts of things are 0 to a million. Tokens are not capped there: a real day's cache reads pass a million, so spend
// numbers go to ten billion, and a sum over that is written as nothing (never as a clamped number) and named in missing.
const MAX_COUNT = 1000000, MAX_SPEND = 1e10, WINDOW_DAYS = 14, PER_RUN = 4;
// a day document is at most 4 KB; NS_DAY_MAX_BYTES can only lower that (a test of the refusal)
export const maxBytes = () => { const v = +process.env.NS_DAY_MAX_BYTES; return Number.isInteger(v) && v > 0 && v < 4096 ? v : 4096; };
export const COLLECTIONS = ['marks', 'answers', 'claims', 'flags', 'requests', 'settings'];   // every collection this script ever lists
const PRESS_COLLECTIONS = COLLECTIONS.filter(c => c !== 'marks');
const STOPS = ['budget', 'paused', 'filter', 'refused', 'error'];   // the reasons in a run's stop.json (now.mjs end); a VPN stop shows as reach:false in run.json
const RUN_STOPS = ['vpn', ...STOPS];
const stopOf = f => (isObj(f) && STOPS.includes(f.stop) ? f.stop : undefined);   // the stop a stop.json holds, if it is one the contract knows

// ---------- counts: an integer 0 to the cap (a million; ten billion for spend), or nothing ----------
const isCount = (v, max = MAX_COUNT) => Number.isInteger(v) && v >= 0 && v <= max;
// an answer counts when option is a whole number from -1 up: 0..n is a listed choice, -1 is "Something else" (an undo deletes the document)
const isAnswer = v => Number.isInteger(v) && v >= -1;
const keep = (computed, stored, max) => (computed != null ? computed : isCount(stored, max) ? stored : null);   // a number is never replaced by null
// a day that is over never loses a counted press: the page keeps only each document's latest press, so a later change must not lower it
const keepUp = (computed, stored) => (computed != null && isCount(stored) ? Math.max(computed, stored) : keep(computed, stored));
const fam = (f = () => null) => Object.fromEntries(FAM.map(k => [k, f(k)]));

// ---------- sources ----------
function readCollection(name, sinceMs, runId) {
  const r = readPageAnswers({ tool: 'db_list', collection: name, sinceMs, runId });
  if (r.refused) return null;
  let docs = r.docs;
  // a document listed without its data (too large) is read from the db_get the recipe makes for it; one still unread leaves the list unread
  if (!r.complete && docs.some(d => d.tooLarge) && /without its data/.test(r.reason || '')) {
    docs = docs.map(d => {
      if (!d.tooLarge) return d;
      const g = readPageAnswers({ tool: 'db_get', path: name + '/' + d.id, sinceMs, runId });
      return g.complete && !g.refused && g.docs.length && isObj(g.docs[0].data) ? Object.assign({}, d, { data: g.docs[0].data, tooLarge: undefined }) : d;
    });
    if (docs.some(d => d.tooLarge && !isObj(d.data))) return null;
  } else if (!r.complete) return null;   // null: not read
  return docs.filter(d => isObj(d) && isObj(d.data));
}
const toMs = v => {
  if (typeof v === 'number' && isFinite(v)) return v < 1e11 ? v * 1000 : v;
  if (typeof v === 'string' && /^\d{9,13}$/.test(v)) return toMs(+v);
  return isoMs(v);
};
// The newest answer to list_pull_requests (state MERGED, the configured repository) since this run started, from the session record.
function findMerged(sinceMs, repo, runId) {
  const base = recordsRoot(), files = [];
  const ls = d => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return []; } };
  for (const d of ls(base)) if (d.isDirectory()) for (const f of ls(base + '/' + d.name)) {
    if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
    const full = base + '/' + d.name + '/' + f.name; let info = null; try { info = fs.statSync(full); } catch (e) { continue; }
    if (info.mtimeMs >= sinceMs && info.size < 400e6) files.push(full);
  }
  files.splice(0, files.length, ...preferRunRecord(files, runId));
  const unwrap = v => { if (isObj(v) && typeof v.result === 'string') { try { v = JSON.parse(v.result); } catch (e) { return null; } } return Array.isArray(v) || isObj(v) ? v : null; };
  let best = null;
  for (const file of files) {
    const asked = new Map(); let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch (e) { continue; }
    for (const line of text.split('\n')) {
      if (!line.includes('list_pull_requests') && ![...asked.keys()].some(k => line.includes(k))) continue;
      let o = null; try { o = JSON.parse(line); } catch (e) { continue; }
      const at = Date.parse(o && o.timestamp || ''), c = o && o.message && o.message.content;
      if (!isFinite(at) || at < sinceMs || !Array.isArray(c)) continue;
      for (const b of c) {
        if (!isObj(b)) continue;
        if (o.type === 'assistant' && b.type === 'tool_use' && /(?:^|__)list_pull_requests$/.test(String(b.name)) && isObj(b.input) && String(b.input.state).toUpperCase() === 'MERGED' && String(b.input.repo_slug).toLowerCase() === repo.toLowerCase()) asked.set(String(b.id), at);
        if (o.type === 'user' && b.type === 'tool_result' && asked.has(String(b.tool_use_id)) && !b.is_error) {
          const t = Array.isArray(b.content) ? b.content.map(x => (x && typeof x.text === 'string' ? x.text : '')).join('') : typeof b.content === 'string' ? b.content : '';
          let v = null; try { v = unwrap(JSON.parse(t)); } catch (e) { v = null; }
          if (!v) {   // a long answer: the app saved it to a file of its own and left only the path
            const m = /saved to (\/[^\s"']+\.(?:txt|json))/.exec(t);
            if (m) { try { const real = fs.realpathSync(m[1]); if (real.startsWith(fs.realpathSync(base) + '/') && fs.statSync(real).size < 30e6) v = unwrap(readJsonOr(real, null)); } catch (e) { v = null; } }
          }
          const rows = Array.isArray(v) ? v : isObj(v) && Array.isArray(v.pull_requests) ? v.pull_requests : null;
          if (rows && (!best || at > best.at)) best = { at, rows, lastPage: isObj(v) && typeof v.is_last_page === 'boolean' ? v.is_last_page : null };
        }
      }
    }
  }
  return best;
}
// rows of the merged list as { ms, mine }; cut says the list may stop before the day starts (a page holds 50)
function mergedFacts(found, cfg) {
  if (!found || !cfg) return null;
  const a = cfg.authorId.toLowerCase();
  const mineRow = x => { const s = String(x.author_slug || '').toLowerCase(); return s === a || s.startsWith(a + '_') || s.startsWith(a + '@'); };
  const rows = [];
  for (const x of found.rows) {
    if (!isObj(x) || (typeof x.state === 'string' && x.state !== 'MERGED')) continue;
    const ms = toMs(x.closed_on != null ? x.closed_on : x.updated_on);
    if (ms == null) return null;   // a row with no time: the list cannot be trusted for any day
    rows.push({ ms, mine: mineRow(x) });
  }
  const oldest = rows.length ? Math.min(...rows.map(r => r.ms)) : Infinity;
  const cut = found.lastPage === false || (found.lastPage !== true && found.rows.length >= 50);
  return { rows, oldest, cut };
}

// ---------- the run folders ----------
const validUsage = u => {
  const n = v => Number.isInteger(v) && v >= 0;
  if (!isObj(u) || !isObj(u.main) || !isObj(u.subs) || !n(u.minutes)) return false;
  if (!['in', 'out', 'cacheRead', 'cacheWrite'].every(k => n(u.main[k]))) return false;
  return FAM.every(f => isObj(u.subs[f]) && ['n', 'in', 'out', 'cacheRead', 'cacheWrite'].every(k => n(u.subs[f][k])));
};
const NO_USAGE = { main: { model: '', in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, subs: Object.fromEntries(FAM.map(f => [f, { n: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }])), minutes: 0 };
// one run folder as the day needs it; { bad:true } when it cannot be read
function runRecord(id, cur) {
  const dir = runsDir() + '/' + id, run = readJsonOr(dir + '/run.json', null), startMs = isObj(run) ? isoMs(run.start) : null;
  if (startMs == null) return { id, bad: true };
  const plan = readJsonOr(dir + '/plan.json', null), result = readJsonOr(dir + '/out/result.json', null), stopFile = readJsonOr(dir + '/stop.json', null);
  const stop = stopOf(stopFile) || (run.reach === false ? 'vpn' : run.ok === false ? 'error' : undefined);
  const written = run.written === true || (!!cur && cur.id === id && run.end == null && cur.reviews === 'ok');
  const rec = { id, kind: kindOf(run) || 'session', start: run.start, startMs, ok: !stop, picks: isObj(plan) && Array.isArray(plan.picks) ? Math.min(plan.picks.length, 12) : 0, reviewed: 0, drafted: 0, redo: 0, failed: 0,
    usage: validUsage(run.usage) ? run.usage : run.reach === false ? NO_USAGE : null };   // a run that never got past the VPN check had no session record to count
  if (isoMs(run.end) != null) rec.end = run.end;
  // Is its usage the final count? Not for the run being built (counted only up to now), and not when it was computed before the run ended.
  // A run with no end that is not the current one is over (a crash never gets an end; the next night's usage --prev bounds it).
  const toMs = isObj(run.usage) ? isoMs(run.usage.to) : null;
  rec.usageDone = !(cur && cur.id === id) && (run.reach === false || !rec.end || (toMs != null && toMs >= isoMs(rec.end)));
  if (stop) rec.stop = stop;
  if (written) {
    if (!isObj(result) || !Array.isArray(result.reviews) || !Array.isArray(result.failed)) return { id, bad: true };
    rec.reviewed = rec.drafted = result.reviews.length;
    rec.redo = result.reviews.filter(r => isObj(r) && Number.isInteger(r.round) && r.round > 1).length;
    rec.failed = result.failed.length;
  }
  return rec;
}
// every run folder an IST day in [first, last] could hold (a folder's id holds its UTC time, so look a day either side)
function runsIn(first, last, cur) {
  let names = []; try { names = fs.readdirSync(runsDir()).filter(n => RUN_ID.test(n)).sort(); } catch (e) { names = []; }
  const lo = 'run-' + addDays(first, -1).replace(/-/g, ''), hi = 'run-' + addDays(last, 1).replace(/-/g, '') + 'U';
  return names.filter(n => n >= lo && n < hi).map(n => runRecord(n, cur));
}

// ---------- one day, from its sources ----------
// S = { merged, cols:{marks, answers, ...: docs | null}, runs:[records], cur }. Returns the document before stored numbers are kept.
export function computeDay(day, S, now) {
  const a = dayStart(day), b = a + 864e5, inDay = ms => ms != null && ms >= a && ms < b, at = v => inDay(isoMs(v));
  const missing = [], w = { merged: null, sent: null, decided: null, used: null, shipped: null }, d = { drafted: null, redo: null, failed: null, facts: null }, y = { walked: null, presses: null };
  if (S.merged && !(S.merged.cut && S.merged.oldest > a)) w.merged = S.merged.rows.filter(r => r.mine && inDay(r.ms)).length; else missing.push('merged');
  if (S.cols.marks) {
    let sent = 0, used = 0, walked = 0;
    for (const doc of S.cols.marks) {
      // spots is a map keyed by spot id, each { mark, at, ... }: the shape the page writes (contracts/marks-spot-at.md). Anything else holds no spots.
      const m = doc.data, spots = isObj(m.spots) ? Object.values(m.spots) : [];
      if (at(m.approvedAt)) sent++;
      let live = false;
      for (const s of spots) {
        if (!isObj(s) || (s.mark !== 'posted' && s.mark !== 'queued')) continue;
        live = true;   // posted or queued makes the review "used"
        if (s.mark === 'posted' && at(s.at)) sent++;   // only a posted spot is "sent"; a spot with no time is not counted
      }
      if (at(m.finishedAt)) { walked++; if (live) used++; }
    }
    w.sent = sent; w.used = used; y.walked = walked;
  } else missing.push('marks');
  if (S.cols.answers) w.decided = S.cols.answers.filter(x => isAnswer(x.data.option) && at(x.data.at)).length; else missing.push('answers');
  // presses: each (collection, id, at) once. An undone answer is a deleted document, so it is not listed; an answer with no valid option is not a press.
  const pressMissing = PRESS_COLLECTIONS.filter(c => !S.cols[c]);
  pressMissing.forEach(c => { if (c !== 'answers' && !missing.includes(c)) missing.push(c); });
  if (!pressMissing.length) {
    const seen = new Set();
    for (const c of PRESS_COLLECTIONS) for (const x of S.cols[c]) {
      if (c === 'answers' && !isAnswer(x.data.option)) continue;
      const t = isoMs(x.data.at); if (inDay(t)) seen.add(c + '/' + x.id + '@' + t);
    }
    y.presses = seen.size;
  }
  const sp = { runs: null, stopped: null, minutes: null, mainOut: null, agents: fam(), in: fam(), out: fam(), cacheRead: fam(), cacheWrite: fam() };
  const near = id => { const u = id.slice(4, 12); return u === day.replace(/-/g, '') || u === addDays(day, -1).replace(/-/g, ''); };   // a folder id holds the UTC date
  const mine = S.runs.filter(r => (r.bad ? near(r.id) : r.startMs >= a && r.startMs < b));
  const runsOk = mine.every(r => !r.bad), recs = mine.filter(r => !r.bad).sort((p, q) => p.startMs - q.startMs);
  if (runsOk) {
    sp.runs = recs.length; sp.stopped = recs.filter(r => r.stop).length;
    d.drafted = recs.reduce((s, r) => s + r.drafted, 0); d.redo = recs.reduce((s, r) => s + r.redo, 0); d.failed = recs.reduce((s, r) => s + r.failed, 0);
    // usage is all or nothing: a day with one run not counted yet would show a total that is too small
    if (recs.every(r => r.usage)) {
      let over = false;
      const sum = f => { const v = recs.reduce((s, r) => s + f(r.usage), 0); if (v <= MAX_SPEND) return v; over = true; return null; };
      sp.minutes = sum(u => u.minutes); sp.mainOut = sum(u => u.main.out);
      for (const f of FAM) { sp.agents[f] = sum(u => u.subs[f].n); for (const k of ['in', 'out', 'cacheRead', 'cacheWrite']) sp[k][f] = sum(u => u.subs[f][k]); }
      if (over) missing.push('usage');   // a total over its cap was written as null: it could not be given
    } else missing.push('usage');
  } else missing.push('runs', 'usage');
  const growing = runsOk && !recs.every(r => r.usageDone);   // read, but counted only up to now or before the run ended: not missing, only not final yet
  const runs = runsOk ? recs.slice(-8).map(r => Object.assign({ id: r.id, kind: r.kind, start: r.start }, r.end ? { end: r.end } : {}, { ok: r.ok, picks: r.picks, reviewed: r.reviewed }, r.stop ? { stop: r.stop } : {})) : [];
  const miss = SOURCES.filter(s => missing.includes(s));
  return { v: 1, day, at: iso(now), final: now >= b && miss.length === 0 && !growing, missing: miss, work: w, deputy: d, you: y, spend: sp, runs, shipped: [], unlinked: null };
}
// the numbers a source could not give stay what the page already holds; a string, a fraction or a negative number is not kept
export function keepStored(doc, stored) {
  if (!isObj(stored)) return doc;
  const out = JSON.parse(JSON.stringify(doc)), s = k => (isObj(stored[k]) ? stored[k] : {});
  // run folders that could not be read: the runs the page already holds stay (only if each still meets the contract)
  if (doc.missing.includes('runs') && Array.isArray(stored.runs) && stored.runs.length <= 8 && stored.runs.every(validRun)) out.runs = stored.runs;
  const over = dayOf(isoMs(doc.at)) > doc.day;   // the day is already over when this is computed (today's own count can still go down)
  for (const k of ['merged', 'sent', 'decided', 'used']) out.work[k] = (over && k === 'decided' ? keepUp : keep)(doc.work[k], s('work')[k]);
  for (const k of ['drafted', 'redo', 'failed']) out.deputy[k] = keep(doc.deputy[k], s('deputy')[k]);
  for (const k of ['walked', 'presses']) out.you[k] = (over && k === 'presses' ? keepUp : keep)(doc.you[k], s('you')[k]);
  for (const k of ['runs', 'stopped']) out.spend[k] = keep(doc.spend[k], s('spend')[k]);
  for (const k of ['minutes', 'mainOut']) out.spend[k] = keep(doc.spend[k], s('spend')[k], MAX_SPEND);
  for (const g of ['agents', 'in', 'out', 'cacheRead', 'cacheWrite']) for (const f of FAM) out.spend[g][f] = keep(doc.spend[g][f], isObj(s('spend')[g]) ? s('spend')[g][f] : null, MAX_SPEND);
  return out;
}
export const dayBytes = doc => Buffer.byteLength(JSON.stringify(doc));

// ---------- the contract: C-day. Returns the list of what is wrong ([] when the document is good) ----------
const exact = (o, keys) => isObj(o) && Object.keys(o).length === keys.length && keys.every(k => k in o);
const okCount = (v, max) => v === null || isCount(v, max);
function validRun(r) {
  if (!isObj(r) || !Object.keys(r).every(k => ['id', 'kind', 'start', 'end', 'ok', 'picks', 'reviewed', 'stop'].includes(k))) return false;
  return RUN_ID.test(r.id) && ['night', 'sweep', 'session'].includes(r.kind) && isoMs(r.start) != null && (!('end' in r) || isoMs(r.end) != null) && typeof r.ok === 'boolean'
    && isCount(r.picks) && isCount(r.reviewed) && (!('stop' in r) || RUN_STOPS.includes(r.stop));
}
export function checkDay(d) {
  const bad = [];
  if (!exact(d, ['v', 'day', 'at', 'final', 'missing', 'work', 'deputy', 'you', 'spend', 'runs', 'shipped', 'unlinked'])) return ['keys'];
  if (d.v !== 1) bad.push('v');
  if (!isDay(d.day)) bad.push('day');
  if (isoMs(d.at) == null) bad.push('at');
  if (typeof d.final !== 'boolean') bad.push('final');
  if (!Array.isArray(d.missing) || d.missing.length > 10 || !d.missing.every(m => SOURCES.includes(m))) bad.push('missing');
  else if (d.final === true && d.missing.length) bad.push('final with missing');
  const group = (g, keys) => exact(d[g], keys) && keys.every(k => okCount(d[g][k]));
  if (!group('work', ['merged', 'sent', 'decided', 'used', 'shipped']) || d.work.shipped !== null) bad.push('work');
  if (!group('deputy', ['drafted', 'redo', 'failed', 'facts']) || d.deputy.facts !== null) bad.push('deputy');
  if (!group('you', ['walked', 'presses'])) bad.push('you');
  const sp = d.spend;
  if (!exact(sp, ['runs', 'stopped', 'minutes', 'mainOut', 'agents', 'in', 'out', 'cacheRead', 'cacheWrite']) || !['runs', 'stopped'].every(k => okCount(sp[k])) || !['minutes', 'mainOut'].every(k => okCount(sp[k], MAX_SPEND))
    || !['agents', 'in', 'out', 'cacheRead', 'cacheWrite'].every(g => exact(sp[g], FAM) && FAM.every(f => okCount(sp[g][f], MAX_SPEND)))) bad.push('spend');
  if (!Array.isArray(d.runs) || d.runs.length > 8 || !d.runs.every(validRun)) bad.push('runs');
  if (!Array.isArray(d.shipped) || d.shipped.length) bad.push('shipped');
  if (d.unlinked !== null) bad.push('unlinked');
  if (dayBytes(d) > maxBytes()) bad.push('over ' + maxBytes() + ' bytes (' + dayBytes(d) + ')');
  return bad;
}

// ---------- which days ----------
const LOG_FILE = () => root() + '/log/days.jsonl';
function lastEntries() {
  const last = new Map();
  let text = ''; try { text = fs.readFileSync(LOG_FILE(), 'utf8'); } catch (e) { text = ''; }
  for (const l of text.split('\n')) { try { const o = JSON.parse(l); if (isObj(o) && isDay(o.day) && typeof o.final === 'boolean') last.set(o.day, o); } catch (e) { /* a damaged line says nothing */ } }
  return last;
}
// today, and the earlier days within 14 whose last confirmed write was not final (or that were never confirmed but had a run):
// the newest three, so a day that cannot be finished never crowds out yesterday; listed oldest first
export function pickDays(now) {
  const today = dayOf(now), last = lastEntries(), older = [];
  const early = addDays(today, -WINDOW_DAYS), recs = runsIn(early, addDays(today, -1), null);
  const hadRun = d => recs.some(r => !r.bad && r.startMs >= dayStart(d) && r.startMs < dayStart(d) + 864e5);
  for (let k = WINDOW_DAYS; k >= 1; k--) {
    const d = addDays(today, -k), e = last.get(d);
    if (e ? e.final === false : hadRun(d)) older.push(d);
  }
  return older.slice(-(PER_RUN - 1)).concat(today);
}

// ---------- the locks ----------
// The sweep lock: a night run holds it; outside one, this script takes it for its own work. And one tally at a time per run:
// a folder made with mkdir, which only one process can make.
function takeLock(id, dir) {
  const mineDir = dir + '/tally.lock', lock = root() + '/log/sweep.lock';
  let age = null; try { age = Date.now() - fs.statSync(mineDir).mtimeMs; } catch (e) { age = null; }
  if (age != null && age < 10 * 60e3) die(3, 'STOP. Another tally of this run is running (' + Math.round(age / 60000) + ' minutes old). Nothing was done.');
  if (age != null) fs.rmSync(mineDir, { recursive: true, force: true });   // left by a run that died
  try { fs.mkdirSync(mineDir); } catch (e) { die(3, 'STOP. Another tally of this run took its lock first. Nothing was done.'); }
  const undo = [() => fs.rmSync(mineDir, { recursive: true, force: true })];
  const release = () => { while (undo.length) { try { undo.pop()(); } catch (e) { /* already gone */ } } };
  process.on('exit', release);
  const h = lockHolder();
  if (h && h.run === id && !fs.existsSync(lock + '/tally')) return release;   // the night run's own lock
  if (h && h.ageMs < LOCK_MS) { release(); die(3, 'STOP. Another sweep holds the lock (' + Math.round(h.ageMs / 60000) + ' minutes old). Nothing was done.'); }
  fs.mkdirSync(root() + '/log', { recursive: true });
  if (h) fs.rmSync(lock, { recursive: true, force: true });   // a lock that old belongs to a run that died
  try { fs.mkdirSync(lock); } catch (e) { release(); die(3, 'STOP. Another sweep took the lock first. Nothing was done.'); }
  const token = process.pid + ' ' + Date.now();
  fs.writeFileSync(lock + '/run', id); fs.writeFileSync(lock + '/tally', token);
  undo.push(() => { if (fs.readFileSync(lock + '/tally', 'utf8') === token) fs.rmSync(lock, { recursive: true, force: true }); });
  return release;
}

// ---------- commands ----------
function need() {
  const { id, startMs } = readRun(optOf(argvOf(), 'run')), days = pickDays(nowMs());
  say({ run: id, today: dayOf(nowMs()), days, read: days.map(d => 'days/' + d).concat('state/now'), since: iso(startMs),
    next: 'db_get each path in read (one that does not exist is fine), then: build --run ' + id });
}

function build() {
  const argv = argvOf(), { id, dir, run, startMs } = readRun(optOf(argv, 'run'));
  const release = takeLock(id, dir);
  try {
    const now = nowMs(), cfg = readConfig(), days = pickDays(now), skipped = [];
    const cols = {}; for (const c of ['marks', ...PRESS_COLLECTIONS]) cols[c] = readCollection(c, startMs, id);
    const cur = { id, reviews: reviewsWrite(id) };
    const S = { merged: cfg && cfg.repository ? mergedFacts(findMerged(startMs, cfg.repository, id), cfg) : null, cols, runs: runsIn(days[0], days[days.length - 1], cur) };
    const gate = gateFor(cfg), ops = [], built = [], already = [];
    for (const day of days) {
      const stored = readDoc('days/' + day, startMs, id);
      if (stored.state === 'unread') { skipped.push({ day, why: 'no db_get answer for it is on record' }); continue; }
      if (stored.state === 'read' && isObj(stored.data) && stored.data.final === true) { skipped.push({ day, why: 'already final' }); already.push(day); continue; }
      const doc = cleanDeep(gate, keepStored(computeDay(day, S, now), stored.state === 'read' ? stored.data : null)), bad = checkDay(doc);
      if (bad.length) { skipped.push({ day, why: 'does not meet its contract: ' + bad.join(', ') }); continue; }
      ops.push(setOp('days/' + day, doc, stored.state === 'read' ? stored.version : null));
      built.push({ day, final: doc.final, missing: doc.missing, bytes: dayBytes(doc) });
    }
    // the last op: state/now, finished. A newer run's status is never overwritten.
    const nowDoc = readDoc('state/now', startMs, id), f = planFacts(dir), kind = kindOf(run);
    if (nowDoc.state === 'unread') skipped.push({ day: 'state/now', why: 'no db_get answer for it is on record' });
    else if (nowDoc.state === 'read' && isObj(nowDoc.data) && RUN_ID.test(String(nowDoc.data.run)) && nowDoc.data.run > id) skipped.push({ day: 'state/now', why: 'a newer run owns it' });
    else if (stopOf(readJsonOr(dir + '/stop.json', null))) skipped.push({ day: 'state/now', why: 'this run ended with a stop' });   // never turn "Stopped" into "Done"
    else if (!kind) skipped.push({ day: 'state/now', why: 'the run has no kind' });
    else {
      let doc = { v: 1, run: id, kind, start: run.start, step: 'done', stepAt: iso(now), staleAfter: staleFor(f), picks: f.picks, held: f.held };
      doc.end = iso(now);
      if (cur.reviews) doc.writes = { reviews: cur.reviews };
      doc = cleanDeep(gate, doc);
      if (!validNow(doc)) die(2, 'NOT BUILT. The state/now document does not meet its contract.');
      ops.push(setOp('state/now', doc, nowDoc.state === 'read' ? nowDoc.version : null));
    }
    if (!ops.length) die(2, 'NOT BUILT. Nothing could be built: ' + skipped.map(s => s.day + ' (' + s.why + ')').join('; ') + '.');
    // the last look before anything leaves this Mac: no text bound for the page may still trip the filter
    const left = dirtyTexts(gate, ops.map(o => o.data));
    if (left.length) die(2, 'NOT BUILT. The privacy filter still finds: ' + [...new Set(left)].join(', ') + '. Write nothing to the page.');
    const w = writeOps(dir, 'day', ops);
    writeJson(dir + '/tally.json', Object.assign({ v: 1, builtAt: iso(now), days: built, alreadyFinal: already, key: w.idempotencyKey }, cur.reviews ? { writes: { reviews: cur.reviews } } : {}));
    say({ run: id, opsFile: w.opsFile, callFile: w.callFile, idempotencyKey: w.idempotencyKey, ops: ops.length, bytes: w.bytes, since: iso(now), days: built, skipped, writes: cur.reviews || null,
      next: 'One db_write call with the slug and exactly the ops in opsFile. Then: check-write.mjs --ops <opsFile> --since <since>, then: confirm --run ' + id + ' --written yes|no' });
  } finally { release(); }
}

function confirm() {
  const argv = argvOf(), { id, dir } = readRun(optOf(argv, 'run')), written = optOf(argv, 'written');
  if (!['yes', 'no'].includes(written)) die(64, '--written must be yes or no');
  const release = takeLock(id, dir);
  try {
    const t = readJsonOr(dir + '/tally.json', null);
    if (!isObj(t) || !Array.isArray(t.days)) die(2, 'NOT BUILT. This run has no built tally to confirm.');
    if (t.confirmed) return say({ run: id, appended: 0, note: 'Already confirmed. Nothing was done.' });
    if (written === 'no') return say({ run: id, appended: 0, note: 'Not written: the next run recomputes these days from their sources.' });
    // the ops file on disk must still be the one that was built: a file changed after the build is not what the page was told
    const opsFile = dir + '/out/day.ops.json', callFile = dir + '/out/day.call.json', onDisk = readJsonOr(opsFile, null), call = readJsonOr(callFile, null);
    if (!Array.isArray(onDisk) || typeof t.key !== 'string' || opsKey('day', onDisk) !== t.key || (isObj(call) && call.idempotencyKey !== t.key))
      die(2, 'NOT CONFIRMED. The ops file is not the one this tally built. Nothing was added to the log.');
    const lines = t.days.filter(x => isObj(x) && isDay(x.day)).map(x => JSON.stringify({ v: 1, day: x.day, at: t.builtAt, final: x.final === true, run: id }))
      .concat((Array.isArray(t.alreadyFinal) ? t.alreadyFinal : []).filter(isDay).map(d => JSON.stringify({ v: 1, day: d, at: t.builtAt, final: true, run: id })));   // a day the page already holds as final stops being picked
    fs.mkdirSync(root() + '/log', { recursive: true });
    fs.appendFileSync(LOG_FILE(), lines.map(l => l + '\n').join(''));
    writeJson(dir + '/tally.json', Object.assign(t, { confirmed: true }));
    say({ run: id, appended: lines.length });
  } finally { release(); }
}

const isMain = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch (e) { return false; } })();
if (isMain) {
  const cmd = process.argv[2];
  try { ({ need, build, confirm }[cmd] || (() => die(64, 'usage: tally.mjs need|build|confirm --run <id> (see the top of this file)')))(); }
  catch (e) { console.error('tally.mjs ' + cmd + ' failed: ' + (e && e.message ? String(e.message).split('\n')[0].slice(0, 300) : 'unknown error')); process.exit(1); }
}
