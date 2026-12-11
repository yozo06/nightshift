// The run's one write now goes out in parts:
//   tools/sweep.mjs build cuts out/ops.json into out/parts/NN.json; tools/check-write.mjs checks one part (--part) or all of them.
//   node --test tests/mac/parts.test.mjs
// Real runs of the tool in throwaway worlds (an empty git clone, a log folder of their own, invented pull requests, invented
// review text); nothing outside the temp folder is read or written and the network is never used.
// NS_TEST_SWEEP / NS_TEST_CHECK_WRITE: deliberately broken copies, to prove these tests can fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { world, TOOLS, HERE, git, tmpRoot, CFG } from './sweep-harness.mjs';
import path from 'node:path';

const SWEEP_SRC = fs.readFileSync(process.env.NS_TEST_SWEEP || TOOLS + 'sweep.mjs', 'utf8');
const PART_MAX = +((/const PART_MAX = (\d+)/.exec(SWEEP_SRC) || [])[1]);
const SLUG = 'test-page-id';
const MIN = 60000;
const AUTHOR = { author: 'Quill Rowan', author_slug: 'quill.rowan_example.invalid' };

// ---------- worlds ----------
function seedRepo(w, nums) {
  const heads = {};
  for (const n of nums) {
    git(w.repo, 'checkout', '-q', '-B', 'p' + n, 'beta');
    fs.mkdirSync(w.repo + '/src', { recursive: true });
    fs.writeFileSync(w.repo + '/src/x' + n + '.hs', Array.from({ length: 6 }, (_, i) => 'x' + n + ' line ' + i).join('\n') + '\n');
    git(w.repo, 'add', '-A'); git(w.repo, 'commit', '-q', '-m', 'pr ' + n);
    heads[n] = git(w.repo, 'rev-parse', 'HEAD');
  }
  git(w.repo, 'checkout', '-q', 'beta');
  for (const n of nums) git(w.repo, 'update-ref', 'refs/remotes/review/pr-' + n, heads[n]);
  git(w.repo, 'update-ref', 'refs/remotes/review-target/beta', git(w.repo, 'rev-parse', 'beta'));
  return heads;
}
const prRow = (n, i) => ({ id: n, title: 'PRJ-' + n + ': change ' + n, author: AUTHOR.author, author_slug: AUTHOR.author_slug, destination_branch: 'refs/heads/beta', updated_on: 1796000000000 - i * MIN, reviewers: [] });
// invented filler words: plain, lowercase, no digit runs, nothing the privacy filter touches
const WORDS = ['alpha', 'bravo', 'cedar', 'delta', 'ember', 'fjord', 'grove', 'harbor', 'island', 'jungle', 'kettle', 'lantern', 'meadow', 'nectar', 'orchid', 'pebble'];
const bulk = (seed, n) => { let s = '', i = seed; while (s.length < n) s += WORDS[(i++ * 7) % WORDS.length] + ' '; return s.slice(0, n).trim(); };
// a walk (the reviewers' answer) of `spots` points, each as long as the document allows; size grows with spots
const walkOf = (pr, spots) => ({ verdict: 'approve_after_fixes', verdictLine: 'Fine after a small change in review ' + pr + '.', summary: 'Invented summary for review ' + pr + '. ' + bulk(pr, 400),
  yours: [], dropped: [], others: [{ point: bulk(pr + 1, 390), state: 'open', where: 'general' }], notChecked: [bulk(pr + 2, 390), bulk(pr + 4, 390)],
  spots: Array.from({ length: spots }, (_, i) => ({ title: 'Point ' + (i + 1) + ' of review ' + pr, level: 'check', file: 'src/x' + pr + '.hs', line: 2, sure: 'likely',
    why: bulk(pr + i, 690), checked: bulk(pr + i + 3, 690), comment: bulk(pr + i + 5, 1990) })) });
// a world with `nums` open, planned and ready to build; spotsOf(pr) says how big its review is
function planned(tag, nums, spotsOf, o = {}) {
  const w = world(tag), heads = seedRepo(w, nums);
  fs.writeFileSync(w.logDir + '/sweep-state.json', JSON.stringify({ v: 1, lastStart: null, lastQueue: null, reviewed: {}, news: [], fails: {}, pending: null }));
  if (o.env) Object.assign(w.env, o.env);
  w.start(); w.heads = heads;
  w.put('prs.json', { is_last_page: true, pull_requests: nums.map(prRow) });
  w.put('walked.json', []); w.put('asked-answer.json', []);
  const p = w.sweep('plan', '--run', w.run); assert.equal(p.status, 0, p.err);
  assert.equal(p.json.picks.length, nums.length, 'every pull request is picked');
  for (const n of nums) w.put('pr-' + n + '/walk.json', walkOf(n, spotsOf(n)));
  return w;
}
const build = (w, ...more) => { const r = w.sweep('build', '--run', w.run, ...more); assert.equal(r.status, 0, r.err + r.out); return r; };
const opsOf = w => w.read('out/ops.json');
const partFiles = w => { try { return fs.readdirSync(w.dir + '/out/parts').sort(); } catch (e) { return null; } };
const partOps = w => (partFiles(w) || []).map(f => w.read('out/parts/' + f));
const isReview = o => o.path.startsWith('reviews/');
const SIX = [9101, 9102, 9103, 9104, 9105, 9106];

