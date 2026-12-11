#!/usr/bin/env node
// The run-status line (state/now), the mechanical part. The model copies the file this script writes into one db_write,
// unchanged. Contract: ../contracts/state-now.md. tally.mjs imports the shared helpers below.
//
//   node now.mjs start --run <id>             (the run must hold the lock; step "review", written after the read)
//   node now.mjs stop  --reason vpn [--run <id>]   (Bitbucket could not be reached; refuses while a younger lock is held)
//   node now.mjs end   --run <id> --stop filter|refused|error|budget|paused   (the night ended early: Now says stopped, and why)
//
// Each command writes two files in the run's out/ folder:
//   <name>.ops.json   the plain list of ops, the shape sweep.mjs writes: check-write.mjs --ops reads this one
//   <name>.call.json  { slug, idempotencyKey, ops }: the whole db_write call
// state/now is written with `set`: the contract says each write of a run replaces the document, and a merge would
// leave the last run's end, stop and writes behind.
//
// NS_ROOT moves the whole folder, NS_RECORDS_ROOT the session records, NS_NOW fixes the clock: for tests only.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NS, die, readJsonOr, writeJson, makeGate, lockHolder, readPageAnswers } from './lib.mjs';
import { pageSlug } from './settings.mjs';

export const root = () => process.env.NS_ROOT || NS;
export const runsDir = () => root() + '/log/runs';
export const RUN_ID = /^run-\d{8}T\d{6}$/;
const IST_MS = 330 * 60000, DAY_MS = 864e5;

export const say = v => console.log(JSON.stringify(v, null, 1));
export const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

// ---------- time: IST is UTC+05:30 all year, so a day is plain arithmetic ----------
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
export const isoMs = v => { if (typeof v !== 'string' || v.length > 40 || !TIME.test(v)) return null; const t = Date.parse(v); return Number.isFinite(t) ? t : null; };
export const nowMs = () => {
  const v = process.env.NS_NOW;
  if (v === undefined || v === '') return Date.now();
  const t = isoMs(v); if (t == null) die(64, 'NS_NOW must be an ISO time such as 2026-12-07T18:30:00Z');
  return t;
};
export const iso = ms => new Date(ms).toISOString();
export const dayOf = ms => new Date(ms + IST_MS).toISOString().slice(0, 10);   // the IST date of an instant
export const isDay = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
export const dayStart = day => Date.parse(day + 'T00:00:00Z') - IST_MS;       // the instant the IST day begins
export const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);

// ---------- arguments ----------
export const argvOf = () => process.argv.slice(3);
export const optOf = (argv, k) => { const i = argv.indexOf('--' + k); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null; };

// ---------- the run folder ----------
export function readRun(id) {
  if (typeof id !== 'string' || !RUN_ID.test(id)) die(64, '--run must look like run-20261205T181203');
  const dir = runsDir() + '/' + id, run = readJsonOr(dir + '/run.json', null);
  if (!isObj(run)) die(64, 'no such run: ' + id);
  const startMs = isoMs(run.start); if (startMs == null) die(64, 'that run has no usable start time');
  return { id, dir, run, startMs };
}
export const kindOf = run => (['night', 'sweep', 'session'].includes(run.kind) ? run.kind : null);

// ---------- config: read only, never written, never committed. The other keys are read through settings.mjs ----------
export function readConfig() {
  const c = readJsonOr(root() + '/config.json', null);
  const ok = isObj(c) && typeof c.authorId === 'string' && /^[A-Za-z0-9._@-]{1,80}$/.test(c.authorId.trim());
  return ok ? { authorId: c.authorId.trim(), repository: typeof c.repository === 'string' ? c.repository : '', releaseBranch: typeof c.releaseBranch === 'string' ? c.releaseBranch : '' } : null;
}

