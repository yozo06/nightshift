// Tests for the page-answer reader (readPageAnswers) and lockHolder in tools/lib.mjs, and for the shared fixtures.
//   node --test tests/mac/reader.test.mjs
// Synthetic session records and a throwaway root only: NS_ROOT and NS_RECORDS_ROOT point at folders this test makes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), FIX = HERE + '/fixtures/';
const TMP = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ns-reader-'));
process.env.NS_ROOT = TMP + '/ns';
process.env.NS_RECORDS_ROOT = TMP + '/records';
fs.mkdirSync(process.env.NS_ROOT + '/log', { recursive:true });
fs.copyFileSync(FIX + 'config.test.json', process.env.NS_ROOT + '/config.json');   // the test's own settings file
const LIB = process.env.NS_TEST_LIB || HERE + '/../../tools/lib.mjs';   // NS_TEST_LIB: a deliberately broken copy, to prove the tests can fail
const { readPageAnswers, lockHolder } = await import(LIB);

const SLUG = JSON.parse(fs.readFileSync(FIX + 'config.test.json', 'utf8')).pageSlug;
const T0 = Date.parse('2026-12-07T17:00:00.000Z'), iso = ms => new Date(ms).toISOString();
const ans = f => fs.readFileSync(FIX + f, 'utf8');
let n = 0, ids = 0;
const nextId = () => 'toolu_' + (++ids);
// one record line each for a tool call and its result
const call = (name, input, at, id) => JSON.stringify({ type:'assistant', timestamp:iso(at), message:{ content:[{ type:'tool_use', id, name:'mcp__claude-artifacts__' + name, input:Object.assign({ slug:SLUG }, input) }] } });
const result = (id, text, at, isError) => JSON.stringify({ type:'user', timestamp:iso(at), message:{ content:[{ type:'tool_result', tool_use_id:id, is_error:!!isError, content:[{ type:'text', text }] }] } });
// a fresh records folder per test; lines = [[tool, input, answerText, atMs, opts]]
function record(entries) {
  const dir = process.env.NS_RECORDS_ROOT + '/proj-' + (++n);
  fs.mkdirSync(dir, { recursive:true });
  const lines = [];
  for (const [name, input, text, at, o] of entries) {
    const id = nextId();
    lines.push(call(name, input, at, id));
    if (text !== null) lines.push(result(id, text, at + 1000, o && o.isError));
  }
  fs.writeFileSync(dir + '/session.jsonl', lines.join('\n') + '\n');
  return dir;
}
const cleanup = () => fs.rmSync(process.env.NS_RECORDS_ROOT, { recursive:true, force:true });
const run = (opts, entries) => { cleanup(); if (entries) record(entries); return readPageAnswers(Object.assign({ sinceMs:T0 }, opts)); };

test('a single document: db_get gives its data and version', () => {
  const r = run({ tool:'db_get', path:'state/now' }, [['db_get', { path:'state/now' }, ans('answer-get.txt'), T0 + 5000]]);
  assert.equal(r.complete, true);
  assert.equal(r.docs.length, 1);
  assert.equal(r.docs[0].id, 'state/now');
  assert.equal(r.docs[0].version, 7);
  assert.deepEqual(r.docs[0].data, JSON.parse(fs.readFileSync(FIX + 'now-normal.json', 'utf8')));
});

test('a document that does not exist is an empty, complete answer', () => {
  const r = run({ tool:'db_get', path:'days/2026-12-07' }, [['db_get', { path:'days/2026-12-07' }, ans('answer-get-missing.txt'), T0 + 5000]]);
  assert.deepEqual(r, { docs:[], complete:true });
});

test('an empty collection: { docs:[], nextCursor:"" } is complete with no documents', () => {
  const r = run({ tool:'db_list', collection:'requests' }, [['db_list', { collection:'requests' }, ans('answer-list-empty.txt'), T0 + 5000]]);
  assert.deepEqual(r, { docs:[], complete:true });
});

test('one page of a list: documents with their ids, data and versions', () => {
  const p1 = ans('answer-list-page1.txt').replace('"nextCursor":"cur-2"', '"nextCursor":""');
  const r = run({ tool:'db_list', collection:'marks' }, [['db_list', { collection:'marks' }, p1, T0 + 5000]]);
  assert.equal(r.complete, true);
  assert.deepEqual(r.docs.map(d => [d.id, d.version]), [['pr-101', 3], ['pr-102', 1]]);
  assert.equal(r.docs[1].data.spots[0].id, 's1');
});

