// Tests for the owner's own state on each queue row (page version 15, contracts/reviews-stay-true.md section 1).
//   node --test tests/mac/your-state.test.mjs
// Runs tools/sweep.mjs for real (start, prs, plan, build) in a throwaway world: invented pull requests, an empty clone, the
// network never used. NS_TEST_SWEEP: a deliberately broken copy of sweep.mjs (it must sit beside lib.mjs), to prove these tests can fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, fix, OWNER_SLUG, OWNER_NAME } from './sweep-harness.mjs';
import { yourStateOf, validYourState, YOUR_STATES, makeGate } from '../../tools/lib.mjs';

const FOUR = ['approved', 'unapproved', 'needs_work', 'not_listed'];
let t = 1765000000000;
// an invented pull request by an invented author; reviewers is whatever the case needs
const pr = (id, reviewers, extra) => {
  const x = Object.assign({ id, title: 'Change number ' + id, author: 'Quill Rowan', author_slug: 'quill.rowan_example.invalid', destination_branch: 'refs/heads/main',
    created_on: t - 9e6, updated_on: t -= 60000 }, extra || {});
  if (reviewers !== undefined) x.reviewers = reviewers;
  return x;
};
const row = (slugOrName, status, how) => ({ slug: how === 'name' ? 'someone.else_example.invalid' : slugOrName, name: how === 'name' ? slugOrName : 'Mira Vance', status });
const stranger = status => ({ slug: 'mira.vance_example.invalid', name: 'Mira Vance', status });
const OWN = { author: OWNER_NAME, author_slug: OWNER_SLUG };

// runs start, prs and plan for a list, returns the world (plan.json is in w.dir)
function planned(tag, list) {
  const w = world(tag); w.start();
  const f = w.put('list-answer.json', { pull_requests: list, is_last_page: true });
  assert.equal(w.sweep('prs', '--run', w.run, '--from', f).status, 0);
  const p = w.sweep('plan', '--run', w.run); assert.equal(p.status, 0, p.err);
  return w;
}
const built = w => { const b = w.sweep('build', '--run', w.run); assert.equal(b.status, 0, b.err + b.out); return w.read('out/ops.json').find(o => o.path === 'state/queue').data; };
const byPr = (rows, n) => rows.find(r => r.pr === n);

test('each reviewer status gives the right word on the written row, matched by slug or by name', () => {
  const w = planned('states', [
    pr(11, [row(OWNER_SLUG, 'APPROVED')]),                 // by slug
    pr(12, [row(OWNER_NAME, 'APPROVED', 'name')]),        // by name
    pr(13, [row(OWNER_SLUG, 'UNAPPROVED')]),
    pr(14, [row(OWNER_NAME, 'UNAPPROVED', 'name')]),
    pr(15, [row(OWNER_SLUG, 'NEEDS_WORK')]),
    pr(16, [row(OWNER_NAME.toUpperCase(), 'NEEDS_WORK', 'name')]),   // a name in other letters still matches
    pr(17, [row(OWNER_SLUG, 'SOMETHING_ELSE')]),           // a status that is none of the three
    pr(18, [row(OWNER_SLUG, 'approved')]),                 // the status is an exact word, as team.mjs reads it
    pr(19, [row(OWNER_SLUG, undefined)]),                  // a row with no status at all
    pr(20, [stranger('APPROVED'), stranger('NEEDS_WORK')]),// other people's rows say nothing about him
    pr(21, []),                                            // no reviewers
    pr(22),                                                // no reviewers key
    pr(23, [row('x' + OWNER_SLUG, 'APPROVED')]),           // a different person whose name ends like his
    pr(24, [stranger('APPROVED'), row(OWNER_SLUG, 'NEEDS_WORK')]),   // his row among others
    pr(25, [null, 'text', { status: 'APPROVED' }, row(OWNER_SLUG, 'APPROVED')]),   // damaged rows are passed over
  ]);
  const rows = built(w).list, want = { 11: 'approved', 12: 'approved', 13: 'unapproved', 14: 'unapproved', 15: 'needs_work', 16: 'needs_work', 17: 'not_listed', 18: 'not_listed',
    19: 'not_listed', 20: 'not_listed', 21: 'not_listed', 22: 'not_listed', 23: 'not_listed', 24: 'needs_work', 25: 'approved' };
  assert.equal(rows.length, 15);
  for (const [n, word] of Object.entries(want)) assert.equal(byPr(rows, +n).yourState, word, 'PR ' + n);
  for (const r of rows) assert.ok(FOUR.includes(r.yourState));
});

test('his own pull request carries no yourState, whatever its reviewers say', () => {
  const w = planned('own', [pr(31, [row(OWNER_SLUG, 'APPROVED')], OWN), pr(32, [], OWN), pr(33, [row(OWNER_SLUG, 'APPROVED')])]);
  const rows = built(w).list;
  assert.equal(byPr(rows, 31).note, 'Yours'); assert.equal('yourState' in byPr(rows, 31), false);
  assert.equal('yourState' in byPr(rows, 32), false);
  assert.equal(byPr(rows, 33).yourState, 'approved');
  // the plan itself keeps none on his row either
  assert.equal('yourState' in w.read('plan.json').queue.find(q => q.pr === 31), false);
});