// ---------- 1. six reviews of 13 to 15 KB ----------
test('the constant: PART_MAX is 36000', () => { assert.equal(PART_MAX, 36000); });

test('six reviews of 13 to 15 KB: three review parts of two, then the last part; every review part is within PART_MAX', () => {
  const w = planned('six', SIX, () => 3);
  const r = build(w);
  for (const o of opsOf(w).filter(isReview)) { const sz = JSON.stringify(o).length; assert.ok(sz >= 12500 && sz <= 15000, 'a review op is ' + sz + ' bytes'); }
  assert.deepEqual(partFiles(w), ['01.json', '02.json', '03.json', '04.json']);
  const parts = partOps(w);
  assert.deepEqual(parts.map(p => p.filter(isReview).length), [2, 2, 2, 0]);
  assert.deepEqual(parts.map(p => p.filter(o => !isReview(o)).length), [0, 0, 0, 4]);
  parts.slice(0, 3).forEach((p, i) => { const sz = fs.statSync(w.dir + '/out/parts/0' + (i + 1) + '.json').size; assert.ok(sz <= PART_MAX, 'part ' + (i + 1) + ' is ' + sz + ' bytes'); assert.ok(sz > 20000, 'two reviews fill a part'); });
  // what build printed: the list of parts, in sending order, with the byte count of each file
  assert.ok(Array.isArray(r.json.parts)); assert.equal(r.json.parts.length, 4);
  r.json.parts.forEach((p, i) => {
    assert.deepEqual(Object.keys(p).sort(), ['bytes', 'file', 'n', 'ops']);
    assert.equal(p.n, i + 1); assert.equal(p.file, w.dir + '/out/parts/0' + (i + 1) + '.json'); assert.equal(p.ops, parts[i].length); assert.equal(p.bytes, fs.statSync(p.file).size);
  });
  assert.equal(r.json.next, 'One db_write call per part, in order, each with exactly the ops in that part\'s file. After each: check-write --run ' + w.run + ' --part <n>. Then: done --written yes|no');
  // what build printed before is still printed
  assert.equal(r.json.opsFile, w.dir + '/out/ops.json'); assert.equal(r.json.ops, 10); assert.equal(r.json.bytes, fs.statSync(w.dir + '/out/ops.json').size);
});

// ---------- 2. the parts joined are the whole write ----------
test('the parts, joined in order, deep-equal out/ops.json in the same order', () => {
  const w = planned('join', SIX, () => 3); build(w);
  assert.deepEqual(partOps(w).flat(), opsOf(w));
  // the reviews keep their order across the cuts
  assert.deepEqual(partOps(w).flat().filter(isReview).map(o => o.path), SIX.map(n => 'reviews/pr-' + n + '-' + w.run.slice(4, 17)));
});

// ---------- 3. the last part ----------
test('the last part holds exactly the non-review ops in today\'s order, runs/<id> in it, state/team when the run has team numbers', () => {
  const team = w => { fs.mkdirSync(w.logDir + '/team', { recursive: true });
    fs.writeFileSync(w.logDir + '/team/summary.json', JSON.stringify({ v: 2, at: '2026-12-08T00:00:00Z', days: 7, people: 5, open: { n: 3, author: 1, reviewer: 1, ready: 1, draft: 0, more: false }, merged: { n: 0 }, noReview: 0, acts: { read: 0, of: 0 } })); };
  const w = planned('last', SIX.slice(0, 3), () => 3); team(w);
  build(w, '--versions', 'queue=2,news=2,meta=2,team=0');
  const parts = partOps(w), last = parts[parts.length - 1];
  assert.deepEqual(last.map(o => o.path), ['state/queue', 'state/news', 'meta/review', 'runs/' + w.run, 'state/team']);
  assert.deepEqual(last, opsOf(w).filter(o => !isReview(o)));
  assert.equal(last.find(o => o.path === 'state/queue').ifVersion, 2);   // the versions ride along unchanged
  for (const p of parts.slice(0, -1)) assert.ok(p.every(isReview) && p.length > 0);
  assert.ok(!parts.slice(0, -1).some(p => p.some(o => o.path === 'runs/' + w.run)), 'runs/<id> is only in the last part');
  // without team numbers: the same, with no state/team
  const w2 = planned('last2', SIX.slice(0, 3), () => 3); build(w2);
  assert.deepEqual(partOps(w2).pop().map(o => o.path), ['state/queue', 'state/news', 'meta/review', 'runs/' + w2.run]);
});

// ---------- 4. no reviews ----------
test('no reviews: exactly one part, equal to out/ops.json', () => {
  const w = planned('none', [9201], () => 1);
  w.put('pr-9201/walk.json', { spots: [] });   // a walk the builder cannot use: a failed review, no review op
  const r = build(w);
  assert.equal(opsOf(w).filter(isReview).length, 0);
  assert.deepEqual(partFiles(w), ['01.json']);
  assert.deepEqual(partOps(w), [opsOf(w)]);
  assert.equal(r.json.parts.length, 1); assert.equal(r.json.parts[0].ops, opsOf(w).length);
});

