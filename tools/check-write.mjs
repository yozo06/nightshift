#!/usr/bin/env node
// After a sweep's db_write calls: did the page get exactly what sweep.mjs built?
// The app records every tool call in the session's transcript, so the ops that were really sent can be compared, value
// for value, with what the run built. A run's write goes out in parts (out/parts/01.json, 02.json, ...), one db_write each;
// a run folder from before that has only out/ops.json and is checked as one write. Reads only; changes nothing.
// The newest call that carries a part is the one judged. A part is sent once (the database refuses a second write of a document that exists, so a
// part that is on the page is checked again, not sent again): a refused resend of a part that already landed reads as refused, and the run as not
// exact. That is the cautious answer (the run goes on with --written no and the next run asks the page), never a false "exact".
//
//   node check-write.mjs --run <id> --part <n>   (one part: the last db_write that carries all of that part's paths; the last part is not exact when an earlier part was sent after it)
//   node check-write.mjs --run <id>              (a run with parts: every part in order, one summary; a run without: out/ops.json as one write)
//   node check-write.mjs --ops <file of ops> --since <ISO time>     (any other prepared write)
import fs from 'node:fs';
import { toolRoot, pageSlug, recordsRoot } from './settings.mjs';

const NS = toolRoot();
const argv = process.argv.slice(2), opt = k => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : null; };
const id = opt('run'), other = opt('ops'), partOpt = opt('part');
if (!other && (!id || !/^run-\d{8}T\d{6}$/.test(id))) { console.error('--run must look like run-20261205T181203 (or give --ops and --since)'); process.exit(64); }
if (partOpt !== null && (partOpt === undefined || partOpt.startsWith('--'))) { console.error('--part needs a number'); process.exit(64); }
if (other && partOpt !== null) { console.error('--part goes with --run, not with --ops'); process.exit(64); }
const dir = (process.env.NS_SWEEP_LOG || NS + '/log') + '/runs/' + id;
// the parts of this run's write (a run from before parts has none), in sending order: [{ n, ops }]
const partsDir = dir + '/out/parts', parts = [];
if (!other) {
  let names = []; try { names = fs.readdirSync(partsDir).filter(f => /^\d{2}\.json$/.test(f)).sort(); } catch (e) { names = []; }
  for (const f of names) { let ops = null; try { ops = JSON.parse(fs.readFileSync(partsDir + '/' + f, 'utf8')); } catch (e) { ops = null; } if (!Array.isArray(ops) || !ops.length) { console.error('nothing to compare: part ' + f + ' is unusable'); process.exit(64); } parts.push({ n:+f.slice(0, 2), ops }); }
}
let partN = null;
if (partOpt !== null) {
  partN = /^\d{1,2}$/.test(partOpt) ? +partOpt : 0;
  if (!parts.some(x => x.n === partN)) { console.error('--part ' + partOpt + ': this run has no such part' + (parts.length ? ' (it has 1 to ' + parts.length + ')' : ' (it was built before the write went out in parts)')); process.exit(64); }
}
const whole = partN === null && !parts.length;   // the old way: the one file of the whole write
const want = whole ? JSON.parse(fs.readFileSync(other || dir + '/out/ops.json', 'utf8')) : null;
const since = other ? Date.parse(opt('since') || '') : Date.parse(JSON.parse(fs.readFileSync(dir + '/run.json', 'utf8')).start);
if (!isFinite(since) || (whole && (!Array.isArray(want) || !want.length))) { console.error('nothing to compare: the ops file or the start time is unusable'); process.exit(64); }

// the same order of keys must not matter, the values must
const norm = v => Array.isArray(v) ? v.map(norm) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, norm(v[k])])) : v;
const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));

