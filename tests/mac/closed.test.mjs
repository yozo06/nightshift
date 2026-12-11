// Tests for "pull requests that left the open list" (page version 17, contracts/closed-and-check.md, sections 2). The Mac side of it:
//   findListAnswer, updateClosed, closedRows (tools/lib.mjs), plan / build (tools/sweep.mjs), the state file's `closed` map,
//   `state/queue.closed`, the answer to a request for a closed pull request.
//   node --test tests/mac/closed.test.mjs
// Real runs of the tool in throwaway worlds (an empty git clone, a log folder and a home folder of their own, invented pull requests); nothing
// outside the temp folder is read or written and the network is never used. The frozen example files in tests/mac/fixtures/
// (queue-closed.json, merged-list-sample.json) are loaded unchanged. Our own inputs are the closed-*.json files next to them.
// NS_TEST_TOOLS: a folder holding a deliberately broken copy of tools/*.mjs, to prove these tests can fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { world, fix, HERE, tmpRoot } from './sweep-harness.mjs';

const TOOLS_DIR = process.env.NS_TEST_TOOLS ? path.resolve(process.env.NS_TEST_TOOLS) + '/' : path.resolve(HERE, '../../tools') + '/';
if (process.env.NS_TEST_TOOLS) process.env.NS_TEST_SWEEP = TOOLS_DIR + 'sweep.mjs';   // the harness starts this copy of sweep.mjs
const { findListAnswer, updateClosed, closedRows } = await import(TOOLS_DIR + 'lib.mjs');
const ROOT = path.resolve(HERE, '../..');

const STATE_OLD = () => fix('closed-state-old.json');
const MERGED = () => fix('closed-merged-answer.json');
const OPEN = (truncated = false) => Object.assign(fix('closed-open-list.json'), { is_last_page: !truncated });
const reviewedEntry = n => ({ head: n.toString(16).padStart(12, '0').slice(-12), id: 'pr-' + n + '-20261209T1200', at: '2026-12-09T12:10:00.000Z', round: 1, seenAt: '2026-12-09T12:00:00.000Z' });
const stateOf = w => JSON.parse(fs.readFileSync(w.logDir + '/sweep-state.json', 'utf8'));
const queueOf = w => JSON.parse(fs.readFileSync(w.dir + '/out/ops.json', 'utf8')).find(o => o.path === 'state/queue').data;
const putState = (w, st) => fs.writeFileSync(w.logDir + '/sweep-state.json', JSON.stringify(st));

// ---------- the session's own record ----------
let ids = 0;
function record(w) {   // the file the app keeps for this session, under the home folder of this world
  const f = w.home + '/records/projects/p/session.jsonl'; fs.mkdirSync(path.dirname(f), { recursive: true });
  const startMs = Date.parse(w.read('run.json').start);
  const rec = { f, at: startMs + 1000, lines: [] };
  rec.call = (input, text, o = {}) => {
    const id = 'toolu_' + (++ids), at = rec.at + (o.shift || 0); rec.at += 2000;
    rec.lines.push(JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { content: [{ type: 'tool_use', id, name: o.name || 'mcp__bitbucket__list_pull_requests', input }] } }));
    if (text !== null) rec.lines.push(JSON.stringify({ type: 'user', timestamp: new Date(at + 1000).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: !!o.isError, content: [{ type: 'text', text }] }] } }));
    fs.writeFileSync(f, rec.lines.join('\n') + '\n');
  };
  rec.merged = (answer, o) => rec.call({ project_key: 'PRJ', repo_slug: 'example', state: 'MERGED' }, typeof answer === 'string' ? answer : JSON.stringify(answer), o);
  return rec;
}

