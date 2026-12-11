// The page-answer reader against the REAL shape of an answer.
// A db_get or db_list answer for existing documents arrives as three content blocks: the summary (ends in `}`, no line break),
// the documents inside <untrusted-document-HEX> ... </untrusted-document-HEX>, and a reminder. Every earlier fixture had a line break
// between the summary and the tag, which the app does not write; that is why the first watched run of 10 Dec 2026 (no state/now yet)
// worked and the second (state/now present) did not: "NOT BUILT. No db_get answer for state/now is on record".
//   node --test tests/mac/real-shapes.test.mjs
// The frozen real samples (fixtures/real-answer-shapes.json) are fed through a session-record line, so the joining of the blocks is
// exercised, not only readAnswer. Throwaway folders only. NS_TEST_LIB / NS_NOW_TOOL: broken copies, to prove the tests can fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), FIX = HERE + '/fixtures/';
const TMP = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ns-real-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));   // a test removes what it made
process.env.NS_ROOT = TMP + '/ns'; process.env.NS_RECORDS_ROOT = TMP + '/records';
fs.mkdirSync(process.env.NS_ROOT + '/log', { recursive: true });
fs.copyFileSync(FIX + 'config.test.json', process.env.NS_ROOT + '/config.json');   // the test's own settings file
const LIB = process.env.NS_TEST_LIB || HERE + '/../../tools/lib.mjs';
const NOW = process.env.NS_NOW_TOOL || HERE + '/../../tools/now.mjs';
const { readPageAnswers } = await import(LIB);
const REAL = JSON.parse(fs.readFileSync(FIX + 'real-answer-shapes.json', 'utf8')), EXTRA = JSON.parse(fs.readFileSync(FIX + 'answer-shapes-extra.json', 'utf8'));
const SLUG = 'test-page-id';
const T0 = Date.parse('2026-12-10T08:00:00.000Z'), iso = ms => new Date(ms).toISOString();
let n = 0, ids = 0;

// one session-record line for a call, one for its result; blocks is the list of content-block texts, or a plain string
const callLine = (c, at, id) => JSON.stringify({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id, name: 'mcp__claude-artifacts__' + c.tool, input: Object.assign({ slug: SLUG }, c.path ? { path: c.path } : { collection: c.collection }) }] } });
const resultLine = (id, blocks, at) => JSON.stringify({ type: 'user', timestamp: iso(at), message: { content: [{ type: 'tool_result', tool_use_id: id, content: typeof blocks === 'string' ? blocks : blocks.map(text => ({ type: 'text', text })) }] } });
function recordOf(shape, o) {
  const dir = process.env.NS_RECORDS_ROOT + '/proj-' + (++n), id = 'toolu_' + (++ids), blocks = o && o.blocks ? o.blocks : shape.blocks;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + '/session.jsonl', [callLine(shape.call, T0 + 5000, id), resultLine(id, blocks, T0 + 6000)].join('\n') + '\n');
}
const read = (shape, o) => {
  fs.rmSync(process.env.NS_RECORDS_ROOT, { recursive: true, force: true }); recordOf(shape, o);
  return readPageAnswers(Object.assign({ sinceMs: T0, tool: shape.call.tool }, shape.call.path ? { path: shape.call.path } : { collection: shape.call.collection }));
};
// the documents inside a shape's tag, as the fixture holds them
const docsOf = shape => shape.blocks.join('\n').split('\n').filter(l => l.startsWith('{') && !l.includes('"notice"') && !l.includes('"exists"') && !l.includes('"nextCursor"')).map(l => JSON.parse(l));

test('the frozen samples really have the three-block shape (the tests below mean something)', () => {
  for (const k of ['get_exists', 'list_two']) {
    const b = REAL[k].blocks;
    assert.equal(b.length, 3, k);
    assert.ok(b[0].endsWith('}') && !b[0].endsWith('\n'), k + ': the summary ends in } with no line break');
    assert.ok(b[1].startsWith('<untrusted-document-'), k); assert.ok(b[2].startsWith('IMPORTANT:'), k);
    // joined with nothing between the blocks, the summary and the opening tag land on one line: the cause of the fault
    assert.ok(b.join('').split('\n').some(l => l.trim()[0] === '{' && l.includes('}<untrusted-document-')), k);
  }
  assert.equal(REAL.get_missing.blocks.length, 1);
});