const SLUG = pageSlug(), root = recordsRoot(), files = [];
// a session's own record, and the records of the agents it started (kept in folders beside it)
(function walk(d, depth) {
  let list = []; try { list = fs.readdirSync(d, { withFileTypes:true }); } catch (e) { return; }
  for (const f of list) {
    const full = d + '/' + f.name;
    if (f.isDirectory()) { if (depth < 6 && f.name !== 'tool-results') walk(full, depth + 1); continue; }
    if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
    let info = null; try { info = fs.statSync(full); } catch (e) { continue; }
    if (info.mtimeMs >= since && info.size < 400e6) files.push(full);
  }
})(root, 0);
// every db_write call to the page since the start, with the page's answer to it
const calls = [];
for (const file of files) {
  const sent = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('db_write') && ![...sent.keys()].some(k => line.includes(k))) continue;
    let o = null; try { o = JSON.parse(line); } catch (e) { continue; }
    const at = Date.parse(o && o.timestamp || ''), c = o && o.message && o.message.content;
    if (!isFinite(at) || at < since || !Array.isArray(c)) continue;
    for (const b of c) {
      if (!b || typeof b !== 'object') continue;
      if (o.type === 'assistant' && b.type === 'tool_use' && /(?:^|__)db_write$/.test(String(b.name)) && b.input && String(b.input.slug).includes(SLUG) && Array.isArray(b.input.ops))
        sent.set(String(b.id), { at, ops:b.input.ops, answer:null, refused:null });
      if (o.type === 'user' && b.type === 'tool_result' && sent.has(String(b.tool_use_id))) {
        const s = sent.get(String(b.tool_use_id));
        s.refused = !!b.is_error;
        s.answer = (Array.isArray(b.content) ? b.content.map(x => x && typeof x.text === 'string' ? x.text : '').join('') : String(b.content || '')).slice(0, 300);
      }
    }
  }
  calls.push(...sent.values());
}
// the newest call that carries every path of `ops`, compared with `ops`: { found:false } or { found:true, at, count, diff, refused, answer }
function judge(ops) {
  let best = null;
  for (const s of calls) if (ops.every(w => s.ops.some(x => x && x.path === w.path)) && (!best || s.at > best.at)) best = s;
  if (!best) return { found:false };
  const diff = [];
  if (best.ops.length !== ops.length) diff.push('count: sent ' + best.ops.length + ', built ' + ops.length);
  ops.forEach(w => { const g = best.ops.find(x => x && x.path === w.path); if (!g) diff.push('missing: ' + w.path); else if (!same(g, w)) diff.push('differs: ' + w.path); });
  best.ops.forEach(g => { if (!ops.some(w => w.path === g.path)) diff.push('extra: ' + g.path); });
  return { found:true, at:best.at, count:best.ops.length, diff, refused:best.refused, answer:best.answer };
}
// the last part must not go before an earlier part: runs/<id> means every part before it went through, so a last part whose newest call is
// older than the newest call of an earlier part is not exact (an earlier part that was never sent shows as not found in its own row)
function judgePart(n) {
  const j = judge(parts.find(x => x.n === n).ops);
  if (j.found && n === parts[parts.length - 1].n) for (const x of parts) if (x.n < n) { const e = judge(x.ops); if (e.found && e.at > j.at) j.diff.push('order: sent before part ' + x.n); }
  return j;
}
const label = other ? 'these ops' : 'runs/' + id;
// the answer for one write (the whole of an older run, a prepared file, or one part), judged by judge() or judgePart()
function single(j, extra) {
  if (!j.found) { console.log(JSON.stringify(Object.assign({ run:id || null, found:false, note:'No db_write carrying ' + (partN !== null ? 'part ' + partN + ' of ' : '') + label + ' is on record since the start time.' }, extra), null, 1)); process.exit(2); }
  console.log(JSON.stringify(Object.assign({ run:id || null, found:true, sentAt:new Date(j.at).toISOString(), ops:j.count, exact:j.diff.length === 0, diff:j.diff, refused:j.refused, answer:j.answer }, extra), null, 1));
  process.exit(j.diff.length || j.refused !== false ? 1 : 0);
}
if (partN !== null) single(judgePart(partN), { part:partN });
else if (whole) single(judge(want), {});
else {
  // a run with parts, no part named: every part in order, and one answer. Exact only when each part was found, exact and not refused.
  const rows = parts.map(x => { const j = judgePart(x.n); return { n:x.n, found:j.found, exact:j.found && j.diff.length === 0, refused:j.found ? j.refused : null }; });
  const exact = rows.every(r => r.found && r.exact && r.refused === false);
  console.log(JSON.stringify({ run:id, parts:rows, exact }, null, 1));
  process.exit(exact ? 0 : rows.some(r => !r.found) ? 2 : 1);
}