// ---------- a world: state file, a started run, the open list and the requests ----------
// o: { state (the state file; default: before this change), marks (set on it), kind, open (the list answer), asked ([n]) }
function setup(tag, o = {}) {
  const w = world(tag), st = o.state || STATE_OLD();
  if (o.marks) st.closed = o.marks;
  putState(w, st);
  const r = w.sweep('start', '--kind', o.kind || 'sweep', '--offline'); assert.equal(r.status, 0, r.err);
  w.run = r.json.run; w.dir = w.logDir + '/runs/' + w.run;
  w.put('prs.json', o.open || OPEN());
  w.put('walked.json', []);
  w.put('asked-answer.json', (o.asked || []).map(n => ({ id: 'pr-' + n, data: { pr: n, at: '2026-12-10T08:00:00.000Z' } })));
  return w;
}
const plan = w => { const r = w.sweep('plan', '--run', w.run); assert.equal(r.status, 0, r.err); return r; };
const build = w => { const r = w.sweep('build', '--run', w.run); assert.equal(r.status, 0, r.err); return queueOf(w); };
const rowsOf = q => (q.closed || []).map(x => x.pr);
const askedState = (q, pr) => (q.asked || []).find(a => a.pr === pr);

const MARKS_NOW = { 9201: { state: 'merged', at: '2026-12-10T10:53:20.000Z' }, 9202: { state: 'merged', at: '2026-12-09T07:06:40.000Z' }, 9205: { state: 'merged' } };

// ---------- 1. a reviewed pull request that left the open list and is on the merged list ----------
test('1: reviewed, not in the open list, in the merged list: a `merged` mark with the row\'s updated_on, written as closed', () => {
  const w = setup('c1'); record(w).merged(MERGED());
  plan(w);
  assert.deepEqual(stateOf(w).closed, MARKS_NOW);   // 9201 and 9202 with the time of their rows; 9205 on the list with a time that cannot be read: no `at`
  const q = build(w);
  assert.deepEqual(q.closed, [{ pr: 9201, state: 'merged', at: '2026-12-10T10:53:20.000Z' }, { pr: 9202, state: 'merged', at: '2026-12-09T07:06:40.000Z' }, { pr: 9205, state: 'merged' }]);
  assert.equal(JSON.stringify(Object.keys(q.closed[0])), '["pr","state","at"]');
});

test('1b: a merged answer the app saved to a file of its own, wrapped as { result }, is read the same way', () => {
  const w = setup('c1b'), rec = record(w), f = w.home + '/records/projects/p/saved-answer.json';
  fs.writeFileSync(f, JSON.stringify({ result: JSON.stringify(MERGED()) }));
  rec.merged('Error: result (612,000 characters) exceeds maximum allowed tokens. Output has been saved to ' + f + '\nFormat: JSON');
  plan(w);
  assert.deepEqual(Object.keys(stateOf(w).closed).sort(), ['9201', '9202', '9205']);
});

// ---------- 2. a mark whose pull request is open again ----------
test('2: marked earlier and now in the open list again: the mark is dropped and there is no row', () => {
  const w = setup('c2', { marks: { 9206: { state: 'merged', at: '2026-12-08T10:00:00.000Z' }, 9201: { state: 'merged', at: '2026-12-08T11:00:00.000Z' } } });
  record(w).merged(MERGED());   // 9206 is in the open list and, in this answer, also on the merged list: the open list wins
  plan(w);
  assert.equal('9206' in stateOf(w).closed, false);
  const q = build(w);
  assert.equal(rowsOf(q).includes(9206), false);
  assert.deepEqual(rowsOf(q), [9201, 9202, 9205]);
  // and without any merged answer at all, the open list still drops the mark (a session run reads the open list too)
  const w2 = setup('c2b', { kind: 'session', marks: { 9206: { state: 'merged' }, 9201: { state: 'merged' } } });
  plan(w2);
  assert.deepEqual(Object.keys(stateOf(w2).closed), ['9201']);
});