test('a two-page list is joined, in order', () => {
  const r = run({ tool:'db_list', collection:'marks' }, [
    ['db_list', { collection:'marks', limit:2 }, ans('answer-list-page1.txt'), T0 + 5000],
    ['db_list', { collection:'marks', limit:2, cursor:'cur-2' }, ans('answer-list-page2.txt'), T0 + 6000]]);
  assert.equal(r.complete, true);
  assert.deepEqual(r.docs.map(d => d.id), ['pr-101', 'pr-102', 'pr-103']);
});

test('a missing second page: the first page is kept and complete is false', () => {
  const r = run({ tool:'db_list', collection:'marks' }, [['db_list', { collection:'marks' }, ans('answer-list-page1.txt'), T0 + 5000]]);
  assert.equal(r.complete, false);
  assert.deepEqual(r.docs.map(d => d.id), ['pr-101', 'pr-102']);
  // a second call that was made but never answered is also a missing page
  const r2 = run({ tool:'db_list', collection:'marks' }, [
    ['db_list', { collection:'marks' }, ans('answer-list-page1.txt'), T0 + 5000], ['db_list', { collection:'marks', cursor:'cur-2' }, null, T0 + 6000]]);
  assert.equal(r2.complete, false);
});

test('a page asked with some other cursor does not complete the list', () => {
  const r = run({ tool:'db_list', collection:'marks' }, [
    ['db_list', { collection:'marks' }, ans('answer-list-page1.txt'), T0 + 5000], ['db_list', { collection:'marks', cursor:'other' }, ans('answer-list-page2.txt'), T0 + 6000]]);
  assert.equal(r.complete, false);
});

test('free-text collections are refused by name, even when an answer is on record', () => {
  for (const name of ['notes', 'questions', 'chats', 'replies', 'changes', 'Notes', ' chats ', '/replies']) {
    const r = run({ tool:'db_list', collection:name }, [['db_list', { collection:name }, ans('answer-list-page2.txt'), T0 + 5000]]);
    assert.equal(r.refused, true, name);
    assert.deepEqual(r.docs, [], name);
    assert.equal(r.complete, false, name);
  }
  for (const p of ['notes/abc', 'Questions/q1', 'chats/x/y']) {
    const r = run({ tool:'db_get', path:p }, [['db_get', { path:p }, ans('answer-get.txt'), T0 + 5000]]);
    assert.equal(r.refused, true, p);
    assert.deepEqual(r.docs, [], p);
  }
});

test('names that are not plain names are refused, not searched', () => {
  // Any letter outside plain ASCII is refused by the same one rule: a Cyrillic letter and an accented letter cover it.
  for (const c of ['', 'marks/..', 'a b', 'notes-\u0430', 'not\u00e9s', '../notes', 'marks;x']) {
    const r = run({ tool:'db_list', collection:c }, []);
    assert.deepEqual(r.docs, [], c); assert.equal(r.complete, false, c);
  }
});

test('an answer before sinceMs is ignored; a later one is used', () => {
  const old = [['db_get', { path:'state/now' }, ans('answer-get.txt'), T0 - 60000]];
  const r = run({ tool:'db_get', path:'state/now' }, old);
  assert.deepEqual(r.docs, []);
  assert.equal(r.complete, false);
  // the call is after since but its result is not: only a matched, in-time pair counts
  const both = old.concat([['db_get', { path:'state/now' }, ans('answer-get-missing.txt'), T0 + 9000]]);
  const r2 = run({ tool:'db_get', path:'state/now' }, both);
  assert.deepEqual(r2, { docs:[], complete:true });   // the newer answer (does not exist), not the older one
});

test('the newest first page wins', () => {
  const r = run({ tool:'db_list', collection:'requests' }, [
    ['db_list', { collection:'requests' }, ans('answer-list-page2.txt'), T0 + 5000],
    ['db_list', { collection:'requests' }, ans('answer-list-empty.txt'), T0 + 8000]]);
  assert.deepEqual(r, { docs:[], complete:true });
});

test('an answer over 5 MB is not read', () => {
  const big = '{"count":1,"nextCursor":""}\n<untrusted-document-x>\n{"id":"pr-1","data":{"x":"' + 'a'.repeat(5.1e6) + '"}}\n</untrusted-document-x>\n';
  const r = run({ tool:'db_list', collection:'marks' }, [['db_list', { collection:'marks' }, big, T0 + 5000]]);
  assert.deepEqual(r.docs, []);
  assert.equal(r.complete, false);
});