// ---------- 5. a review that is larger than a part ----------
test('one review larger than PART_MAX gets a part of its own, complete; the small ones around it are packed as before', () => {
  const w = planned('big', [9301, 9302, 9303, 9304], n => (n === 9302 ? 9 : 3));
  const r = build(w);
  const big = opsOf(w).find(o => o.path.startsWith('reviews/pr-9302-'));
  assert.ok(fs.statSync(w.dir + '/out/parts/01.json').size > 0);
  const sizes = (r.json.parts || []).map(p => p.bytes);
  const bigPart = partOps(w).findIndex(p => p.some(o => o.path === big.path));
  assert.ok(bigPart >= 0 && sizes[bigPart] > PART_MAX, 'the big review is over the limit on its own (' + sizes[bigPart] + ' bytes)');
  assert.equal(partOps(w)[bigPart].length, 1, 'alone in its part');
  assert.deepEqual(partOps(w)[bigPart][0], big, 'whole, not cut');
  assert.deepEqual(partOps(w).flat(), opsOf(w));
  // the others: 9301 is before it (its own part, the next review does not fit beside it), 9303 and 9304 follow
  const order = partOps(w).map(p => p.map(o => o.path.replace(/-\d{8}T\d{4}$/, '')));
  assert.deepEqual(order.flat().filter(p => p.startsWith('reviews/')), ['reviews/pr-9301', 'reviews/pr-9302', 'reviews/pr-9303', 'reviews/pr-9304']);
  for (let i = 0; i < partOps(w).length - 1; i++) if (i !== bigPart) assert.ok(sizes[i] <= PART_MAX, 'part ' + (i + 1) + ' is ' + sizes[i]);
  assert.ok(partOps(w)[partOps(w).length - 1].every(o => !isReview(o)));
});

// ---------- 6. a second build leaves nothing behind ----------
test('a second build of the same run leaves no stale part file', () => {
  const w = planned('again', SIX, () => 3); build(w);
  assert.equal(partFiles(w).length, 4);
  fs.writeFileSync(w.dir + '/out/parts/09.json', '[]');   // a leftover of a build that cut differently
  for (const n of SIX.slice(2)) fs.rmSync(w.dir + '/pr-' + n + '/walk.json');   // the second build has fewer reviews
  build(w);
  assert.deepEqual(partFiles(w), ['01.json', '02.json']);
  assert.deepEqual(partOps(w).flat(), opsOf(w));
  assert.equal(opsOf(w).filter(isReview).length, 2);
});

// ---------- 7. check-write --part ----------
// a hand-made run: its parts, its ops, and a session record with the db_write calls that were made
let nth = 0;
const OPS = () => [
  { op: 'set', path: 'reviews/pr-9901-20261210T1000', data: { pr: 9901, title: 'Invented change one', spots: [{ id: 's1', why: 'Invented words.' }] } },
  { op: 'set', path: 'reviews/pr-9902-20261210T1000', data: { pr: 9902, title: 'Invented change two', spots: [{ id: 's1', why: 'More invented words.' }] } },
  { op: 'set', path: 'reviews/pr-9903-20261210T1000', data: { pr: 9903, title: 'Invented change three', spots: [] } },
  { op: 'set', path: 'state/queue', ifVersion: 4, data: { syncedAt: '2026-12-10T10:00:00.000Z', list: [{ pr: 9901, review: 'ready' }] } },
  { op: 'set', path: 'runs/run-20261210T100000', data: { v: 1, kind: 'sweep', ok: true } },
];
const SPLIT = [[0, 1], [2], [3, 4]];   // part 1: two reviews, part 2: one review, part 3 (last): the rest
const RUN = 'run-20261210T100000', SINCE = '2026-12-10T10:00:00.000Z';
// calls: [{ ops, atMs, answer?, isError? }]; withParts false makes a run folder as every run before this change had
function checkWorld(calls, { withParts = true, lastPart = null } = {}) {
  const root = tmpRoot('cw' + (++nth)), home = root + '/home', logDir = root + '/log', dir = logDir + '/runs/' + RUN;
  fs.mkdirSync(home + '/records/projects/p', { recursive: true }); fs.mkdirSync(dir + '/out/parts', { recursive: true });
  fs.writeFileSync(dir + '/run.json', JSON.stringify({ v: 1, id: RUN, kind: 'sweep', start: SINCE }));
  const ops = OPS();
  fs.writeFileSync(dir + '/out/ops.json', JSON.stringify(ops, null, 1));
  if (withParts) SPLIT.forEach((idx, i) => fs.writeFileSync(dir + '/out/parts/0' + (i + 1) + '.json', JSON.stringify(lastPart && i === SPLIT.length - 1 ? lastPart : idx.map(j => ops[j]), null, 1)));
  else fs.rmSync(dir + '/out/parts', { recursive: true });
  const lines = []; let id = 0;
  for (const c of calls) {
    const tid = 'toolu_' + (++id);
    lines.push({ type: 'assistant', timestamp: new Date(Date.parse(SINCE) + c.atMs).toISOString(), message: { content: [{ type: 'tool_use', id: tid, name: 'mcp__claude-artifacts__db_write', input: { slug: SLUG, ops: c.ops } }] } });
    lines.push({ type: 'user', timestamp: new Date(Date.parse(SINCE) + c.atMs + 1000).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: tid, is_error: !!c.isError, content: [{ type: 'text', text: c.answer || 'ok' }] }] } });
  }
  fs.writeFileSync(home + '/records/projects/p/s.jsonl', lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  const far = new Date('2030-01-01T00:00:00Z'); fs.utimesSync(home + '/records/projects/p/s.jsonl', far, far);
  const check = (...args) => { const r = spawnSync(process.execPath, [process.env.NS_TEST_CHECK_WRITE || TOOLS + 'check-write.mjs', ...args], { encoding: 'utf8', env: Object.assign({}, process.env, { HOME: home, NS_RECORDS_ROOT: home + '/records/projects', NS_SWEEP_LOG: logDir }) });
    let json = null; try { json = JSON.parse(r.stdout); } catch (e) { json = null; } return { status: r.status, json, err: r.stderr, out: r.stdout }; };
  return { root, home, dir, check, ops };
}
const callOf = (ops, atMs, extra) => Object.assign({ ops, atMs }, extra || {});
const partCall = (k, atMs, extra) => callOf(SPLIT[k - 1].map(j => OPS()[j]), atMs, extra);

