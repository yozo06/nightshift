// Tests for how the script's list of his threads and the reviewers' answer become reviews/<id>.yours[] (page version 15,
// contracts/reviews-stay-true.md section 2): buildReview in tools/lib.mjs, reviewTexts, the workflow's prompts, and the whole
// way from `said` to `build`.   node --test tests/mac/yours-merge.test.mjs
// Invented names, comments and a throwaway git repo only. The fixtures are loaded unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { world, fix, git, tmpRoot, TOOLS, HERE, OWNER, OWNER_NAME, OWNER_SLUG, CFG } from './sweep-harness.mjs';
import { buildReview, reviewTexts, makeGate } from '../../tools/lib.mjs';

// ---------- a one-commit change, so buildReview has something to read ----------
const root = tmpRoot('merge'), repo = root + '/repo';
fs.mkdirSync(repo, { recursive: true });
git(repo, 'init', '-q', '-b', 'beta'); fs.writeFileSync(repo + '/a.txt', 'one\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base');
const BASE = git(repo, 'rev-parse', 'HEAD'); fs.writeFileSync(repo + '/a.txt', 'one\ntwo\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'change');
const HEAD = git(repo, 'rev-parse', 'HEAD');
const NAMES = ['Mira Vance', 'Quill Rowan', 'mira.vance'].concat(OWNER);
const gate = makeGate(NAMES);

// the script's list: 6 threads. 1, 2, 3 have a reply (1 and 3 may be answered by post, 2 may not); 4 has none; 5 has none and may not be answered; 6 has a reply, no first id
const LIST = () => ({ v: 1, pr: 9002, partial: false, more: 0, threads: [
  { n: 1, point: 'Please handle the empty list here.', where: 'src/A.hs:12', reply: true, replyAt: '2026-12-07T10:30:00.000Z', resolved: false, first: 101, offer: true },
  { n: 2, point: 'Why is this a Text?', where: 'general', reply: true, replyAt: '2026-12-07T10:35:00.000Z', resolved: false, first: 102, offer: false },
  { n: 3, point: 'Add a test for this.', where: 'src/B.hs:7', reply: true, replyAt: '2026-12-07T10:40:00.000Z', resolved: true, first: 103, offer: false },
  { n: 4, point: 'Nobody answered this.', where: 'src/C.hs:1', reply: false, replyAt: null, resolved: false, first: 104, offer: true },
  { n: 5, point: 'A thread that came by order.', where: 'general', reply: false, replyAt: null, resolved: false, first: null, offer: false },
] });
const ANS = () => [
  { number: 1, result: 'not_settled', reason: 'The reply says it cannot be empty but the caller can pass an empty list.', draft: 'Thanks. The caller on line 40 can pass an empty list. Could we return early here?', sure: 'likely' },
  { number: 2, result: 'holds', reason: 'The reply is right: the value is shown to people.', sure: 'checked' },
  { number: 3, result: 'fixed', reason: 'The new commit adds the test.', sure: 'checked' },
];
const WALKOF = yours => ({ verdict: 'approve', verdictLine: 'Fine.', summary: 'A change.', spots: [], others: [], notChecked: [], yours });
const build = (list, answer, extra) => buildReview({ repo, pr: 9002, base: BASE, head: HEAD, gate, walk: Object.assign(WALKOF(answer), extra && extra.walk), yours: list,
  meta: { title: 'Change', target: 'main', updatedAt: '2026-12-08T00:00:00Z', reviewedAt: '2026-12-08T01:00:00Z', author: 'Quill Rowan' } });
const SCRIPT_ONLY = ['point', 'state', 'where', 'result', 'thread', 'link'];

test('a good answer: the script decides the threads and the places, the reviewers add result, reason, draft and sure', () => {
  const { doc } = build(LIST(), ANS());
  assert.equal(doc.yours.length, 5);
  const [a, b, c, d, e] = doc.yours;
  assert.deepEqual(Object.keys(a), ['point', 'state', 'where', 'result', 'sure', 'reason', 'draft', 'thread', 'link']);
  assert.deepEqual([a.point, a.where, a.state, a.result, a.sure, a.thread], ['Please handle the empty list here.', 'src/A.hs:12', 'open', 'not_settled', 'likely', 101]);
  assert.match(a.draft, /return early/); assert.match(a.reason, /^The reply says/);
  assert.equal(a.link, doc.url + '?commentId=101');
  assert.equal(doc.url, CFG.prLinkBase + '9002/overview');
  assert.deepEqual([b.state, b.result, b.sure, 'thread' in b, b.link], ['answered', 'holds', 'checked', false, doc.url + '?commentId=102']);
  assert.deepEqual([c.state, c.result, 'thread' in c], ['fixed', 'fixed', false]);
  assert.deepEqual([d.state, d.result, 'reason' in d, 'draft' in d, 'sure' in d, d.thread], ['open', 'no_reply', false, false, false, 104]);
  assert.deepEqual([e.state, e.result, 'link' in e, 'thread' in e], ['open', 'no_reply', false, false]);
  assert.equal('yoursUnchecked' in doc, false); assert.equal('yoursPartial' in doc, false); assert.equal('yoursMore' in doc, false);
  for (const x of doc.yours) assert.equal('note' in x, false);
  // page version 14 reads point, state, where
  for (const x of doc.yours) { assert.equal(typeof x.point, 'string'); assert.ok(['open', 'answered', 'fixed'].includes(x.state)); assert.equal(typeof x.where, 'string'); }
});

test('an answer that tries to supply thread, link, where, point or state is ignored', () => {
  const ans = ANS().map(x => Object.assign({}, x, { thread: 999, link: 'https://evil.example.invalid/x', where: 'src/Evil.hs:1', point: 'Something else', state: 'fixed', link2: 1 }));
  const { doc } = build(LIST(), ans);
  const [a, b, c] = doc.yours;
  assert.deepEqual([a.thread, a.where, a.point, a.state], [101, 'src/A.hs:12', 'Please handle the empty list here.', 'open']);
  assert.equal('thread' in b, false); assert.equal(b.where, 'general'); assert.equal(c.state, 'fixed');
  assert.ok(doc.yours.every(x => !x.link || x.link.startsWith(doc.url + '?commentId=')));
  assert.equal(JSON.stringify(doc.yours).includes('evil'), false);
  // a thread number given as "thread" instead of "number" is a missing number: the whole answer is refused
  const wrongKey = build(LIST(), ANS().map(({ number, ...x }) => Object.assign({ thread: number }, x)));
  assert.equal(wrongKey.doc.yoursUnchecked, true);
});

test('a count that differs, or a number that is missing, repeated or out of range, refuses the whole answer', () => {
  const bad = {
    'fewer entries': ANS().slice(0, 2),
    'more entries': ANS().concat([{ number: 4, result: 'fixed', reason: 'x', sure: 'checked' }]),
    'a number repeated': [ANS()[0], ANS()[1], Object.assign({}, ANS()[2], { number: 2 })],
    'a number missing, another out of range': [ANS()[0], ANS()[1], Object.assign({}, ANS()[2], { number: 9 })],
    'a number of 0': [ANS()[0], ANS()[1], Object.assign({}, ANS()[2], { number: 0 })],
    'a number with no value': [ANS()[0], ANS()[1], { result: 'fixed', reason: 'x', sure: 'checked' }],
    'a number of a thread that has no reply': [ANS()[0], ANS()[1], Object.assign({}, ANS()[2], { number: 4 })],
    'an entry that is not an object': [ANS()[0], ANS()[1], 'text'],
    'no answer at all': undefined,
    'an answer that is not a list': { 1: 'x' },
    'the old shape (point, state, where, note)': [{ point: 'p', state: 'fixed', where: 'general', note: 'n' }, { point: 'p', state: 'fixed', where: 'general', note: 'n' }, { point: 'p', state: 'fixed', where: 'general', note: 'n' }],
  };
  for (const [name, ans] of Object.entries(bad)) {
    const { doc } = build(LIST(), ans);
    assert.equal(doc.yoursUnchecked, true, name);
    assert.equal(doc.yours.length, 5, name);
    for (const x of doc.yours) {
      assert.deepEqual(Object.keys(x).filter(k => !SCRIPT_ONLY.includes(k)), [], name + ': script fields only');
      if (x.result !== undefined) assert.equal(x.result, 'no_reply', name);
      assert.equal(x.state, 'open', name);
    }
    assert.equal(doc.yours[0].thread, 101, name); assert.equal(doc.yours[3].result, 'no_reply', name);
  }
});

test('nothing to judge: an empty answer is fine; an answer for nothing is refused; no list at all gives no entries', () => {
  const noReplies = LIST(); noReplies.threads = noReplies.threads.filter(t => !t.reply);
  let { doc } = build(noReplies, []); assert.equal('yoursUnchecked' in doc, false); assert.equal(doc.yours.length, 2);
  ({ doc } = build(noReplies, undefined)); assert.equal('yoursUnchecked' in doc, false);
  ({ doc } = build(noReplies, ANS())); assert.equal(doc.yoursUnchecked, true);
  // no list from the script (said was not run): the reviewers' answer cannot make threads by itself
  ({ doc } = build(undefined, ANS())); assert.equal('yours' in doc, false); assert.equal('yoursUnchecked' in doc, false);
  ({ doc } = build({ threads: 'x' }, ANS())); assert.equal('yours' in doc, false);
  ({ doc } = build({ threads: [null, 7, { n: 'x' }] }, [])); assert.equal('yours' in doc, false);
});

test('a draft on a result that is not not_settled is dropped; a reason stays; not_settled with no draft carries none', () => {
  const ans = ANS(); ans[1].draft = 'Please reconsider.'; ans[2].draft = 'And this too.'; delete ans[0].draft;
  const { doc } = build(LIST(), ans);
  assert.equal('draft' in doc.yours[0], false); assert.equal(doc.yours[0].result, 'not_settled');
  assert.equal('draft' in doc.yours[1], false); assert.equal('draft' in doc.yours[2], false);
  assert.ok(doc.yours[1].reason && doc.yours[2].reason);
});

test('state is derived from the result: fixed to fixed, holds to answered, everything else to open', () => {
  const states = {};
  for (const result of ['fixed', 'holds', 'not_settled']) {
    const ans = ANS(); ans[0].result = result; if (result !== 'not_settled') delete ans[0].draft;
    states[result] = build(LIST(), ans).doc.yours[0].state;
  }
  assert.deepEqual(states, { fixed: 'fixed', holds: 'answered', not_settled: 'open' });
  // an unknown or missing result for one thread: that entry shows its script fields (open), the others keep their results
  for (const result of ['maybe', undefined, 'FIXED', 'no_reply', 5]) {
    const ans = ANS(); ans[0].result = result;
    const { doc } = build(LIST(), ans);
    assert.equal(doc.yours[0].state, 'open'); assert.equal('result' in doc.yours[0], false, String(result)); assert.equal('reason' in doc.yours[0], false); assert.equal('draft' in doc.yours[0], false);
    assert.equal(doc.yours[1].result, 'holds'); assert.equal('yoursUnchecked' in doc, false);
  }
  // sure that is not one of the three is likely
  const ans = ANS(); ans[1].sure = 'definitely';
  assert.equal(build(LIST(), ans).doc.yours[1].sure, 'likely');
});

test('texts over their caps are cut: point 400, where 200, reason 300, draft 600', () => {
  const long = n => ('A sentence of some words. ').repeat(Math.ceil(n / 5));
  const list = LIST(); list.threads[0].point = long(2000); list.threads[0].where = 'src/' + 'd/'.repeat(300) + 'F.hs:1';
  const ans = ANS(); ans[0].reason = long(1000); ans[0].draft = long(3000);
  const { doc } = build(list, ans), a = doc.yours[0];
  assert.ok(a.point.length > 0 && a.point.length <= 400, 'point ' + a.point.length);
  assert.ok(a.where.length > 0 && a.where.length <= 200, 'where ' + a.where.length);
  assert.ok(a.reason.length > 0 && a.reason.length <= 300, 'reason ' + a.reason.length);
  assert.ok(a.draft.length > 0 && a.draft.length <= 600, 'draft ' + a.draft.length);
  // a long text ends at a whole sentence when that keeps half of it
  assert.ok(a.draft.endsWith('words.'));
});

test('more than eight threads in the list: eight at most; yoursMore and yoursPartial come from the script', () => {
  const list = LIST(); list.more = 3; list.threads = Array.from({ length: 11 }, (_, i) => ({ n: i + 1, point: 'Point ' + (i + 1) + '.', where: 'general', reply: false, resolved: false, first: 2000 + i, offer: false }));
  let { doc } = build(list, []);
  assert.equal(doc.yours.length, 8); assert.equal(doc.yoursMore, 3);
  assert.deepEqual(doc.yours.map(x => x.point), Array.from({ length: 8 }, (_, i) => 'Point ' + (i + 1) + '.'));
  for (const bad of [0, -1, 1.5, '3', null, undefined]) { const l = LIST(); l.more = bad; assert.equal('yoursMore' in build(l, ANS()).doc, false, String(bad)); }
  for (const bad of ['true', 1, null]) { const l = LIST(); l.partial = bad; assert.equal('yoursPartial' in build(l, ANS()).doc, false, String(bad)); }
  const p = LIST(); p.partial = true; p.threads.forEach(t => { t.offer = false; });
  ({ doc } = build(p, ANS()));
  assert.equal(doc.yoursPartial, true);
  assert.equal(doc.yours.some(x => x.result === 'no_reply'), false, 'cut short: never no_reply');
  assert.equal(doc.yours.some(x => 'thread' in x), false);
  assert.deepEqual(doc.yours.slice(0, 3).map(x => x.result), ['not_settled', 'holds', 'fixed']);   // threads with a reply are still judged
  assert.deepEqual(['result' in doc.yours[3], 'result' in doc.yours[4]], [false, false]);
});

test('every prose field of review-threads.json and review-threads-flags.json is in reviewTexts, and nothing else of his is', () => {
  for (const f of ['review-threads.json', 'review-threads-flags.json']) {
    const doc = fix(f), texts = reviewTexts(doc);
    assert.ok(doc.yours.length > 0);
    for (const [i, x] of doc.yours.entries()) for (const k of ['point', 'where', 'reason', 'draft']) if (k in x) assert.ok(texts.includes(x[k]), f + ' yours[' + i + '].' + k);
    for (const x of doc.yours) for (const k of ['link', 'thread', 'state', 'result', 'sure']) if (k in x) assert.equal(texts.includes(x[k]), false, k + ' is not a text');
    // a text that is not a string would break the last check: every item is a string
    assert.ok(texts.every(t => typeof t === 'string'));
  }
  // and the old shape's note is no longer read (it is never written)
  const old = fix('review-threads-old.json'), texts = reviewTexts(old);
  assert.equal(texts.includes(old.yours[0].note), false); assert.ok(texts.includes(old.yours[0].point));
});

test('an invented name planted in a draft, a reason, a point or a where is caught by the last check, and cleaned on the way in', () => {
  for (const k of ['draft', 'reason', 'point', 'where']) {
    const doc = fix('review-threads.json'); doc.yours[0][k] = 'Please ask Mira Vance about this.';
    const left = [...new Set(reviewTexts(doc).flatMap(t => gate.dirty(t)))];
    assert.deepEqual(left, ['name'], k);
  }
  // the same texts without a name pass the last check: the fixture is clean
  for (const f of ['review-threads.json', 'review-threads-flags.json', 'review-threads-old.json']) assert.deepEqual(reviewTexts(fix(f)).flatMap(t => gate.dirty(t)), [], f);
  // buildReview replaces the name before it ever reaches the check
  const list = LIST(); list.threads[0].point = 'Mira Vance said this was fine.'; list.threads[0].where = 'src/Mira Vance.hs:1';
  const ans = ANS(); ans[0].reason = 'The reply from Mira Vance is wrong.'; ans[0].draft = 'Mira Vance, could we return early here?';
  const { doc, hits } = build(list, ans);
  assert.equal(JSON.stringify(doc.yours).includes('Mira'), false); assert.equal(JSON.stringify(doc.yours).includes('Vance'), false);
  assert.ok(hits.get('name') >= 4);
  assert.deepEqual(reviewTexts(doc).flatMap(t => gate.dirty(t)), []);
  assert.ok(doc.notChecked.some(n => /privacy filter replaced/.test(n)));
});

test('the old-shape review still reads as version 14 does (point, state, where, note) and the new documents keep those three', () => {
  const old = fix('review-threads-old.json');
  for (const x of old.yours) { assert.ok(['open', 'answered', 'fixed'].includes(x.state)); assert.equal(typeof x.point, 'string'); assert.equal(typeof x.where, 'string'); }
  for (const f of ['review-threads.json', 'review-threads-flags.json']) for (const x of fix(f).yours) assert.ok(['open', 'answered', 'fixed'].includes(x.state) && x.point && x.where);
});

// ---------- the whole way: comments answer, said, walk, build ----------
const ME = { author: OWNER_NAME, author_slug: OWNER_SLUG }, THEM = { author: 'Mira Vance', author_slug: 'mira.vance_example.invalid' };
test('said then build: the review document carries the merged entries; the run keeps its one write', () => {
  const w = world('e2e'); w.start();
  const base = git(w.repo, 'rev-parse', 'HEAD'); fs.writeFileSync(w.repo + '/a.txt', 'a\nb\n'); git(w.repo, 'add', '-A'); git(w.repo, 'commit', '-q', '-m', 'change');
  const head = git(w.repo, 'rev-parse', 'HEAD'), run = w.read('run.json');
  w.put('plan.json', { run: w.run, kind: 'sweep', start: run.start, truncated: false, orderByUpdate: true, open: 1, mine: 0, waiting: 0, room: 6, more: false, odd: [], synced: [],
    picks: [{ pr: 9002, why: 'new', rank: 1, title: 'Change', author: 'Quill Rowan', target: 'main', base, head, files: 1, ins: 1, del: 0, code: 1, test: 0, approvals: 0, updatedAt: run.start, round: 1, follow: false }],
    queue: [{ pr: 9002, title: 'Change', author: 'Quill Rowan', updatedAt: run.start, review: 'none', note: '', yourState: 'approved' }] });
  w.put('prs.json', { pull_requests: [{ id: 9002, author: 'Quill Rowan', author_slug: 'quill.rowan_example.invalid' }] });
  w.put('names.json', NAMES);
  fs.mkdirSync(w.dir + '/pr-9002', { recursive: true });
  const T = Date.parse('2026-12-07T10:00:00Z');
  const comments = [
    Object.assign({ id: 101, text: 'Please handle the empty list here.', depth: 0, anchor_path: 'a.txt', anchor_line: 2, created_date: T }, ME),
    Object.assign({ id: 102, parent_id: 101, text: 'It cannot be empty.', depth: 1, created_date: T + 6e4 }, THEM),
    Object.assign({ id: 103, text: 'Nobody answered this one.', depth: 0, created_date: T + 12e4 }, ME),
  ];
  const f = w.put('pr-9002/comments-answer.json', { comments });
  assert.equal(w.sweep('said', '--run', w.run, '--pr', '9002', '--from', f).status, 0);
  // the reviewers' walk: an honest answer for thread 1 (it has the reply) and a name planted in the reason
  w.put('pr-9002/walk.json', WALKOF([{ number: 1, result: 'not_settled', reason: 'Mira Vance says it cannot be empty, but a caller can pass one.', draft: 'Could a caller pass an empty list here?', sure: 'question', thread: 555 }]));
  const b = w.sweep('build', '--run', w.run); assert.equal(b.status, 0, b.err + b.out);
  if (fs.existsSync(w.dir + '/pr-9002/build-error.txt')) assert.fail(fs.readFileSync(w.dir + '/pr-9002/build-error.txt', 'utf8'));
  const ops = w.read('out/ops.json'), review = ops.find(o => o.path.startsWith('reviews/pr-9002')).data;
  assert.equal(review.yours.length, 2);
  assert.equal(review.yours[0].result, 'not_settled'); assert.equal(review.yours[0].thread, 101); assert.equal(review.yours[0].sure, 'question');
  assert.equal(review.yours[0].link, review.url + '?commentId=101');
  assert.equal(JSON.stringify(review.yours).includes('Vance'), false);
  assert.equal(review.yours[1].result, 'no_reply'); assert.equal(review.yours[1].thread, 103);
  assert.equal('yoursUnchecked' in review, false);
  assert.equal(ops.filter(o => o.path.startsWith('reviews/')).length, 1);   // the run still writes in one call: the same ops list, the same paths
  assert.deepEqual(ops.map(o => o.path).filter(p => !p.startsWith('reviews/')), ['state/queue', 'state/news', 'meta/review', 'runs/' + w.run]);
  const q = ops.find(o => o.path === 'state/queue').data.list[0]; assert.equal(q.yourState, 'approved');
  // the same walk with a draft from a model that answered for the wrong thread: refused, and the build still lands
  w.put('pr-9002/walk.json', WALKOF([{ number: 2, result: 'fixed', reason: 'x', sure: 'checked' }]));
  const b2 = w.sweep('build', '--run', w.run); assert.equal(b2.status, 0, b2.err);
  const r2 = w.read('out/ops.json').find(o => o.path.startsWith('reviews/pr-9002')).data;
  assert.equal(r2.yoursUnchecked, true); assert.equal(r2.yours[0].result, undefined); assert.equal(r2.yours[0].thread, 101);
});
