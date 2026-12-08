#!/usr/bin/env node
// After a sweep's one db_write: did the page get exactly what sweep.mjs built?
// The app records every tool call in the session's transcript, so the ops that were really sent can be compared, value
// for value, with the run's out/ops.json. Reads only; changes nothing.
//
//   node check-write.mjs --run <id>
//   node check-write.mjs --ops <file of ops> --since <ISO time>     (any other prepared write)
import fs from 'node:fs';
import { toolRoot, pageSlug, recordsRoot } from './settings.mjs';

const NS = toolRoot();
const argv = process.argv.slice(2), opt = k => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : null; };
const id = opt('run'), other = opt('ops');
if (!other && (!id || !/^run-\d{8}T\d{6}$/.test(id))) { console.error('--run must look like run-20261205T181203 (or give --ops and --since)'); process.exit(64); }
const dir = (process.env.NS_SWEEP_LOG || NS + '/log') + '/runs/' + id;
const want = JSON.parse(fs.readFileSync(other || dir + '/out/ops.json', 'utf8'));
const since = other ? Date.parse(opt('since') || '') : Date.parse(JSON.parse(fs.readFileSync(dir + '/run.json', 'utf8')).start);
if (!isFinite(since) || !Array.isArray(want) || !want.length) { console.error('nothing to compare: the ops file or the start time is unusable'); process.exit(64); }
const label = other ? 'these ops' : 'runs/' + id;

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
let best = null;
for (const file of files) {
  const sent = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('db_write') && ![...sent.keys()].some(k => line.includes(k))) continue;
    let o = null; try { o = JSON.parse(line); } catch (e) { continue; }
    const at = Date.parse(o && o.timestamp || ''), c = o && o.message && o.message.content;
    if (!isFinite(at) || at < since || !Array.isArray(c)) continue;
    for (const b of c) {
      if (!b || typeof b !== 'object') continue;
      if (o.type === 'assistant' && b.type === 'tool_use' && /(?:^|__)db_write$/.test(String(b.name)) && b.input && String(b.input.slug).includes(SLUG) && Array.isArray(b.input.ops)
        && want.every(w => b.input.ops.some(x => x && x.path === w.path))) sent.set(String(b.id), { at, ops:b.input.ops, answer:null, refused:null });
      if (o.type === 'user' && b.type === 'tool_result' && sent.has(String(b.tool_use_id))) {
        const s = sent.get(String(b.tool_use_id));
        s.refused = !!b.is_error;
        s.answer = (Array.isArray(b.content) ? b.content.map(x => x && typeof x.text === 'string' ? x.text : '').join('') : String(b.content || '')).slice(0, 300);
      }
    }
  }
  for (const s of sent.values()) if (!best || s.at > best.at) best = s;
}
if (!best) { console.log(JSON.stringify({ run:id || null, found:false, note:'No db_write carrying ' + label + ' is on record since the start time.' }, null, 1)); process.exit(2); }
const diff = [];
if (best.ops.length !== want.length) diff.push('count: sent ' + best.ops.length + ', built ' + want.length);
want.forEach((w, i) => { const g = best.ops.find(x => x && x.path === w.path); if (!g) diff.push('missing: ' + w.path); else if (!same(g, w)) diff.push('differs: ' + w.path); });
best.ops.forEach(g => { if (!want.some(w => w.path === g.path)) diff.push('extra: ' + g.path); });
console.log(JSON.stringify({ run:id || null, found:true, sentAt:new Date(best.at).toISOString(), ops:best.ops.length, exact:diff.length === 0, diff, refused:best.refused, answer:best.answer }, null, 1));
process.exit(diff.length || best.refused !== false ? 1 : 0);