test('check --part: a part that was sent exactly is exact; the answer has part: n and the shape of today', () => {
  const c = checkWorld([partCall(1, 60000), partCall(2, 70000), partCall(3, 80000)]);
  for (const n of [1, 2, 3]) {
    const r = c.check('--run', RUN, '--part', String(n));
    assert.equal(r.status, 0, r.out + r.err);
    assert.equal(r.json.part, n); assert.equal(r.json.found, true); assert.equal(r.json.exact, true); assert.deepEqual(r.json.diff, []); assert.equal(r.json.refused, false);
    assert.equal(r.json.ops, SPLIT[n - 1].length); assert.equal(r.json.run, RUN); assert.ok(r.json.sentAt);
  }
});

test('check --part: one changed character is reported as a difference, exit 1', () => {
  const sent = OPS(); sent[1].data.title = 'Invented change twp';
  const c = checkWorld([partCall(1, 60000, { ops: [OPS()[0], sent[1]] })]);
  const r = c.check('--run', RUN, '--part', '1');
  assert.equal(r.status, 1); assert.equal(r.json.found, true); assert.equal(r.json.exact, false); assert.deepEqual(r.json.diff, ['differs: reviews/pr-9902-20261210T1000']); assert.equal(r.json.part, 1);
});

test('check --part: a part that was never sent is not found (exit 2); a part sent for another part\'s paths does not count', () => {
  const c = checkWorld([partCall(1, 60000)]);
  const r = c.check('--run', RUN, '--part', '2');
  assert.equal(r.status, 2); assert.equal(r.json.found, false); assert.match(r.json.note, /No db_write carrying/); assert.equal(r.json.part, 2);
  assert.equal(c.check('--run', RUN, '--part', '1').status, 0);
});

test('check --part: a refused part is reported as refused, exit 1, also when its ops are exact', () => {
  const c = checkWorld([partCall(1, 60000, { isError: true, answer: 'could not be parsed as JSON' })]);
  const r = c.check('--run', RUN, '--part', '1');
  assert.equal(r.status, 1); assert.equal(r.json.found, true); assert.equal(r.json.refused, true); assert.equal(r.json.exact, true); assert.match(r.json.answer, /could not be parsed/);
});

test('check --part: the newest call that carries the part is the one compared (a refused try, then an exact one)', () => {
  const c = checkWorld([partCall(1, 60000, { isError: true, answer: 'version moved' }), partCall(1, 90000)]);
  const r = c.check('--run', RUN, '--part', '1'); assert.equal(r.status, 0); assert.equal(r.json.refused, false); assert.equal(r.json.exact, true);
});

test('check --part: one call that carries ALL the ops (the old way) does not pass as any part', () => {
  const c = checkWorld([callOf(OPS(), 60000)]);
  for (const n of [1, 2, 3]) {
    const r = c.check('--run', RUN, '--part', String(n));
    assert.equal(r.status, 1, 'part ' + n); assert.equal(r.json.found, true); assert.equal(r.json.exact, false);
    assert.match(r.json.diff[0], /^count: sent 5, built /); assert.ok(r.json.diff.some(d => /^extra: /.test(d)));
  }
  assert.equal(c.check('--run', RUN).status, 1);   // and not as the whole either
});

test('check --part: a part number that does not exist, or a run with no parts, is a usage error (64)', () => {
  const c = checkWorld([partCall(1, 60000)]);
  for (const bad of ['0', '4', '9', 'x', '']) { const r = c.check('--run', RUN, '--part', bad); assert.equal(r.status, 64, 'part ' + JSON.stringify(bad)); }
  const old = checkWorld([callOf(OPS(), 60000)], { withParts: false });
  assert.equal(old.check('--run', RUN, '--part', '1').status, 64);
});