test('2b: a pull request in the list is never a row, whatever the state file says', () => {
  const w = setup('c2c', { marks: { 9001: { state: 'merged', at: '2026-12-08T10:00:00.000Z' }, 9201: { state: 'merged', at: '2026-12-08T11:00:00.000Z' } } });
  plan(w);
  putState(w, Object.assign(stateOf(w), { closed: { 9001: { state: 'merged', at: '2026-12-08T10:00:00.000Z' }, 9201: { state: 'merged', at: '2026-12-08T11:00:00.000Z' } } }));   // put the mark back after plan dropped it
  assert.deepEqual(rowsOf(build(w)), [9201]);
});

// ---------- 3. merged, never reviewed ----------
test('3: merged but never reviewed: no mark and no row; a mark with no review behind it is not carried; a merged-answer row that is not MERGED is ignored', () => {
  const w = setup('c3', { marks: { 9203: { state: 'merged', at: '2026-12-08T10:00:00.000Z' } } });   // 9203 has no review
  record(w).merged(MERGED());
  plan(w);
  const c = stateOf(w).closed;
  assert.equal('9203' in c, false);   // on the merged list, never reviewed: not added, and an earlier mark for it is not kept
  assert.equal('9204' in c, false);   // reviewed, but its row in the merged answer says OPEN
  assert.deepEqual(rowsOf(build(w)), [9201, 9202, 9205]);
});

// ---------- 4. a session run ----------
test('4: a session run with earlier marks carries them and adds none, though a merged answer is in its record', () => {
  const w = setup('c4', { kind: 'session', marks: { 9202: { state: 'merged', at: '2026-12-01T00:00:00.000Z' } } });
  record(w).merged(MERGED());
  plan(w);
  assert.deepEqual(stateOf(w).closed, { 9202: { state: 'merged', at: '2026-12-01T00:00:00.000Z' } });
  assert.deepEqual(build(w).closed, [{ pr: 9202, state: 'merged', at: '2026-12-01T00:00:00.000Z' }]);
});

// ---------- 5. the merged answer is missing or unreadable ----------
test('5: the merged answer is missing: the run goes on, earlier marks are carried, none is added, exit codes as before', () => {
  const w = setup('c5', { marks: { 9202: { state: 'merged', at: '2026-12-01T00:00:00.000Z' } } });   // no record at all
  const p = plan(w); assert.equal(p.status, 0);
  assert.deepEqual(stateOf(w).closed, { 9202: { state: 'merged', at: '2026-12-01T00:00:00.000Z' } });
  assert.deepEqual(build(w).closed, [{ pr: 9202, state: 'merged', at: '2026-12-01T00:00:00.000Z' }]);
  // the call was made but its answer never came
  const w2 = setup('c5b', { marks: { 9202: { state: 'merged', at: '2026-12-01T00:00:00.000Z' } } });
  record(w2).call({ project_key: 'PRJ', repo_slug: 'example', state: 'MERGED' }, null);
  plan(w2);
  assert.deepEqual(stateOf(w2).closed, { 9202: { state: 'merged', at: '2026-12-01T00:00:00.000Z' } });
  assert.deepEqual(build(w2).closed, [{ pr: 9202, state: 'merged', at: '2026-12-01T00:00:00.000Z' }]);
});

test('5b: the merged answer cannot be read (not JSON, an error result, no list in it): earlier marks carried, none added, exit 0', () => {
  const bad = { 'not JSON': () => 'this is not json {', 'an error result': () => JSON.stringify(MERGED()), 'no list in it': () => JSON.stringify({ message: 'nothing here' }), 'a file that is gone': () => 'Output has been saved to /nowhere/at-all.json' };
  for (const [name, text] of Object.entries(bad)) {
    const w = setup('c5c', { marks: { 9202: { state: 'merged', at: '2026-12-01T00:00:00.000Z' } } }), rec = record(w);
    rec.merged(text(), name === 'an error result' ? { isError: true } : {});
    plan(w);
    assert.deepEqual(stateOf(w).closed, { 9202: { state: 'merged', at: '2026-12-01T00:00:00.000Z' } }, name);
    assert.deepEqual(rowsOf(build(w)), [9202], name);
  }
});