test('a document that exists (db_get, three blocks): read, with its version and its data', () => {
  const r = read(REAL.get_exists);
  assert.equal(r.complete, true, r.reason);
  assert.equal(r.docs.length, 1);
  assert.equal(r.docs[0].id, 'state/now'); assert.equal(r.docs[0].version, 3);
  assert.deepEqual(r.docs[0].data, docsOf(REAL.get_exists)[0]);
  assert.equal(r.docs[0].data.run, 'run-20990101T010101'); assert.equal(r.docs[0].data.stop, 'vpn');
});

test('a document that does not exist (db_get, the summary alone): missing, complete', () => {
  assert.deepEqual(read(REAL.get_missing), { docs: [], complete: true });
});

test('two documents (db_list, three blocks): both read, in order, with ids, versions and data', () => {
  const r = read(REAL.list_two);
  assert.equal(r.complete, true, r.reason);
  assert.deepEqual(r.docs.map(d => [d.id, d.version]), [['pr-9001', 1], ['pr-9002', 2]]);
  assert.deepEqual(r.docs.map(d => d.data), [{ at: '2099-01-01T00:10:00.000Z', pr: 9001 }, { at: '2099-01-01T00:20:00.000Z', pr: 9002 }]);
});

test('no documents (db_list, the summary alone; the shape is made up from the tool\'s description): none, complete', () => {
  assert.deepEqual(read(EXTRA.list_empty), { docs: [], complete: true });
});

test('the older hand-made shape (a line break after the summary) still reads, as one block and as three', () => {
  for (const k of ['get_handmade_one_block', 'get_handmade_three_blocks']) {
    const r = read(EXTRA[k]);
    assert.equal(r.complete, true, k + ': ' + r.reason);
    assert.equal(r.docs[0].version, 4); assert.equal(r.docs[0].data.kind, 'sweep');
  }
});

test('the reader does not depend on how the blocks are joined: one string, nothing between the blocks, a line break, a blank line, windows line breaks', () => {
  for (const [name, text] of [['nothing between', REAL.get_exists.blocks.join('')], ['a line break', REAL.get_exists.blocks.join('\n')], ['a blank line', REAL.get_exists.blocks.join('\n\n')], ['windows line breaks', REAL.get_exists.blocks.join('\r\n')]]) {
    const r = read(REAL.get_exists, { blocks: text });
    assert.equal(r.complete, true, name + ': ' + r.reason); assert.equal(r.docs[0].version, 3, name); assert.equal(r.docs[0].data.stop, 'vpn', name);
  }
  for (const [name, text] of [['nothing between', REAL.list_two.blocks.join('')], ['a line break', REAL.list_two.blocks.join('\n')]]) {
    const r = read(REAL.list_two, { blocks: text });
    assert.equal(r.complete, true, name + ': ' + r.reason); assert.deepEqual(r.docs.map(d => d.id), ['pr-9001', 'pr-9002'], name);
  }
});

// The two halves of the fix overlap for the real shape: the line break put between a `}` and a tag would read it even if the blocks were joined
// with nothing. This shape has no tag, so only the join itself can separate the blocks. It is made up (no real answer looks like this); it is
// here so that taking the join back to "nothing between the blocks" cannot go unnoticed.
test('blocks that meet with no tag between them (a made-up answer): the join keeps a summary ending in } apart from a document line starting with {', () => {
  const r = read(REAL.get_exists, { blocks: ['{"exists":true,"version":6}', '{"kind":"sweep","note":"made up"}'] });
  assert.equal(r.complete, true, r.reason); assert.equal(r.docs[0].version, 6); assert.equal(r.docs[0].data.kind, 'sweep');
  const l = read(REAL.list_two, { blocks: ['{"count":1,"nextCursor":""}', '{"id":"pr-9003","version":1,"data":{"pr":9003}}'] });
  assert.equal(l.complete, true, l.reason); assert.deepEqual(l.docs.map(d => d.id), ['pr-9003']);
});