test('check --part with no number says so (64), at the end of the line or followed by another option; the first line of the tool is the node shebang', () => {
  const c = checkWorld([partCall(1, 60000)]);
  for (const args of [['--run', RUN, '--part'], ['--part', '--run', RUN], ['--run', RUN, '--part', '--since', SINCE]]) {
    const r = c.check(...args); assert.equal(r.status, 64, args.join(' ')); assert.equal(r.err.trim(), '--part needs a number', args.join(' ')); assert.equal(r.out, '');
  }
  assert.equal(fs.readFileSync(process.env.NS_TEST_CHECK_WRITE || TOOLS + 'check-write.mjs', 'utf8').split('\n')[0], '#!/usr/bin/env node');
});

// ---------- 8. check --run alone, with parts ----------
test('check --run alone with parts: every part exact gives one summary and exit 0', () => {
  const c = checkWorld([partCall(1, 60000), partCall(2, 70000), partCall(3, 80000)]);
  const r = c.check('--run', RUN);
  assert.equal(r.status, 0, r.out + r.err);
  assert.deepEqual(Object.keys(r.json), ['run', 'parts', 'exact']);
  assert.equal(r.json.run, RUN); assert.equal(r.json.exact, true);
  assert.deepEqual(r.json.parts, [1, 2, 3].map(n => ({ n, found: true, exact: true, refused: false })));
});

test('check --run alone with parts: a part that is missing, differs or was refused makes the whole not exact, and names it', () => {
  // missing part 2
  let c = checkWorld([partCall(1, 60000), partCall(3, 80000)]);
  let r = c.check('--run', RUN);
  assert.notEqual(r.status, 0); assert.equal(r.json.exact, false);
  assert.deepEqual(r.json.parts.map(p => [p.n, p.found, p.exact]), [[1, true, true], [2, false, false], [3, true, true]]);
  // a part that differs
  const sent = OPS(); sent[2].data.pr = 9999;
  c = checkWorld([partCall(1, 60000), callOf([sent[2]], 70000), partCall(3, 80000)]);
  r = c.check('--run', RUN); assert.notEqual(r.status, 0); assert.equal(r.json.exact, false);
  assert.deepEqual(r.json.parts.map(p => [p.n, p.found, p.exact, p.refused]), [[1, true, true, false], [2, true, false, false], [3, true, true, false]]);
  // a part that was refused
  c = checkWorld([partCall(1, 60000), partCall(2, 70000), partCall(3, 80000, { isError: true, answer: 'a version moved' })]);
  r = c.check('--run', RUN); assert.notEqual(r.status, 0); assert.equal(r.json.exact, false);
  assert.deepEqual(r.json.parts.map(p => [p.n, p.found, p.exact, p.refused]), [[1, true, true, false], [2, true, true, false], [3, true, true, true]]);
  // nothing was sent at all
  c = checkWorld([]); r = c.check('--run', RUN); assert.notEqual(r.status, 0); assert.equal(r.json.exact, false); assert.ok(r.json.parts.every(p => p.found === false));
});

test('check: the last part sent before an earlier part is not exact, whichever way it is asked (--part, or the whole)', () => {
  // order: part 3 at 60 s, part 2 at 70 s, part 1 at 80 s: every part is exact on its own, but the last one went first
  const c = checkWorld([partCall(3, 60000), partCall(2, 70000), partCall(1, 80000)]);
  const one = c.check('--run', RUN, '--part', '3');
  assert.equal(one.status, 1); assert.equal(one.json.found, true); assert.equal(one.json.exact, false);
  assert.deepEqual(one.json.diff, ['order: sent before part 1', 'order: sent before part 2']);
  assert.equal(c.check('--run', RUN, '--part', '2').status, 0, 'a part before the last is judged as before');
  const all = c.check('--run', RUN);
  assert.equal(all.status, 1); assert.equal(all.json.exact, false);
  assert.deepEqual(all.json.parts.map(p => [p.n, p.found, p.exact, p.refused]), [[1, true, true, false], [2, true, true, false], [3, true, false, false]]);
  // the right order is exact. (The records below also hold a resend of an earlier part that went through: the real database would refuse
  // such a resend, see the refused-resend test further down; here only the order rule is under test.)
  assert.equal(checkWorld([partCall(1, 60000), partCall(2, 70000), partCall(3, 80000)]).check('--run', RUN).status, 0);
  const again = checkWorld([partCall(1, 60000), partCall(2, 70000), partCall(3, 80000, { isError: true, answer: 'a version moved' }), partCall(1, 90000), partCall(2, 95000), partCall(3, 99000)]);
  assert.equal(again.check('--run', RUN).status, 0); assert.equal(again.check('--run', RUN, '--part', '3').status, 0);
  // the last part sent on its own (an earlier part never sent) is a "not found" for that earlier part, as before, and not an order fault of its own
  const alone = checkWorld([partCall(3, 80000)]);
  assert.equal(alone.check('--run', RUN, '--part', '3').status, 0);
  assert.equal(alone.check('--run', RUN).json.exact, false);
});