// ---------- 6 and 7. a request, with the open list cut short ----------
test('6: a request for a closed pull request is answered not-open, also when the open list was cut off', () => {
  const w = setup('c6', { open: OPEN(true), asked: [9202], marks: { 9202: { state: 'merged', at: '2026-12-09T07:06:40.000Z' } } });   // a mark from an earlier run
  const p = plan(w);
  assert.deepEqual(p.json.asked.answeredNow, [{ pr: 9202, state: 'not-open' }]);
  assert.equal(askedState(build(w), 9202).state, 'not-open');
  // the same when this very run learns it from the merged list
  const w2 = setup('c6b', { open: OPEN(true), asked: [9202] }); record(w2).merged(MERGED());
  plan(w2);
  assert.equal(askedState(build(w2), 9202).state, 'not-open');
});

test('7: a request for a pull request that is not in the list and not closed is still skipped when the list was cut off, not-open when it was whole', () => {
  const cut = setup('c7', { open: OPEN(true), asked: [9204] }); record(cut).merged(MERGED());   // 9204 was reviewed; its row in the merged answer is not MERGED
  const p = plan(cut);
  assert.deepEqual(p.json.asked.answeredNow, [{ pr: 9204, state: 'skipped' }]);
  assert.equal(askedState(build(cut), 9204).state, 'skipped');
  const whole = setup('c7b', { open: OPEN(false), asked: [9204] });
  plan(whole);
  assert.equal(askedState(build(whole), 9204).state, 'not-open');   // the list was whole: as before
});

// ---------- 8. the order and the cap ----------
test('8: newest `at` first, rows with no `at` last, equal times by the larger number first (pure)', () => {
  const marks = { 9301: { state: 'merged', at: '2026-12-01T00:00:00.000Z' }, 9302: { state: 'merged', at: '2026-12-05T00:00:00.000Z' }, 9303: { state: 'merged', at: '2026-12-05T00:00:00.000Z' },
    9399: { state: 'merged' }, 9300: { state: 'merged' } };
  const reviewed = Object.fromEntries(Object.keys(marks).map(k => [k, reviewedEntry(+k)]));
  assert.deepEqual(closedRows({ marks, reviewed, inList: new Set() }).map(x => x.pr), [9303, 9302, 9301, 9399, 9300]);
  assert.deepEqual(closedRows({ marks, reviewed, inList: new Set([9302, 9399]) }).map(x => x.pr), [9303, 9301, 9300]);
  assert.deepEqual(closedRows({ marks: {}, reviewed, inList: new Set() }), []);
  assert.deepEqual(closedRows({ marks, reviewed: {}, inList: new Set() }), []);   // no review behind a mark: no row
});

test('8b: at most 300 rows go to the page; the oldest are dropped from the page field and not from the state file', () => {
  const marks = {}, reviewed = {};
  for (let i = 0; i < 295; i++) { marks[10000 + i] = { state: 'merged', at: new Date(Date.parse('2026-11-01T00:00:00Z') + i * 60000).toISOString() }; reviewed[10000 + i] = reviewedEntry(10000 + i); }
  for (let i = 0; i < 10; i++) { marks[20000 + i] = { state: 'merged' }; reviewed[20000 + i] = reviewedEntry(20000 + i); }
  const rows = closedRows({ marks, reviewed, inList: new Set() });
  assert.equal(rows.length, 300);
  assert.equal(rows[0].pr, 10294);   // the newest first
  assert.deepEqual(rows.slice(295).map(x => x.pr), [20009, 20008, 20007, 20006, 20005]);   // after every row with a time: the no-`at` rows that fit
  // through the tool: the state file keeps all 305, the page document has 300
  const w = setup('c8', { state: Object.assign(STATE_OLD(), { reviewed: Object.assign({}, STATE_OLD().reviewed, reviewed) }), marks });
  plan(w);
  assert.equal(Object.keys(stateOf(w).closed).length, 305);
  const q = build(w);
  assert.equal(q.closed.length, 300);
  assert.equal(Object.keys(stateOf(w).closed).length, 305);
});

