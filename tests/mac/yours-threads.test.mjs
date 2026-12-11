// Tests for the script's own list of the owner's comment threads (page version 15, contracts/reviews-stay-true.md section 2):
// `sweep.mjs said` writes yours.json beside yours.txt. Real runs of the tool in a throwaway world with invented comments.
//   node --test tests/mac/yours-threads.test.mjs
// NS_TEST_SWEEP: a deliberately broken copy of sweep.mjs (it must sit beside lib.mjs), to prove these tests can fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { world, OWNER_SLUG, OWNER_NAME } from './sweep-harness.mjs';

const ME = { author: OWNER_NAME, author_slug: OWNER_SLUG }, THEM = { author: 'Mira Vance', author_slug: 'mira.vance_example.invalid' }, AUTHOR = { author: 'Quill Rowan', author_slug: 'quill.rowan_example.invalid' };
const T0 = Date.parse('2026-12-07T10:00:00Z'), MIN = 60000;
// one comment as the connector lists it: who, text, and what the case needs (id, parent_id, depth, anchor, resolved, minutes after T0)
const c = (who, text, o) => Object.assign({ author: who.author, author_slug: who.author_slug, text, depth: 0 }, o && o.min != null ? { created_date: T0 + o.min * MIN } : {}, Object.fromEntries(Object.entries(o || {}).filter(([k]) => k !== 'min')));

// a world with one picked pull request (23), its author, and the given comments answer; returns the world and the files said wrote
function said(comments, pr = 23) {
  const w = world('said'); w.start();
  w.put('plan.json', { picks: [{ pr }] });
  w.put('prs.json', { pull_requests: [Object.assign({ id: pr, title: 'Change number ' + pr }, AUTHOR)] });
  fs.mkdirSync(w.dir + '/pr-' + pr, { recursive: true });
  const f = w.put('pr-' + pr + '/comments-answer.json', { comments });
  const r = w.sweep('said', '--run', w.run, '--pr', String(pr), '--from', f);
  assert.equal(r.status, 0, r.err);
  return { w, r: r.json, y: w.read('pr-' + pr + '/yours.json'), txt: fs.readFileSync(w.dir + '/pr-' + pr + '/yours.txt', 'utf8') };
}

test('grouped by parent id: a reply after his last comment, offered for a reply to its first comment', () => {
  const { y, r, txt } = said([
    c(ME, 'Please handle the empty list here.', { id: 101, anchor_path: 'src/A.hs', anchor_line: 12, min: 0 }),
    c(AUTHOR, 'It cannot be empty at this point.', { id: 102, parent_id: 101, depth: 1, min: 30 }),
  ]);
  assert.equal(y.threads.length, 1);
  assert.deepEqual(y.threads[0], { n: 1, point: 'Please handle the empty list here.', where: 'src/A.hs:12', reply: true, replyAt: new Date(T0 + 30 * MIN).toISOString(), resolved: false, first: 101, offer: true });
  assert.equal(y.partial, false); assert.equal(y.more, 0);
  assert.equal(r.toJudge, 1); assert.equal(r.yourThreads, 1);
  assert.match(txt, /THREAD 1 \| src\/A\.hs:12 \| open \| REPLY AFTER HIS LAST COMMENT/);
});

test('grouped by order (replies carry no parent id): the thread is found, but no reply is offered', () => {
  const { y } = said([
    c(ME, 'Why is this a Text?', { id: 201, min: 0 }),
    c(AUTHOR, 'It is shown to people.', { id: 202, depth: 1, min: 5 }),   // depth, but no parent_id
  ]);
  assert.equal(y.threads.length, 1);
  assert.equal(y.threads[0].reply, true); assert.equal(y.threads[0].offer, false); assert.equal(y.threads[0].first, 201);
  // and with no ids at all there is nothing to link either
  const none = said([c(ME, 'A comment with no id.', { min: 0 }), c(AUTHOR, 'An answer.', { depth: 1, min: 5 })]).y;
  assert.equal(none.threads[0].first, null); assert.equal(none.threads[0].offer, false); assert.equal(none.threads[0].reply, true);
});

test('a resolved thread: judged when it has a reply, never offered a reply', () => {
  const { y } = said([
    c(ME, 'Add a test for this.', { id: 301, thread_resolved: true, min: 0 }),
    c(AUTHOR, 'Added.', { id: 302, parent_id: 301, depth: 1, min: 10 }),
  ]);
  assert.equal(y.threads[0].resolved, true); assert.equal(y.threads[0].reply, true); assert.equal(y.threads[0].offer, false);
});

test('a thread whose first comment is not his: it is his thread, but no reply is offered', () => {
  const { y } = said([
    c(THEM, 'This looks wrong to me.', { id: 401, anchor_path: 'src/B.hs', anchor_line: 3, min: 0 }),
    c(ME, 'I agree, the guard is missing.', { id: 402, parent_id: 401, depth: 1, min: 5 }),
    c(AUTHOR, 'Fixed in the next commit.', { id: 403, parent_id: 401, depth: 1, min: 20 }),
  ]);
  assert.equal(y.threads.length, 1);
  assert.equal(y.threads[0].point, 'I agree, the guard is missing.');   // the start of HIS own first comment in the thread
  assert.equal(y.threads[0].where, 'src/B.hs:3');                       // the place of the thread's first comment
  assert.equal(y.threads[0].reply, true); assert.equal(y.threads[0].offer, false); assert.equal(y.threads[0].first, 401);
});