// ---------- 9. a run folder without parts: today's answer, unchanged ----------
test('check --run alone on a run folder without out/parts: today\'s answer, today\'s exit codes', () => {
  const c = checkWorld([callOf(OPS(), 60000)], { withParts: false });
  const r = c.check('--run', RUN);
  assert.equal(r.status, 0, r.out + r.err);
  assert.deepEqual(Object.keys(r.json), ['run', 'found', 'sentAt', 'ops', 'exact', 'diff', 'refused', 'answer']);
  assert.equal(r.json.found, true); assert.equal(r.json.exact, true); assert.equal(r.json.ops, 5); assert.deepEqual(r.json.diff, []); assert.equal('part' in r.json, false);
  const sent = OPS(); sent[3].data.list = [];
  const d = checkWorld([callOf(sent, 60000)], { withParts: false }).check('--run', RUN);
  assert.equal(d.status, 1); assert.deepEqual(d.json.diff, ['differs: state/queue']);
  const n = checkWorld([], { withParts: false }).check('--run', RUN);
  assert.equal(n.status, 2); assert.equal(n.json.found, false);
  const f = checkWorld([callOf(OPS(), 60000, { isError: true, answer: 'refused' })], { withParts: false }).check('--run', RUN);
  assert.equal(f.status, 1); assert.equal(f.json.refused, true);
});

test('check --ops --since: unchanged', () => {
  const c = checkWorld([callOf(OPS(), 60000)], { withParts: false });
  fs.writeFileSync(c.root + '/ops.json', JSON.stringify(OPS()));
  const r = c.check('--ops', c.root + '/ops.json', '--since', SINCE);
  assert.equal(r.status, 0); assert.equal(r.json.exact, true); assert.equal(r.json.run, null); assert.equal('part' in r.json, false);
});

// ---------- the day record and the Now line read the same check (tools/now.mjs reviewsWrite) ----------
test('reviewsWrite (the Now line and the day record) says what the parts came to: ok, differs, refused, none', async () => {
  const { reviewsWrite } = await import((process.env.NS_TEST_TOOLS ? process.env.NS_TEST_TOOLS + '/' : TOOLS) + 'now.mjs');
  const say = c => { const was = { H: process.env.HOME, N: process.env.NS_ROOT, R: process.env.NS_RECORDS_ROOT }; process.env.HOME = c.home; process.env.NS_ROOT = c.root; process.env.NS_RECORDS_ROOT = c.home + '/records/projects';
    fs.writeFileSync(c.root + '/config.json', JSON.stringify(CFG));
    try { return reviewsWrite(RUN); } finally { process.env.HOME = was.H; if (was.R === undefined) delete process.env.NS_RECORDS_ROOT; else process.env.NS_RECORDS_ROOT = was.R; if (was.N === undefined) delete process.env.NS_ROOT; else process.env.NS_ROOT = was.N; } };
  assert.equal(say(checkWorld([partCall(1, 60000), partCall(2, 70000), partCall(3, 80000)])), 'ok');
  assert.equal(say(checkWorld([partCall(1, 60000), partCall(2, 70000)])), 'differs', 'the last part never went out');
  assert.equal(say(checkWorld([partCall(1, 60000), partCall(2, 70000), partCall(3, 80000, { isError: true, answer: 'a version moved' })])), 'refused');
  const sent = OPS(); sent[2].data.pr = 1;
  assert.equal(say(checkWorld([partCall(1, 60000), callOf([sent[2]], 70000), partCall(3, 80000)])), 'differs');
  assert.equal(say(checkWorld([])), 'none');
  assert.equal(say(checkWorld([callOf(OPS(), 60000)], { withParts: false })), 'ok', 'a run from before parts is read as it was');
});

// ---------- 10. some parts landed, the last did not ----------
test('only some parts landed: the next run is told --landed no, plans and builds again; nothing throws and the new review ids differ', () => {
  const nums = SIX.slice(0, 3);
  const w = planned('half', nums, () => 3); build(w);
  const first = opsOf(w).filter(isReview).map(o => o.path);
  assert.equal(w.read('out/parts/01.json').length >= 1, true);
  assert.equal(w.sweep('done', '--run', w.run, '--written', 'no').status, 0);   // the last part never landed
  const st = JSON.parse(fs.readFileSync(w.logDir + '/sweep-state.json', 'utf8'));
  assert.equal(st.pending, w.run);   // the next sweep must ask the page
  // the pending run is from an earlier time (a real next run starts hours later, so its review ids carry a newer stamp)
  const old = 'run-20261209T220000';
  fs.renameSync(w.logDir + '/runs/' + w.run, w.logDir + '/runs/' + old);
  const oldIds = first.map(p => p.replace(/-\d{8}T\d{4}$/, '-20261209T2200'));
  st.pending = old; fs.writeFileSync(w.logDir + '/sweep-state.json', JSON.stringify(st));
  // the next run: start, the open list again, plan without --landed refuses; with --landed no it goes on
  const s = w.sweep('start', '--kind', 'sweep', '--offline'); assert.equal(s.status, 0, s.err); assert.equal(s.json.pendingRun, old);
  w.run = s.json.run; w.dir = w.logDir + '/runs/' + w.run;
  w.put('prs.json', { is_last_page: true, pull_requests: nums.map(prRow) }); w.put('walked.json', []); w.put('asked-answer.json', []);
  const refused = w.sweep('plan', '--run', w.run); assert.notEqual(refused.status, 0); assert.match(refused.err, /--landed/);
  const p = w.sweep('plan', '--run', w.run, '--landed', 'no'); assert.equal(p.status, 0, p.err);
  assert.deepEqual(p.json.picks.map(k => k.pr).sort(), nums, 'the work is done again: nothing was remembered as reviewed');
  for (const n of nums) w.put('pr-' + n + '/walk.json', walkOf(n, 3));
  const b = build(w);
  const again = opsOf(w).filter(isReview).map(o => o.path);
  assert.equal(again.length, 3); assert.equal(b.json.parts.length >= 2, true);
  assert.equal(again.filter(id => oldIds.includes(id)).length, 0, 'none of the new review ids equals one the half-landed run could have written');
  assert.ok(again.every(id => id.endsWith('-' + w.run.slice(4, 17))));
  assert.deepEqual(partOps(w).flat(), opsOf(w));
});