// ---------- the privacy filter, then the dirty check, over every text bound for the page ----------
export function gateFor(cfg) {
  let deny = []; try { deny = fs.readFileSync(root() + '/log/deny.txt', 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')); } catch (e) { /* optional */ }
  return makeGate((cfg ? [cfg.authorId] : []).concat(deny));
}
// every text bound for the page is cleaned first (a no-op for the fixed words and ids that are really there), then checked again
export function cleanDeep(gate, value) {
  if (typeof value === 'string') return gate.clean(value);
  if (Array.isArray(value)) return value.map(v => cleanDeep(gate, v));
  if (isObj(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleanDeep(gate, v)]));
  return value;
}
export function dirtyTexts(gate, value, out = []) {
  if (typeof value === 'string') gate.dirty(value).forEach(k => out.push(k));   // dirty() runs the replacing rules and names every kind it hit
  else if (Array.isArray(value)) value.forEach(v => dirtyTexts(gate, v, out));
  else if (isObj(value)) Object.values(value).forEach(v => dirtyTexts(gate, v, out));
  return out;
}

// ---------- the contract: C-now ----------
const STEPS = ['review', 'done', 'stopped'], STOPS = ['vpn', 'budget', 'paused', 'filter', 'refused', 'error'], WRITES = ['ok', 'refused', 'differs', 'none'];
export function validNow(d) {
  if (!isObj(d)) return false;
  const keys = new Set(['v', 'run', 'kind', 'start', 'step', 'stepAt', 'staleAfter', 'picks', 'held', 'stop', 'end', 'writes']);
  if (Object.keys(d).some(k => !keys.has(k))) return false;
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (d.v !== 1 || !RUN_ID.test(d.run) || !['night', 'sweep', 'session'].includes(d.kind) || isoMs(d.start) == null || !STEPS.includes(d.step) || isoMs(d.stepAt) == null) return false;
  if (!int(d.staleAfter, 1, 240) || !int(d.picks, 0, 12) || !int(d.held, 0, 50)) return false;
  if ('stop' in d && !STOPS.includes(d.stop)) return false;
  if ('end' in d && isoMs(d.end) == null) return false;
  if ('writes' in d) { if (!isObj(d.writes) || Object.keys(d.writes).some(k => k !== 'reviews' && k !== 'board') || Object.values(d.writes).some(x => !WRITES.includes(x))) return false; }
  return true;
}
const clampInt = (v, lo, hi) => (Number.isInteger(v) ? Math.max(lo, Math.min(hi, v)) : lo);
// picks and held come from the run's plan once it exists; before that nobody knows, and the stale time stays at 90
export function planFacts(dir) {
  const P = readJsonOr(dir + '/plan.json', null);
  if (!isObj(P) || !Array.isArray(P.picks)) return { picks: 0, held: 0, known: false };
  const held = isObj(P.asked) && Array.isArray(P.asked.list) ? P.asked.list.filter(a => isObj(a) && a.plan === 'held').length : 0;
  // a reload not yet decided will probably need a review place, so it counts as a pick (the settle pass may lay one out later)
  const reloads = isObj(P.asked) && Array.isArray(P.asked.list) ? Math.min(6, P.asked.list.filter(a => isObj(a) && a.plan === 'reload').length) : 0;
  return { picks: clampInt(P.picks.length + reloads, 0, 12), held: clampInt(held, 0, 50), known: true };
}
export const staleFor = f => (f.known && f.picks === 0 ? 20 : 90);

// ---------- reading what the page holds ----------
// A document the model db_got in this session: { state:'missing' } (it does not exist), { state:'read', version, data }, or { state:'unread' }.
export function readDoc(p, sinceMs, runId) {
  const r = readPageAnswers({ tool: 'db_get', path: p, sinceMs, runId });
  if (r.refused || !r.complete) return { state: 'unread', why: r.reason || 'no complete answer' };
  if (!r.docs.length) return { state: 'missing' };
  const d = r.docs[0];
  return Number.isInteger(d.version) && d.version >= 1 ? { state: 'read', version: d.version, data: d.data } : { state: 'unread', why: 'the answer carries no version' };
}

// ---------- writing the ops files ----------
// the idempotency key: the name and the hash of the ops as built. tally confirm hashes the file again and compares.
export const opsKey = (name, ops) => ('ns-' + name + '-' + crypto.createHash('sha256').update(JSON.stringify(ops)).digest('hex').slice(0, 32)).replace(/[^A-Za-z0-9_-]/g, '-');
export function writeOps(runDir, name, ops) {
  const slug = pageSlug();   // read first: a missing setting stops here, before any file is written
  fs.mkdirSync(runDir + '/out', { recursive: true });
  const key = opsKey(name, ops);
  const opsFile = runDir + '/out/' + name + '.ops.json', callFile = runDir + '/out/' + name + '.call.json';
  writeJson(opsFile, ops);
  writeJson(callFile, { slug, idempotencyKey: key, ops });
  return { opsFile, callFile, idempotencyKey: key, bytes: fs.statSync(opsFile).size };
}
export const setOp = (p, data, version) => Object.assign({ op: 'set', path: p }, version ? { ifVersion: version } : {}, { data });

// ---------- what check-write says about the reviews write of this run (tally.mjs and `end` both use it) ----------
const CHECK = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-write.mjs');
export function reviewsWrite(id) {
  const r = spawnSync(process.execPath, [CHECK, '--run', id], { encoding: 'utf8', timeout: 60000, env: Object.assign({}, process.env, { NS_SWEEP_LOG: root() + '/log' }) });
  let o = null; try { o = JSON.parse(r.stdout); } catch (e) { o = null; }
  if (!isObj(o)) return fs.existsSync(runsDir() + '/' + id + '/out/ops.json') ? undefined : 'none';   // the checker could not say; no ops file means nothing was to be written
  // a run whose write went out in parts: the checker answers with one row per part, not with one found/refused of its own
  if (Array.isArray(o.parts)) {
    if (!o.parts.some(p => isObj(p) && p.found === true)) return 'none';
    if (o.parts.some(p => isObj(p) && p.refused === true)) return 'refused';
    return o.exact === true ? 'ok' : 'differs';
  }
  if (o.found !== true) return 'none';
  if (o.refused === true) return 'refused';
  if (o.exact !== true) return 'differs';
  return o.refused === false ? 'ok' : 'none';
}

// the lock directory of the sweep: a write younger than three hours belongs to a run that may still be going
export const LOCK_MS = 3 * 3.6e6;

// ---------- commands ----------
function start() {
  const argv = argvOf(), { id, dir, run, startMs } = readRun(optOf(argv, 'run'));
  const h = lockHolder();
  if (!h || h.run !== id) die(3, 'STOP. This run does not hold the lock. Write nothing to the page and end.');
  const kind = kindOf(run); if (!kind) die(2, 'NOT BUILT. The run has no kind.');
  const cur = readDoc('state/now', startMs, id);
  if (cur.state === 'unread') die(2, 'NOT BUILT. No db_get answer for state/now is on record since this run started (' + cur.why + '). Call db_get state/now, then run this again.');
  const f = planFacts(dir), now = nowMs();
  const doc = { v: 1, run: id, kind, start: run.start, step: 'review', stepAt: iso(now), staleAfter: staleFor(f), picks: f.picks, held: f.held };
  finish('now-start', id, dir, doc, cur, { planKnown: f.known });
}
function stop() {
  const argv = argvOf(), reason = optOf(argv, 'reason');
  if (reason !== 'vpn') die(64, '--reason must be vpn');
  const h = lockHolder();
  if (h && h.ageMs < LOCK_MS) die(3, 'STOP. A sweep lock is held (' + Math.round(h.ageMs / 60000) + ' minutes old). Write nothing to the page and end.');
  let id = optOf(argv, 'run');
  if (!id) {   // the newest run folder, when it is the one that could not reach Bitbucket a moment ago
    let names = []; try { names = fs.readdirSync(runsDir()).filter(n => RUN_ID.test(n)).sort(); } catch (e) { names = []; }
    id = names[names.length - 1] || null;
    if (!id) die(2, 'NOT BUILT. There is no run folder to stop.');
  }
  const { dir, run, startMs } = readRun(id);
  if (run.reach !== false) die(2, 'NOT BUILT. That run did not stop for the VPN.');
  const now = nowMs();
  if (!optOf(argv, 'run') && now - startMs > 10 * 60000) die(2, 'NOT BUILT. The newest run is not a stop from the last ten minutes.');
  const kind = kindOf(run); if (!kind) die(2, 'NOT BUILT. The run has no kind.');
  const cur = readDoc('state/now', startMs, id);
  if (cur.state === 'unread') die(2, 'NOT BUILT. No db_get answer for state/now is on record since this run started (' + cur.why + '). Call db_get state/now, then run this again.');
  const doc = { v: 1, run: id, kind, start: run.start, step: 'stopped', stepAt: iso(now), staleAfter: 20, picks: 0, held: 0, stop: 'vpn', end: iso(now) };
  finish('now-stop', id, dir, doc, cur, {});
}
// The night ended early (a NOT BUILT or a refused write): Now says stopped and why, instead of staying at "review"; the run folder
// keeps the reason in stop.json, so the day record counts the run as stopped too.
function end() {
  const argv = argvOf(), { id, dir, run, startMs } = readRun(optOf(argv, 'run')), stop = optOf(argv, 'stop');
  if (!['budget', 'paused', 'filter', 'refused', 'error'].includes(stop)) die(64, '--stop must be one of budget, paused, filter, refused, error');
  const h = lockHolder();
  if (!h || h.run !== id) die(3, 'STOP. This run does not hold the lock. Write nothing to the page and end.');
  const kind = kindOf(run); if (!kind) die(2, 'NOT BUILT. The run has no kind.');
  const cur = readDoc('state/now', startMs, id);
  if (cur.state === 'unread') die(2, 'NOT BUILT. No db_get answer for state/now is on record since this run started (' + cur.why + '). Call db_get state/now, then run this again.');
  if (cur.state === 'read' && isObj(cur.data) && RUN_ID.test(String(cur.data.run)) && cur.data.run > id) die(2, 'NOT BUILT. A newer run owns state/now.');
  const f = planFacts(dir), now = nowMs(), reviews = reviewsWrite(id);   // the reviews write may already have gone out (the 7b path): say so
  const doc = { v: 1, run: id, kind, start: run.start, step: 'stopped', stepAt: iso(now), staleAfter: staleFor(f), picks: f.picks, held: f.held, stop, end: iso(now) };
  if (reviews) doc.writes = { reviews };
  finish('now-end', id, dir, doc, cur, {});
  writeJson(dir + '/stop.json', { stop, at: iso(now) });   // the day record reads the reason from here
}
// check, filter, write and tell the model what to do with the file
export function finish(name, id, dir, rawDoc, cur, extra) {
  const cfg = readConfig(), gate = gateFor(cfg), doc = cleanDeep(gate, rawDoc);
  if (!validNow(doc)) die(2, 'NOT BUILT. The state/now document does not meet its contract.');
  const left = dirtyTexts(gate, doc);
  if (left.length) die(2, 'NOT BUILT. The privacy filter still finds: ' + [...new Set(left)].join(', ') + '. Write nothing to the page.');
  const ops = [setOp('state/now', doc, cur.state === 'read' ? cur.version : null)];
  const w = writeOps(dir, name, ops);
  say(Object.assign({ run: id, opsFile: w.opsFile, callFile: w.callFile, idempotencyKey: w.idempotencyKey, ops: ops.length, bytes: w.bytes, since: iso(nowMs()), step: doc.step,
    versionUsed: cur.state === 'read' ? cur.version : null },
    extra, { next: 'One db_write call with the slug and exactly the ops in opsFile (callFile holds the whole call). Then: node check-write.mjs --ops <opsFile> --since <since>' }));
}

const isMain = process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch (e) { return false; } })();
if (isMain) {
  const cmd = process.argv[2];
  try { ({ start, stop, end }[cmd] || (() => die(64, 'usage: now.mjs start --run <id> | stop --reason vpn | end --run <id> --stop <reason>')))(); }
  catch (e) { console.error('now.mjs ' + cmd + ' failed: ' + (e && e.message ? String(e.message).split('\n')[0].slice(0, 300) : 'unknown error')); process.exit(1); }
}