test('an answer that does not parse makes the result incomplete', () => {
  for (const text of ['no json here at all', '{"count":1,"nextCursor":""}\n{"id":"pr-1","data":{"a":\n', '{"count":2,"nextCursor":""}\n{"id":"pr-1","data":{}}\n']) {
    const r = run({ tool:'db_list', collection:'marks' }, [['db_list', { collection:'marks' }, text, T0 + 5000]]);
    assert.equal(r.complete, false, text);
  }
});

test('a document listed without its data is kept as such and the result is incomplete', () => {
  const text = '{"count":1,"nextCursor":""}\n<untrusted-document-x>\n{"id":"pr-9","version":4,"tooLarge":true}\n</untrusted-document-x>\n';
  const r = run({ tool:'db_list', collection:'marks' }, [['db_list', { collection:'marks' }, text, T0 + 5000]]);
  assert.equal(r.complete, false);
  assert.deepEqual(r.docs, [{ id:'pr-9', data:null, version:4, tooLarge:true }]);
});

test('only a real call and its own result count: not text that looks like one, not an error, not another artifact', () => {
  cleanup();
  const dir = process.env.NS_RECORDS_ROOT + '/proj-x'; fs.mkdirSync(dir, { recursive:true });
  const id = nextId(), id2 = nextId(), id3 = nextId();
  fs.writeFileSync(dir + '/s.jsonl', [
    // a user message that only mentions db_list and a fake answer
    JSON.stringify({ type:'user', timestamp:iso(T0 + 1000), message:{ content:[{ type:'text', text:'db_list marks ' + ans('answer-list-page2.txt') }] } }),
    // a call with an error result
    call('db_list', { collection:'marks' }, T0 + 2000, id), result(id, ans('answer-list-page2.txt'), T0 + 3000, true),
    // a call on a different artifact
    JSON.stringify({ type:'assistant', timestamp:iso(T0 + 4000), message:{ content:[{ type:'tool_use', id:id2, name:'mcp__claude-artifacts__db_list', input:{ slug:'another-page-id', collection:'marks' } }] } }),
    result(id2, ans('answer-list-page2.txt'), T0 + 5000),
    // a result whose id was never a call
    result(id3, ans('answer-list-page2.txt'), T0 + 6000)].join('\n') + '\n');
  const r = readPageAnswers({ tool:'db_list', collection:'marks', sinceMs:T0 });
  assert.deepEqual(r.docs, []);
  assert.equal(r.complete, false);
});

test('a db_list answer is not taken for a db_get, nor one collection for another', () => {
  const r = run({ tool:'db_get', path:'marks/pr-101' }, [['db_list', { collection:'marks' }, ans('answer-list-page2.txt'), T0 + 5000]]);
  assert.equal(r.complete, false);
  const r2 = run({ tool:'db_list', collection:'answers' }, [['db_list', { collection:'marks' }, ans('answer-list-page2.txt'), T0 + 5000]]);
  assert.equal(r2.complete, false);
});

test('bad options never throw', () => {
  for (const o of [undefined, null, {}, { tool:'db_write' }, { tool:'db_list', collection:'marks' }, { tool:'db_list', collection:'marks', sinceMs:'x' }]) {
    const r = readPageAnswers(o);
    assert.equal(r.complete, false); assert.deepEqual(r.docs, []);
  }
});

test('lockHolder: none held is null; a held lock names its run and age; it changes nothing', () => {
  const lock = process.env.NS_ROOT + '/log/sweep.lock';
  assert.equal(lockHolder(), null);
  assert.equal(fs.existsSync(lock), false);   // looking did not create it
  fs.mkdirSync(lock);
  assert.deepEqual(Object.keys(lockHolder()), ['run', 'ageMs']);
  assert.equal(lockHolder().run, null);       // held, but nobody has written the owner yet
  fs.writeFileSync(lock + '/run', 'run-20261207T223015');
  const old = new Date(Date.now() - 2 * 3.6e6); fs.utimesSync(lock, old, old);
  const h = lockHolder();
  assert.equal(h.run, 'run-20261207T223015');
  assert.ok(h.ageMs >= 2 * 3.6e6 - 1000 && h.ageMs < 2 * 3.6e6 + 60000, String(h.ageMs));
  assert.ok(Math.abs(fs.statSync(lock).mtimeMs - old.getTime()) < 1, 'not touched');   // the file system keeps fractions of a millisecond: compare to the millisecond
  assert.deepEqual(fs.readdirSync(lock), ['run']);
  fs.writeFileSync(lock + '/run', 'not a run id');
  assert.equal(lockHolder().run, null);
  fs.rmSync(lock, { recursive:true });
  assert.equal(lockHolder(), null);
});