// ---------- 9. the frozen example ----------
test('9: the built document equals the frozen example queue-closed.json', () => {
  const frozen = fix('queue-closed.json');
  const reviewed = Object.fromEntries([9001, 9002, 9003, 9101, 9102, 9103].map(n => [n, reviewedEntry(n)]));
  // 9103 was marked by an earlier run, with no time; 9101 and 9102 are learned from the frozen merged list (merged-list-sample.json, unchanged)
  const st = Object.assign(STATE_OLD(), { reviewed, asked: frozen.asked, closed: { 9103: { state: 'merged' } } });
  const open = { is_last_page: false, pull_requests: [9001, 9002, 9003].map(n => ({ id: n, title: 'Example change ' + n, author: 'Quill Rowan', author_slug: 'quill.rowan_corp.test', destination_branch: 'refs/heads/main', updated_on: 1796000000000 - n, reviewers: [] })) };
  const w = setup('c9', { state: st, open });
  record(w).merged(fix('merged-list-sample.json'));
  plan(w);
  assert.deepEqual(stateOf(w).closed, { 9101: { state: 'merged', at: '2026-12-08T10:00:00.000Z' }, 9102: { state: 'merged', at: '2026-12-09T15:45:00.000Z' }, 9103: { state: 'merged' } });
  // the open list as the page shows it comes from the plan; it is written by hand here so that the rows are exactly the frozen ones
  w.put('plan.json', { run: w.run, kind: 'sweep', start: frozen.syncedAt, truncated: true, orderByUpdate: true, open: 3, mine: 0, waiting: 0, room: 6, more: false, paused: false, picks: [], odd: [], synced: [],
    queue: frozen.list.map(x => Object.assign({ pr: x.pr, title: x.title, updatedAt: x.updatedAt, review: x.review, note: x.note }, x.author ? { author: x.author } : {}, { yourState: x.yourState })) });
  assert.deepEqual(build(w), frozen);
});

// ---------- 10. a state file from before this change ----------
test('10: a state file written before this change (no `closed`) loads, plans and builds; the document has no `closed` field', () => {
  const st = STATE_OLD(); assert.equal('closed' in st, false);
  const w = setup('c10', { state: st });
  const p = plan(w); assert.equal(p.status, 0);
  const q = build(w);
  assert.equal('closed' in q, false);   // left out when there are no rows
  assert.deepEqual(q.list.map(x => x.pr), [9001, 9002, 9206]);
  const d = w.sweep('done', '--run', w.run, '--written', 'yes'); assert.equal(d.status, 0, d.err);
  // and the marks kept in the state file survive a finished run
  const w2 = setup('c10b', { state: STATE_OLD() }); record(w2).merged(MERGED());
  plan(w2); build(w2);
  const d2 = w2.sweep('done', '--run', w2.run, '--written', 'yes'); assert.equal(d2.status, 0, d2.err);
  assert.deepEqual(stateOf(w2).closed, MARKS_NOW);
});