// ---------- 10b. a second build of the same run writes the same review parts ----------
// The page's database refuses a second write of a document that exists unless it carries ifVersion, and a review document is new, so a review part
// that is on the page can never be sent again. When the last part is refused because a version moved, the recipe builds again with the new versions;
// the review parts that build writes must then be the very ones already sent. reviewedAt (the one time inside a review) is therefore the time of the
// run's FIRST build, kept in out/first-build.json. Everything else that uses the clock (runs/<id> end, news, seconds) lives in the last part.
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const partBytes = w => (partFiles(w) || []).map(f => fs.readFileSync(w.dir + '/out/parts/' + f, 'utf8'));
test('two builds of one run, a pause and other versions between them: the review part files are byte for byte equal, the last part differs, runs/<id> only in the last', () => {
  const w = planned('twice', SIX, () => 3);
  build(w, '--versions', 'queue=2,news=2,meta=2');
  const first = partBytes(w), opsFirst = opsOf(w);
  sleep(1200);
  build(w, '--versions', 'queue=3,news=3,meta=3');
  const second = partBytes(w);
  assert.equal(second.length, first.length); assert.equal(first.length, 4);
  for (let i = 0; i < 3; i++) assert.equal(second[i], first[i], 'review part ' + (i + 1) + ' is byte for byte what the first build wrote');
  assert.notEqual(second[3], first[3], 'the last part differs');
  const lastA = JSON.parse(first[3]), lastB = JSON.parse(second[3]);
  assert.equal(lastA.find(o => o.path === 'state/queue').ifVersion, 2); assert.equal(lastB.find(o => o.path === 'state/queue').ifVersion, 3);
  const endA = lastA.find(o => o.path === 'runs/' + w.run).data.end, endB = lastB.find(o => o.path === 'runs/' + w.run).data.end;
  assert.notEqual(endA, endB, 'the end of the run is the time of the last build');
  assert.deepEqual(partOps(w).flat(), opsOf(w));
  assert.ok(!partOps(w).slice(0, -1).some(p => p.some(o => o.path === 'runs/' + w.run)), 'runs/<id> only in the last part');
  // the reviews carry the time of the first build: one time for all, the same as the first build's
  const at = opsOf(w).filter(isReview).map(o => o.data.reviewedAt);
  assert.ok(at.every(t => t === at[0] && /^\d{4}-\d\d-\d\dT/.test(t)), 'one time for every review: ' + at);
  assert.deepEqual(opsFirst.filter(isReview).map(o => o.data.reviewedAt), at);
  assert.ok(Date.parse(endB) - Date.parse(at[0]) >= 1000, 'the second build was really later');
  // the kept time is written once, by the first build, and never again (a build that rewrote it with the current time would pass everything above
  // on two builds, and break the review parts on a third)
  assert.equal(w.read('out/first-build.json').at, at[0], 'the file still holds the first build\'s time after the second build');
  sleep(1100);
  build(w, '--versions', 'queue=4,news=4,meta=4');
  assert.equal(w.read('out/first-build.json').at, at[0], 'and after a third build');
  const third = partBytes(w);
  for (let i = 0; i < 3; i++) assert.equal(third[i], first[i], 'review part ' + (i + 1) + ' is still byte for byte the first build\'s after a third build');
});

test('the first-build time is kept in one small file in out/, and a first build\'s reviews carry exactly that time', () => {
  const w = planned('stamp', SIX.slice(0, 2), () => 3);
  const before = Date.now(); build(w); const after = Date.now();
  const f = w.read('out/first-build.json');
  assert.deepEqual(Object.keys(f), ['at']); assert.ok(Date.parse(f.at) >= before - 1000 && Date.parse(f.at) <= after + 1000);
  const rev = opsOf(w).filter(isReview); assert.equal(rev.length, 2);
  assert.ok(rev.every(o => o.data.reviewedAt === f.at));
});

test('a damaged first-build file: build still works and uses the current time; it never throws', () => {
  for (const [name, junk] of [['garbage', '{ not json'], ['empty', ''], ['wrongshape', '{"at":"yesterday"}'], ['array', '[1,2]'], ['number', '12']]) {
    const w = planned('dmg' + name, SIX.slice(0, 2), () => 3);
    build(w); const was = w.read('out/first-build.json').at;
    fs.writeFileSync(w.dir + '/out/first-build.json', junk);
    sleep(1100);
    const before = Date.now();
    build(w);   // build() asserts exit 0
    const rev = opsOf(w).filter(isReview);
    assert.equal(rev.length, 2, name);
    assert.ok(rev.every(o => Date.parse(o.data.reviewedAt) >= before - 1000), name + ': the current time, not the first one');
    assert.notEqual(rev[0].data.reviewedAt, was, name);
    assert.deepEqual(partOps(w).flat(), opsOf(w), name);
  }
});

