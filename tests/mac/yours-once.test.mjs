// Two guards on the list of his threads (contracts/reviews-stay-true.md, section 2), round two:
//  M3: a number that belongs to a thread with no reply refuses the whole answer, by itself and in company.
//  M4: the list the script writes never carries one thread twice (the page's own guard is the second line of defence).
//   node --test tests/mac/yours-once.test.mjs
// Invented names, comments and a throwaway repo only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { world, git, tmpRoot, OWNER, OWNER_NAME, OWNER_SLUG } from './sweep-harness.mjs';
import { buildReview, makeGate } from '../../tools/lib.mjs';

const ME = { author: OWNER_NAME, author_slug: OWNER_SLUG }, THEM = { author: 'Mira Vance', author_slug: 'mira.vance_example.invalid' };
const T0 = Date.parse('2026-12-07T10:00:00Z'), MIN = 60000;
const c = (who, text, o) => Object.assign({ author: who.author, author_slug: who.author_slug, text, depth: 0 }, o);

const root = tmpRoot('once'), repo = root + '/repo';
fs.mkdirSync(repo, { recursive: true });
git(repo, 'init', '-q', '-b', 'beta'); fs.writeFileSync(repo + '/a.txt', 'one\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base');
const BASE = git(repo, 'rev-parse', 'HEAD'); fs.writeFileSync(repo + '/a.txt', 'one\ntwo\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'change');
const HEAD = git(repo, 'rev-parse', 'HEAD');
const gate = makeGate(['Mira Vance', 'Quill Rowan', 'mira.vance'].concat(OWNER));
const build = (list, answer) => buildReview({ repo, pr: 9002, base: BASE, head: HEAD, gate, yours: list,
  walk: { verdict: 'approve', verdictLine: 'Fine.', summary: 'A change.', spots: [], others: [], notChecked: [], yours: answer },
  meta: { title: 'Change', target: 'main', updatedAt: '2026-12-08T00:00:00Z', reviewedAt: '2026-12-08T01:00:00Z', author: 'Quill Rowan' } }).doc;

function said(comments, pr = 23) {
  const w = world('once'); w.start();
  w.put('plan.json', { picks: [{ pr }] });
  w.put('prs.json', { pull_requests: [{ id: pr, title: 'Change', author: 'Quill Rowan', author_slug: 'quill.rowan_example.invalid' }] });
  fs.mkdirSync(w.dir + '/pr-' + pr, { recursive: true });
  const f = w.put('pr-' + pr + '/comments-answer.json', { comments });
  const r = w.sweep('said', '--run', w.run, '--pr', String(pr), '--from', f);
  assert.equal(r.status, 0, r.err);
  return w.read('pr-' + pr + '/yours.json');
}

// ---------- M3 ----------
// threads 1 and 2 have a reply; thread 3 has none (the script's word is no_reply)
const LIST = () => ({ v: 1, pr: 9002, partial: false, more: 0, threads: [
  { n: 1, point: 'Please handle the empty list.', where: 'src/A.hs:12', reply: true, replyAt: '2026-12-07T10:30:00.000Z', resolved: false, first: 101, offer: true },
  { n: 2, point: 'Why is this a Text?', where: 'src/B.hs:3', reply: true, replyAt: '2026-12-07T10:35:00.000Z', resolved: false, first: 102, offer: true },
  { n: 3, point: 'Nobody answered this.', where: 'src/C.hs:1', reply: false, replyAt: null, resolved: false, first: 103, offer: true },
] });
const ok = n => ({ number: n, result: 'holds', reason: 'The reply is right.', sure: 'checked' });

test('M3: the answer for exactly the threads that have a reply is taken', () => {
  const doc = build(LIST(), [ok(1), ok(2)]);
  assert.equal('yoursUnchecked' in doc, false);
  assert.deepEqual(doc.yours.map(x => x.result), ['holds', 'holds', 'no_reply']);
});

test('M3: a number that belongs to a thread with no reply refuses the whole answer, also when the count is right', () => {
  const cases = {
    'the no-reply number in place of a replied one': [ok(1), ok(3)],
    'the no-reply number in place of the other replied one': [ok(3), ok(2)],
    'the no-reply number as a third entry': [ok(1), ok(2), ok(3)],
    'only the no-reply number': [ok(3)],
  };
  for (const [name, ans] of Object.entries(cases)) {
    const doc = build(LIST(), ans);
    assert.equal(doc.yoursUnchecked, true, name);
    assert.equal(doc.yours.length, 3, name);
    for (const x of doc.yours) { assert.equal('reason' in x, false, name + ': no reason kept'); assert.equal('sure' in x, false, name); assert.equal(x.state, 'open', name); }
    assert.equal(doc.yours[2].result, 'no_reply', name);
  }
});

// ---------- M4 ----------
const once = y => {
  const firsts = y.threads.map(t => t.first).filter(f => f != null);
  assert.equal(new Set(firsts).size, firsts.length, 'one first comment, one thread: ' + JSON.stringify(firsts));
  const offered = y.threads.filter(t => t.offer).map(t => t.first);
  assert.equal(new Set(offered).size, offered.length);
  assert.deepEqual(y.threads.map(t => t.n), y.threads.map((_, i) => i + 1));
};

test('M4: a comment that comes twice in the answer makes one thread, not two', () => {
  const a = c(ME, 'Please handle the empty list.', { id: 101, anchor_path: 'src/A.hs', anchor_line: 12, created_date: T0 });
  const r = c(THEM, 'It cannot be empty.', { id: 102, parent_id: 101, depth: 1, created_date: T0 + 30 * MIN });
  const y = said([a, r, Object.assign({}, a), Object.assign({}, r), Object.assign({}, a)]);
  assert.equal(y.threads.length, 1); once(y);
  assert.equal(y.threads[0].first, 101); assert.equal(y.threads[0].reply, true);
});

test('M4: the same first comment shown again with a changed text still makes one thread', () => {
  const a = c(ME, 'Please handle the empty list.', { id: 101, created_date: T0 });
  const b = c(ME, 'Please handle the empty list (edited).', { id: 101, created_date: T0 });
  const y = said([a, b, c(THEM, 'Done.', { id: 102, parent_id: 101, depth: 1, created_date: T0 + MIN })]);
  assert.equal(y.threads.length, 1); once(y);
});

test('M4: several threads, some repeated: every first comment appears once, and the built review carries each thread id once', () => {
  const list = [];
  for (let i = 0; i < 5; i++) {
    const id = 200 + 10 * i;
    list.push(c(ME, 'Point ' + i + '.', { id, anchor_path: 'src/T' + i + '.hs', anchor_line: i + 1, created_date: T0 + i * MIN }));
    if (i % 2 === 0) list.push(c(THEM, 'Reply ' + i + '.', { id: id + 1, parent_id: id, depth: 1, created_date: T0 + (50 + i) * MIN }));
  }
  const y = said(list.concat(list.slice(0, 4)));
  assert.equal(y.threads.length, 5); once(y);
  const judged = y.threads.filter(t => t.reply).map(t => t.n);
  const doc = build(y, judged.map(ok));
  const th = doc.yours.map(x => x.thread).filter(t => t != null);
  assert.equal(new Set(th).size, th.length); assert.ok(th.length >= 3);
});

test('M4: comments with no ids never get a thread id', () => {
  const y = said([c(ME, 'Same words.', { created_date: T0 }), c(ME, 'Same words.', { created_date: T0 + MIN })]);
  once(y);
  for (const t of y.threads) { assert.equal(t.first, null); assert.equal(t.offer, false); }
});