// ---------- the shared fixtures are valid under the contracts ----------
// counts of things go to a million; spend numbers (tokens, minutes) to ten billion
const capped = max => v => v === null || (Number.isInteger(v) && v >= 0 && v <= max), isCount = capped(1e6), isSpend = capped(1e10);
const isIso = v => typeof v === 'string' && v.length <= 40 && isFinite(Date.parse(v));
const FAM = ['opus', 'sonnet', 'haiku', 'other'], MISSING = ['merged', 'marks', 'answers', 'claims', 'flags', 'requests', 'settings', 'runs', 'usage'];
function nowErrors(d) {
  const e = [], keys = ['v', 'run', 'kind', 'start', 'step', 'stepAt', 'staleAfter', 'picks', 'held', 'stop', 'end', 'writes'];
  if (Object.keys(d).some(k => !keys.includes(k))) e.push('extra key');
  if (d.v !== 1) e.push('v');
  if (!/^run-\d{8}T\d{6}$/.test(d.run)) e.push('run');
  if (!['night', 'sweep', 'session'].includes(d.kind)) e.push('kind');
  if (!isIso(d.start) || !isIso(d.stepAt) || ('end' in d && !isIso(d.end))) e.push('times');
  if (!['review', 'done', 'stopped'].includes(d.step)) e.push('step');
  if (!Number.isInteger(d.staleAfter) || d.staleAfter < 1 || d.staleAfter > 240) e.push('staleAfter');
  if (!Number.isInteger(d.picks) || d.picks < 0 || d.picks > 12) e.push('picks');
  if (!Number.isInteger(d.held) || d.held < 0 || d.held > 50) e.push('held');
  if ('stop' in d && !['vpn', 'budget', 'paused', 'filter', 'refused', 'error'].includes(d.stop)) e.push('stop');
  for (const [k, v] of Object.entries(d.writes || {})) if (!['reviews', 'board'].includes(k) || !['ok', 'refused', 'differs', 'none'].includes(v)) e.push('writes');
  return e;
}
function dayErrors(d) {
  const e = [], fam = o => o && typeof o === 'object' && Object.keys(o).sort().join() === 'haiku,opus,other,sonnet' && FAM.every(k => isSpend(o[k]));
  if (d.v !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(d.day) || !isIso(d.at) || typeof d.final !== 'boolean') e.push('head');
  if (!Array.isArray(d.missing) || d.missing.length > 10 || !d.missing.every(m => MISSING.includes(m))) e.push('missing');
  for (const [g, ks] of [['work', ['merged', 'sent', 'decided', 'used', 'shipped']], ['deputy', ['drafted', 'redo', 'failed', 'facts']], ['you', ['walked', 'presses']]])
    if (!d[g] || Object.keys(d[g]).sort().join() !== ks.slice().sort().join() || !ks.every(k => isCount(d[g][k]))) e.push(g);
  if (d.work.shipped !== null || d.deputy.facts !== null || d.unlinked !== null || !Array.isArray(d.shipped) || d.shipped.length) e.push('R1 nulls');
  const s = d.spend;
  if (!s || !['runs', 'stopped'].every(k => isCount(s[k])) || !['minutes', 'mainOut'].every(k => isSpend(s[k])) || !['agents', 'in', 'out', 'cacheRead', 'cacheWrite'].every(k => fam(s[k]))) e.push('spend');
  if (!Array.isArray(d.runs) || d.runs.length > 8) e.push('runs');
  else for (const r of d.runs) if (!/^run-\d{8}T\d{6}$/.test(r.id) || !isIso(r.start) || ('end' in r && !isIso(r.end)) || typeof r.ok !== 'boolean' || !isCount(r.picks) || !isCount(r.reviewed)) e.push('run entry');
  if (Buffer.byteLength(JSON.stringify(d)) > 4096) e.push('over 4 KB');
  return e;
}
test('a call made with asLevel (a lower role) is not an answer: it may say a document is missing when it is not', () => {
  const lower = ans('answer-get-missing.txt');
  const r = run({ tool:'db_get', path:'state/now' }, [['db_get', { path:'state/now' }, ans('answer-get.txt'), T0 + 5000], ['db_get', { path:'state/now', asLevel:'viewer' }, lower, T0 + 9000]]);
  assert.equal(r.complete, true); assert.equal(r.docs.length, 1, 'the newer, lower-role answer is skipped'); assert.equal(r.docs[0].version, 7);
  const only = run({ tool:'db_get', path:'state/now' }, [['db_get', { path:'state/now', asLevel:'viewer' }, lower, T0 + 9000]]);
  assert.equal(only.complete, false);
  const lst = run({ tool:'db_list', collection:'requests' }, [['db_list', { collection:'requests', asLevel:'viewer' }, ans('answer-list-empty.txt'), T0 + 9000]]);
  assert.equal(lst.complete, false);
});