test('the first-build file is a directory (unreadable): build still works', () => {
  const w = planned('dmgdir', SIX.slice(0, 2), () => 3);
  fs.mkdirSync(w.dir + '/out/first-build.json', { recursive: true });
  const r = w.sweep('build', '--run', w.run);
  assert.equal(r.status, 0, r.err + r.out); assert.equal(opsOf(w).filter(isReview).length, 2);
});

// ---------- 10c. the version-moved story, on made-up records ----------
// Parts 1 and 2 (reviews) go out and are exact; the last part is refused (a version moved); the run builds again with the new versions: the review
// parts are the very same files, the last part is new. The earlier parts are NOT sent again (the database would refuse a second write of a document that
// exists). check-write --part for each earlier part still says exact WITHOUT a new call, and the last part sent again and accepted makes the whole exact.
test('version moved: the earlier parts stay exact without a new call, the last part sent again is accepted, the whole is exact (exit 0), the order rule does not fire', () => {
  const refusedLast = partCall(3, 80000, { isError: true, answer: 'ifVersion mismatch on state/queue' });
  // before the second build: the earlier parts are exact, the last one is refused
  const c0 = checkWorld([partCall(1, 60000), partCall(2, 70000), refusedLast]);
  for (const n of [1, 2]) { const r = c0.check('--run', RUN, '--part', String(n)); assert.equal(r.status, 0); assert.equal(r.json.exact, true); }
  assert.equal(c0.check('--run', RUN, '--part', '3').json.refused, true);
  // after the second build (new version in the last part file) and the last part sent again
  const newLast = OPS().slice(3); newLast[0].ifVersion = 5;
  const c = checkWorld([partCall(1, 60000), partCall(2, 70000), refusedLast, callOf(newLast, 120000)], { lastPart: newLast });
  for (const n of [1, 2]) { const r = c.check('--run', RUN, '--part', String(n)); assert.equal(r.status, 0, 'part ' + n); assert.equal(r.json.exact, true); assert.equal(r.json.refused, false); assert.deepEqual(r.json.diff, []); }
  const last = c.check('--run', RUN, '--part', '3');
  assert.equal(last.status, 0, last.out); assert.equal(last.json.exact, true); assert.equal(last.json.refused, false); assert.deepEqual(last.json.diff, [], 'no order: line');
  const all = c.check('--run', RUN);
  assert.equal(all.status, 0, all.out); assert.equal(all.json.exact, true);
  assert.deepEqual(all.json.parts, [1, 2, 3].map(n => ({ n, found: true, exact: true, refused: false })));
});

test('a refused resend of an earlier part after its good call: the newest call counts, so that part and the run read as refused and not exact (never exact by mistake)', () => {
  // Part 1 and 2 are sent and accepted, the last part is refused, then part 1 is sent AGAIN by mistake and the database refuses it (the document exists).
  // The code's rule is "the newest call that carries the part is the one judged". So part 1 prints: found true, diff [] (its ops are the built ones),
  // refused TRUE, exit 1; the summary's top exact is false and its exit is 1, although part 1 is on the page and good.
  // Why that is safe: the only harmful wrong answer is "exact" for a write that did not go through. Here the wrong answer is the cautious one ("not
  // exact" for a write that did): the recipe goes on with --written no, the next run asks the page whether runs/<id> is there (it is, the last part landed: plan --landed yes, and it settles; had the last part not landed: --landed no, and it does the work again); nothing
  // is lost and no false record is made. The part is not called bad for its content (diff is empty, only refused is true), and the other parts keep their rows.
  const c = checkWorld([partCall(1, 60000), partCall(2, 70000), partCall(3, 80000, { isError: true, answer: 'a version moved' }),
    partCall(1, 90000, { isError: true, answer: 'document exists: ifVersion needed' }), partCall(3, 100000)]);
  const p1 = c.check('--run', RUN, '--part', '1');
  assert.equal(p1.status, 1); assert.equal(p1.json.found, true); assert.deepEqual(p1.json.diff, []); assert.equal(p1.json.refused, true);
  assert.equal(c.check('--run', RUN, '--part', '2').status, 0, 'part 2 is judged on its own newest call');
  const all = c.check('--run', RUN);
  assert.equal(all.status, 1); assert.equal(all.json.exact, false);
  assert.deepEqual(all.json.parts.map(p => [p.n, p.found, p.exact, p.refused]), [[1, true, true, true], [2, true, true, false], [3, true, true, false]]);
  assert.deepEqual(c.check('--run', RUN, '--part', '3').json.diff, [], 'the last part was sent after that refused resend: no order fault of its own');
  // a refused resend AFTER the last part's good call: the order rule fires too; the run is not exact either way
  const late = checkWorld([partCall(1, 60000), partCall(2, 70000), partCall(3, 80000), partCall(1, 90000, { isError: true, answer: 'document exists' })]);
  const lr = late.check('--run', RUN); assert.equal(lr.status, 1); assert.equal(lr.json.exact, false);
});