test('a damaged answer is still refused: a document line that is not JSON, a summary that is missing, a document short of its count', () => {
  const broken = REAL.get_exists.blocks.slice(); broken[1] = broken[1].replace('"kind"', 'kind');
  assert.equal(read(REAL.get_exists, { blocks: broken }).complete, false);
  assert.equal(read(REAL.get_exists, { blocks: REAL.get_exists.blocks.slice(1) }).complete, false);
  const cut = REAL.list_two.blocks.slice(); cut[1] = cut[1].split('\n').filter((l, i) => i !== 2).join('\n');
  assert.equal(read(REAL.list_two, { blocks: cut }).complete, false);
});

// ---------- now.mjs start, end to end ----------
const R1 = 'run-20261210T080000', START = iso(T0), CLOCK = iso(T0 + 5 * 60000);
function nowWorld(blocks) {
  const dir = TMP + '/nw' + (++n), ns = dir + '/ns', home = dir + '/home', rec = home + '/records/projects';
  fs.mkdirSync(ns + '/log/runs/' + R1, { recursive: true }); fs.mkdirSync(rec + '/p', { recursive: true });
  fs.copyFileSync(FIX + 'config.test.json', ns + '/config.json');   // the test's own settings file
  fs.writeFileSync(ns + '/log/runs/' + R1 + '/run.json', JSON.stringify({ v: 1, id: R1, kind: 'night', start: START }));
  fs.mkdirSync(ns + '/log/sweep.lock'); fs.writeFileSync(ns + '/log/sweep.lock/run', R1);
  fs.writeFileSync(ns + '/log/runs/' + R1 + '/plan.json', JSON.stringify({ picks: [{ pr: 1 }, { pr: 2 }], asked: { list: [] } }));
  const id = 'toolu_now';
  fs.writeFileSync(rec + '/p/s.jsonl', [callLine({ tool: 'db_get', path: 'state/now' }, T0 + 60000, id), resultLine(id, blocks, T0 + 61000)].join('\n') + '\n');
  const far = new Date('2030-01-01T00:00:00Z'); fs.utimesSync(rec + '/p/s.jsonl', far, far);
  return { dir, ns, home, rec };
}
const startNow = w => spawnSync(process.execPath, [NOW, 'start', '--run', R1], { encoding: 'utf8', env: Object.assign({}, process.env, { NS_ROOT: w.ns, NS_RECORDS_ROOT: w.rec, HOME: w.home, NS_NOW: CLOCK }) });
const nowOps = w => JSON.parse(fs.readFileSync(w.ns + '/log/runs/' + R1 + '/out/now-start.ops.json', 'utf8'));

test('now.mjs start: a record holding a real-shape read of an existing state/now (a stop left by an earlier run) gives a built status line, not NOT BUILT', () => {
  const w = nowWorld(REAL.get_exists.blocks), r = startNow(w);
  assert.equal(r.status, 0, r.stderr + r.stdout); assert.ok(!/NOT BUILT/.test(r.stderr + r.stdout));
  const ops = nowOps(w);
  assert.equal(ops.length, 1); assert.equal(ops[0].path, 'state/now');
  assert.equal(ops[0].ifVersion, 3, 'the version as the page gave it');
  assert.deepEqual([ops[0].data.run, ops[0].data.step, ops[0].data.picks, ops[0].data.stepAt], [R1, 'review', 2, CLOCK]);
  assert.ok(!('stop' in ops[0].data), 'the earlier run\'s stop does not carry over');
});

test('now.mjs start: the same run with state/now missing (the summary alone) still builds, without a version', () => {
  const w = nowWorld(REAL.get_missing.blocks), r = startNow(w);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!('ifVersion' in nowOps(w)[0]));
});