test('the rows written for a matching input carry the same keys and words as queue-your-state.json', () => {
  const fx = fix('queue-your-state.json');
  const status = { approved: 'APPROVED', unapproved: 'UNAPPROVED', needs_work: 'NEEDS_WORK' };
  // one input per fixture row: his reviewer row says what the fixture's word says; the row whose field is absent is his own pull request
  const list = fx.list.map(r => pr(r.pr, r.yourState === undefined ? [] : r.yourState === 'not_listed' ? [stranger('APPROVED')] : [row(OWNER_SLUG, status[r.yourState])],
    Object.assign(r.yourState === undefined ? OWN : {}, r.author ? {} : { author: '' })));
  const doc = built(planned('fixture', list)), rows = doc.list;
  assert.deepEqual(Object.keys(doc).sort(), Object.keys(fx).filter(k => k !== 'paused').sort());   // paused is written only when the run was told
  assert.equal(rows.length, fx.list.length);
  fx.list.forEach((f, i) => {
    const g = rows.find(x => x.pr === f.pr);
    if (f.yourState === undefined) { assert.equal('yourState' in g, false, 'row ' + f.pr); return; }
    assert.equal(g.yourState, f.yourState, 'row ' + f.pr);
    // the same keys (what a row may carry), apart from the ones the input decides: the author's name and the note's words
    const keys = o => Object.keys(o).filter(k => k !== 'author' && k !== 'note').sort().join();
    assert.equal(keys(g), keys(f), 'row ' + f.pr);
    assert.equal(typeof g.note, 'string'); assert.equal(typeof g.title, 'string'); assert.equal(typeof g.updatedAt, 'string');
  });
});

test('an invalid yourState never reaches a written row: it is dropped, the row still goes', () => {
  const w = planned('invalid', [pr(41, [row(OWNER_SLUG, 'APPROVED')]), pr(42, [row(OWNER_SLUG, 'APPROVED')]), pr(43, [row(OWNER_SLUG, 'APPROVED')]), pr(44, [row(OWNER_SLUG, 'APPROVED')]),
    pr(45, [row(OWNER_SLUG, 'APPROVED')]), pr(46, [row(OWNER_SLUG, 'APPROVED')]), pr(47, [row(OWNER_SLUG, 'APPROVED')], OWN), pr(48, [row(OWNER_SLUG, 'APPROVED')])]);
  const P = w.read('plan.json'), bad = { 41: 'APPROVED', 42: 'approved ', 43: 5, 44: null, 45: { x: 1 }, 46: 'constructor', 47: 'approved' };
  for (const q of P.queue) if (q.pr in bad) q.yourState = bad[q.pr];
  w.put('plan.json', P);
  const rows = built(w).list;
  assert.equal(rows.length, 8);
  for (const n of [41, 42, 43, 44, 45, 46, 47]) assert.equal('yourState' in byPr(rows, n), false, 'PR ' + n);
  assert.equal(byPr(rows, 48).yourState, 'approved');
  for (const r of rows) assert.ok(r.yourState === undefined || FOUR.includes(r.yourState));
  assert.ok(byPr(rows, 41).title && byPr(rows, 41).review, 'a dropped field does not drop the row');
});

test('a plan written before this change (no yourState on its rows) still builds, and the rows carry none', () => {
  const w = planned('older', [pr(51, [row(OWNER_SLUG, 'APPROVED')]), pr(52, [])]);
  const P = w.read('plan.json'); for (const q of P.queue) delete q.yourState; w.put('plan.json', P);
  const rows = built(w).list;
  assert.equal(rows.length, 2); for (const r of rows) assert.equal('yourState' in r, false);
});

test('the other things on a queue row are as they were: keys, order of the document, syncedAt', () => {
  const w = planned('shape', [pr(61, [row(OWNER_SLUG, 'APPROVED')]), pr(62, [])]);
  const doc = w.read('plan.json'), q = built(w);
  assert.deepEqual(Object.keys(q).sort(), ['list', 'orderByUpdate', 'syncedAt', 'truncated']);
  assert.equal(q.syncedAt, doc.start);
  assert.deepEqual(Object.keys(q.list[0]), ['pr', 'title', 'author', 'updatedAt', 'review', 'note', 'yourState']);
});

test('yourStateOf and validYourState: the words, the exact status, a damaged list', () => {
  const mine = r => r && r.slug === 'me';
  assert.deepEqual(YOUR_STATES, FOUR);
  assert.equal(yourStateOf([{ slug: 'me', status: 'APPROVED' }], mine), 'approved');
  assert.equal(yourStateOf([{ slug: 'me', status: 'NEEDS_WORK' }], mine), 'needs_work');
  assert.equal(yourStateOf([{ slug: 'me', status: 'UNAPPROVED' }], mine), 'unapproved');
  assert.equal(yourStateOf([{ slug: 'me', status: 'toString' }], mine), 'not_listed');
  for (const bad of [undefined, null, 'x', 7, {}, [null], [{ slug: 'you', status: 'APPROVED' }]]) assert.equal(yourStateOf(bad, mine), 'not_listed');
  for (const w of FOUR) assert.ok(validYourState(w));
  for (const w of ['APPROVED', '', null, undefined, 3, 'approved ', 'NOT_LISTED']) assert.equal(validYourState(w), false);
});

test('the fixture passes the Mac checks unchanged: every word valid, every title clean for the filter', () => {
  const fx = fix('queue-your-state.json'), gate = makeGate(['Quill Rowan']);
  assert.equal(fx.list.length, 8);
  assert.deepEqual(fx.list.map(r => r.yourState), ['approved', 'unapproved', 'needs_work', 'not_listed', undefined, 'approved', 'unapproved', 'unapproved']);
  for (const r of fx.list) { assert.ok(r.yourState === undefined || validYourState(r.yourState)); assert.deepEqual(gate.dirty(r.title), []); }
  assert.ok(Number.isFinite(Date.parse(fx.syncedAt)));
});