test('with a run id, the record that names the run is read; another session\'s newer answer is not used', () => {
  const RUN = 'run-20261207T170000';
  cleanup();
  const own = record([['db_get', { path:'state/now' }, ans('answer-get.txt'), T0 + 5000]]);
  fs.appendFileSync(own + '/session.jsonl', JSON.stringify({ type:'user', timestamp:iso(T0 + 1000), message:{ content:[{ type:'text', text:'started ' + RUN }] } }) + '\n');
  record([['db_get', { path:'state/now' }, ans('answer-get-missing.txt'), T0 + 9000]]);
  const r = readPageAnswers({ tool:'db_get', path:'state/now', sinceMs:T0, runId:RUN });
  assert.equal(r.docs.length, 1); assert.equal(r.docs[0].version, 7);
  const any = readPageAnswers({ tool:'db_get', path:'state/now', sinceMs:T0 });
  assert.equal(any.docs.length, 0, 'without a run id the newest answer from any record wins, as before');
  const unnamed = readPageAnswers({ tool:'db_get', path:'state/now', sinceMs:T0, runId:'run-20261207T230000' });
  assert.equal(unnamed.docs.length, 0, 'no record names this run (a VPN stop prints no id): every record is read');
});

const fixture = f => JSON.parse(fs.readFileSync(FIX + f, 'utf8'));
test('the now-*.json fixtures are valid under the C-now contract', () => {
  const files = fs.readdirSync(FIX).filter(f => /^now-.*\.json$/.test(f));
  assert.ok(files.length >= 3);
  for (const f of files) assert.deepEqual(nowErrors(fixture(f)), [], f);
});
test('the days-*.json fixtures are valid under the C-day contract: normal, nulls and caps', () => {
  const files = fs.readdirSync(FIX).filter(f => /^days-.*\.json$/.test(f));
  for (const need of ['days-normal.json', 'days-nulls.json', 'days-caps.json']) assert.ok(files.includes(need), need);
  for (const f of files) assert.deepEqual(dayErrors(fixture(f)), [], f);
  const nulls = fixture('days-nulls.json'), caps = fixture('days-caps.json');
  assert.ok(nulls.work.merged === null && nulls.spend.out.opus === null);
  assert.ok(caps.runs.length === 8 && caps.work.merged === 1e6 && caps.missing.length === MISSING.length);
});
test('the validators themselves reject bad documents', () => {
  assert.ok(nowErrors(Object.assign({}, fixture('now-normal.json'), { staleAfter:241 })).length);
  assert.ok(nowErrors(Object.assign({}, fixture('now-normal.json'), { picks:'4' })).length);
  assert.ok(dayErrors(Object.assign({}, fixture('days-normal.json'), { work:{ merged:'3', sent:1, decided:1, used:1, shipped:null } })).length);
  const fat = fixture('days-caps.json'); fat.runs = Array.from({ length:9 }, () => fat.runs[0]);
  assert.ok(dayErrors(fat).length);
});
test('the example block in each contract file is valid JSON', () => {
  for (const f of ['state-now', 'days', 'marks-spot-at', 'run-usage', 'state-items-overlay']) {
    const text = fs.readFileSync(HERE + '/../../contracts/' + f + '.md', 'utf8'), m = /```json\n([^\n]+)\n```/.exec(text);
    assert.ok(m, f); JSON.parse(m[1]);
  }
  assert.deepEqual(JSON.parse(/```json\n([^\n]+)\n```/.exec(fs.readFileSync(HERE + '/../../contracts/state-now.md', 'utf8'))[1]), fixture('now-normal.json'));
  assert.deepEqual(JSON.parse(/```json\n([^\n]+)\n```/.exec(fs.readFileSync(HERE + '/../../contracts/days.md', 'utf8'))[1]), fixture('days-normal.json'));
});
test.after(() => fs.rmSync(TMP, { recursive:true, force:true }));