// ---------- 11. the finder ----------
test('11: the finder takes a MERGED answer made after the start; not an OPEN one, not one from before, not another repository, not a failed call', () => {
  const root = tmpRoot('c11'), rec = root + '/records'; fs.mkdirSync(rec + '/p', { recursive: true });
  const start = Date.parse('2026-12-10T08:00:00.000Z'), f = rec + '/p/s.jsonl', lines = []; let n = 0;
  const call = (input, text, at, o = {}) => {
    const id = 'toolu_f' + (++n);
    lines.push(JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { content: [{ type: 'tool_use', id, name: 'mcp__bitbucket__list_pull_requests', input }] } }));
    lines.push(JSON.stringify({ type: 'user', timestamp: new Date(at + 500).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: !!o.isError, content: [{ type: 'text', text }] }] } }));
  };
  const ans = ids => JSON.stringify({ is_last_page: true, pull_requests: ids.map(id => ({ id, state: 'MERGED' })) });
  const find = (extra) => { fs.writeFileSync(f, lines.join('\n') + '\n'); const old = process.env.NS_RECORDS_ROOT; process.env.NS_RECORDS_ROOT = rec;
    try { return findListAnswer(Object.assign({ sinceMs: start, repo: 'example', state: 'MERGED' }, extra || {})); } finally { if (old === undefined) delete process.env.NS_RECORDS_ROOT; else process.env.NS_RECORDS_ROOT = old; } };
  assert.equal(find(), null);   // nothing recorded
  call({ project_key: 'PRJ', repo_slug: 'example', state: 'OPEN' }, ans([1, 2]), start + 60000);                 // an open-list answer (even with merged-looking rows)
  assert.equal(find(), null);
  call({ project_key: 'PRJ', repo_slug: 'example', state: 'MERGED' }, ans([3, 4]), start - 120000);              // a merged answer from before the run started
  assert.equal(find(), null);
  call({ project_key: 'PRJ', repo_slug: 'other', state: 'MERGED' }, ans([5]), start + 60000);                  // another repository
  assert.equal(find(), null);
  call({ project_key: 'PRJ', repo_slug: 'example', state: 'MERGED' }, ans([6]), start + 70000, { isError: true }); // a failed call
  assert.equal(find(), null);
  call({ project_key: 'PRJ', repo_slug: 'example', state: 'MERGED' }, ans([7, 8]), start + 80000);               // the one
  assert.deepEqual(find().rows.map(x => x.id), [7, 8]);
  call({ project_key: 'PRJ', repo_slug: 'example', state: 'MERGED' }, ans([9]), start + 90000);                  // a newer one wins
  assert.deepEqual(find().rows.map(x => x.id), [9]);
  assert.deepEqual(find({ state: 'OPEN' }).rows.map(x => x.id), [1, 2]);   // the same finder asks for the other state by its argument
  assert.equal(find({ sinceMs: start + 95000 }), null);                    // asked later than every answer
});

test('11b: through plan: an answer from before the run started is not used, and an OPEN call is not read as the merged list', () => {
  const w = setup('c11b'), rec = record(w);
  rec.merged(MERGED(), { shift: -3600000 });                                            // made an hour before the run started
  rec.call({ project_key: 'PRJ', repo_slug: 'example', state: 'OPEN' }, JSON.stringify(MERGED()));   // asked for OPEN: it is the open list, not the merged one
  plan(w);
  assert.deepEqual(stateOf(w).closed || {}, {});
  assert.equal('closed' in build(w), false);
});