test('his own comment last: no reply; his comment after the reply puts the thread back to no reply', () => {
  const { y, r, txt } = said([
    c(ME, 'Nobody answered this.', { id: 501, min: 0 }),
    c(ME, 'Asked, and then he asked again.', { id: 511, min: 100 }),
    c(AUTHOR, 'Answer.', { id: 512, parent_id: 511, depth: 1, min: 110 }),
    c(ME, 'Thanks, one more thing.', { id: 513, parent_id: 511, depth: 1, min: 120 }),
  ]);
  assert.equal(y.threads.length, 2);
  assert.ok(y.threads.every(t => t.reply === false && t.replyAt === null));
  assert.equal(r.toJudge, 0);
  assert.equal((txt.match(/NO REPLY SEEN/g) || []).length, 2); assert.equal(/REPLY AFTER HIS LAST COMMENT/.test(txt), false);
});

test('100 comments: partial, no reply offered anywhere, replies still seen', () => {
  const list = [c(ME, 'The first thing I asked.', { id: 601, min: 0 }), c(AUTHOR, 'Done.', { id: 602, parent_id: 601, depth: 1, min: 3 }), c(ME, 'The second thing, unanswered so far.', { id: 603, min: 6 })];
  for (let i = 0; i < 97; i++) list.push(c(THEM, 'Filler ' + i, { id: 700 + i, min: 10 + i }));
  assert.equal(list.length, 100);
  const { y, r } = said(list);
  assert.equal(y.partial, true); assert.equal(r.partial, true);
  assert.ok(y.threads.length === 2 && y.threads.every(t => t.offer === false));
  assert.equal(y.threads.find(t => t.first === 601).reply, true);
  // 99 comments are not cut short
  const ok = said(list.slice(0, 99)).y;
  assert.equal(ok.partial, false); assert.equal(ok.threads.find(t => t.first === 601).offer, true);
});

test('more than eight threads: replied first (newest reply first), then the rest (newest first), eight listed, the rest counted, numbering the same in both files', () => {
  const list = [];
  // twelve threads of his, ids 1000 + 10 i. i = 0..2 have a reply (at 300, 100, 200 minutes: so the order is 0, 2, 1); i = 3..11 have none, started at 3*..11 minutes x 10
  for (let i = 0; i < 12; i++) {
    const id = 1000 + 10 * i;
    list.push(c(ME, 'Thread number ' + i + '.', { id, anchor_path: 'src/T' + i + '.hs', anchor_line: i + 1, min: i * 10 }));
    if (i < 3) list.push(c(AUTHOR, 'Reply to ' + i + '.', { id: id + 1, parent_id: id, depth: 1, min: [300, 100, 200][i] }));
  }
  const { y, r, txt } = said(list);
  assert.equal(r.yourThreads, 12); assert.equal(r.listed, 8); assert.equal(y.threads.length, 8); assert.equal(y.more, 4);
  assert.deepEqual(y.threads.map(t => t.first), [1000, 1020, 1010, 1110, 1100, 1090, 1080, 1070]);   // replied: 0, 2, 1; then 11, 10, 9, 8, 7 (newest first)
  assert.deepEqual(y.threads.map(t => t.n), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(y.threads.map(t => t.reply), [true, true, true, false, false, false, false, false]);
  // yours.txt lists the same eight under the same numbers, and no others
  const heads = [...txt.matchAll(/^THREAD (\d+) \| ([^|]+) \|/gm)].map(m => [+m[1], m[2].trim()]);
  assert.deepEqual(heads, y.threads.map(t => [t.n, t.where]));
  assert.match(txt, /\(8 listed; 4 more are not listed\)/); assert.equal(txt.includes('Thread number 0.'), true); assert.equal(txt.includes('Thread number 3.'), false);
});

test('a comment with no words is not a point; no comment of his at all writes an empty list', () => {
  const a = said([c(ME, '   ', { id: 801, min: 0 }), c(AUTHOR, 'Hello.', { id: 802, min: 1 })]);
  assert.deepEqual(a.y.threads, []); assert.match(a.txt, /HAS NOT COMMENTED/);
  assert.equal(a.r.yourThreads, 0);
});

test('a reply whose first comment was cut off stands alone and is never under another thread', () => {
  const { y } = said([
    c(ME, 'A whole thread of mine.', { id: 901, min: 0 }),
    c(ME, 'My reply to something that is not in the answer.', { id: 903, parent_id: 999, depth: 1, min: 6 }),
  ]);
  assert.equal(y.threads.length, 2);
  const lone = y.threads.find(t => t.point.startsWith('My reply'));
  assert.equal(lone.offer, false); assert.equal(lone.reply, false);
  assert.equal(y.threads.find(t => t.first === 901).offer, true);
});