// ---------- the pure function, in a table ----------
test('updateClosed: the table', () => {
  const reviewed = { 11: {}, 12: {}, 13: {} };
  const row = (id, extra) => Object.assign({ id, state: 'MERGED', updated_on: 1796800000000 }, extra);
  const at = '2026-12-09T07:06:40.000Z', once = o => updateClosed(Object.assign({ marks: {}, reviewed, open: new Set(), merged: [] }, o));
  assert.deepEqual(once({ merged: [row(11)] }), { 11: { state: 'merged', at } });
  assert.deepEqual(once({ merged: [row(99)] }), {});                                   // never reviewed
  assert.deepEqual(once({ merged: [row(11)], open: new Set([11]) }), {});             // open (also on the merged list): open wins
  assert.deepEqual(once({ merged: [row(11, { state: 'OPEN' })] }), {});               // a row that is not merged
  assert.deepEqual(once({ merged: [row(11, { state: undefined })] }), { 11: { state: 'merged', at } });   // a row with no state of its own is on the merged list
  assert.deepEqual(once({ merged: [row(11, { updated_on: 1796800000 })] }), { 11: { state: 'merged', at } });   // seconds are read as seconds
  assert.deepEqual(once({ merged: [row(11, { updated_on: 'x' })] }), { 11: { state: 'merged' } });
  assert.deepEqual(once({ merged: [row('x'), row(-3), row(null), null, 'x', 7] }), {});
  assert.deepEqual(once({ marks: { 12: { state: 'merged', at } }, merged: null }), { 12: { state: 'merged', at } });             // no merged answer: carried
  assert.deepEqual(once({ marks: { 12: { state: 'merged', at } }, merged: [] }), { 12: { state: 'merged', at } });               // an empty list says nothing: carried
  assert.deepEqual(once({ marks: { 12: { state: 'merged', at } }, merged: null, open: new Set([12]) }), {});                    // open again: dropped
  assert.deepEqual(once({ marks: { 99: { state: 'merged', at } }, merged: null }), {});                                          // no review behind it
  assert.deepEqual(once({ marks: { 12: { state: 'declined' }, 13: 'x', 14: null, abc: {} }, merged: null }), {});                // not a mark
  assert.deepEqual(once({ marks: { 11: { state: 'merged', at: '2026-01-01T00:00:00.000Z' } }, merged: [row(11)] }), { 11: { state: 'merged', at } });   // the newest row's time
  assert.deepEqual(once({ marks: { 11: { state: 'merged', at } }, merged: [row(11, { updated_on: 'x' })] }), { 11: { state: 'merged', at } });        // an unreadable time keeps the one known
  assert.deepEqual(once({ marks: 'oops', merged: [row(11)] }), { 11: { state: 'merged', at } });
  assert.deepEqual(once({ marks: [1, 2], merged: null }), {});
  const before = { 12: { state: 'merged', at } }, copy = JSON.stringify(before);
  once({ marks: before, merged: [row(11)] }); assert.equal(JSON.stringify(before), copy);   // the input is not changed
});

// ---------- the finder says what it found (plan's output and run.json: `merged`) ----------
test('12: plan says `merged: found <n> rows`, `none` or `unreadable`, and run.json keeps it', () => {
  const rowsN = MERGED().pull_requests ? MERGED().pull_requests.length : MERGED().length;
  const w = setup('c12a'); record(w).merged(MERGED());
  assert.equal(plan(w).json.merged, 'found ' + rowsN + ' rows'); assert.equal(w.read('run.json').merged, 'found ' + rowsN + ' rows');
  const w2 = setup('c12b'); assert.equal(plan(w2).json.merged, 'none'); assert.equal(w2.read('run.json').merged, 'none');
  const bad = { 'not JSON': ['this is not json {', {}], 'an error result': [JSON.stringify(MERGED()), { isError: true }], 'no list in it': [JSON.stringify({ message: 'nothing' }), {}], 'a file that is gone': ['Output has been saved to /nowhere/at-all.json', {}] };
  for (const [name, [text, o]] of Object.entries(bad)) {
    const w3 = setup('c12c'); record(w3).merged(text, o);
    assert.equal(plan(w3).json.merged, 'unreadable', name); assert.equal(w3.read('run.json').merged, 'unreadable', name);
  }
  const w4 = setup('c12d', { kind: 'session' }); record(w4).merged(MERGED());
  assert.equal(plan(w4).json.merged, 'none');   // a session run reads no merged list
  const w5 = setup('c12e'); record(w5).merged(MERGED()); plan(w5); build(w5);
  assert.equal(w5.read('run.json').merged, 'found ' + rowsN + ' rows');   // build keeps it
  assert.equal(w5.sweep('plan', '--run', w5.run, '--settle').json.merged, 'found ' + rowsN + ' rows');   // so does the settle pass
});
