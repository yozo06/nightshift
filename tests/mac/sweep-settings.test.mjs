// Tests for how sweep.mjs uses the owner's settings (config.json, through tools/settings.mjs): who counts as the owner, which files count as
// generated, and that a missing key stops the tool with one plain line.   node --test tests/mac/sweep-settings.test.mjs
// Throwaway worlds only (an empty git clone, a log folder of their own, invented pull requests); the network is never used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { world, CFG, git, TOOLS } from './sweep-harness.mjs';

const MIN = 60000;
const THEM = { author: 'Quill Rowan', author_slug: 'quill.rowan_corp.test' };
const row = (id, who, i = 0) => ({ id, title: 'PRJ-' + id + ': change', author: who.author, author_slug: who.author_slug, destination_branch: 'refs/heads/beta', updated_on: 1796000000000 - i * MIN, reviewers: [] });

// a pull request whose branch holds `files`: [path, lines]
function seed(w, n, files) {
  git(w.repo, 'checkout', '-q', '-B', 'p' + n, 'beta');
  for (const [f, lines] of files) {
    fs.mkdirSync(w.repo + '/' + f.split('/').slice(0, -1).join('/'), { recursive: true });
    fs.writeFileSync(w.repo + '/' + f, Array.from({ length: lines }, (_, i) => f + ' line ' + i).join('\n') + '\n');
  }
  git(w.repo, 'add', '-A'); git(w.repo, 'commit', '-q', '-m', 'pr ' + n);
  const head = git(w.repo, 'rev-parse', 'HEAD'); git(w.repo, 'checkout', '-q', 'beta');
  git(w.repo, 'update-ref', 'refs/remotes/review/pr-' + n, head); git(w.repo, 'update-ref', 'refs/remotes/review-target/beta', git(w.repo, 'rev-parse', 'beta'));
}
const setConfig = (w, f) => { const c = JSON.parse(fs.readFileSync(w.ns + '/config.json', 'utf8')); f(c); fs.writeFileSync(w.ns + '/config.json', JSON.stringify(c)); };
function plan(w, prs) {
  w.start(); w.put('prs.json', { is_last_page: true, pull_requests: prs }); w.put('walked.json', []); w.put('asked-answer.json', []);
  const r = w.sweep('plan', '--run', w.run); assert.equal(r.status, 0, r.err); return r;
}

test('a change that is mostly generated files is reviewed when generatedPaths names them, and skipped as too large when it does not', () => {
  for (const named of [true, false]) {
    const w = world(named ? 'gen-on' : 'gen-off');
    seed(w, 41, [['src/small.txt', 5], ['gen/huge.txt', 5000]]);
    if (!named) setConfig(w, c => { delete c.generatedPaths; });
    const r = plan(w, [row(41, THEM)]);
    assert.equal(r.json.picks.length, named ? 1 : 0, 'generatedPaths ' + (named ? 'names' : 'does not name') + ' the big file');
  }
});

test('the lock files are counted as generated even with no generatedPaths key', () => {
  const w = world('locks'); seed(w, 42, [['src/small.txt', 5], ['yarn.lock', 6000]]);
  setConfig(w, c => { delete c.generatedPaths; });
  assert.equal(plan(w, [row(42, THEM)]).json.picks.length, 1);
});

test('the owner is told by authorId (with the mail-domain form) and by ownerNames; their own pull requests are listed and never reviewed', () => {
  const w = world('owner'); seed(w, 43, [['src/a.txt', 3]]); seed(w, 44, [['src/b.txt', 3]]); seed(w, 45, [['src/c.txt', 3]]); seed(w, 46, [['src/d.txt', 3]]);
  const slug = CFG.authorId + '_acme.test', name = CFG.ownerNames.find(n => /\s/.test(n));
  const r = plan(w, [row(43, { author: 'x', author_slug: slug }, 0), row(44, { author: name, author_slug: 'other.name_corp.test' }, 1), row(45, THEM, 2),
    row(46, { author: 'y', author_slug: CFG.authorId + 'x_corp.test' }, 3)]);
  assert.deepEqual(r.json.picks.map(p => p.pr).sort(), [45, 46], 'the owner by slug and by display name is left out; a slug that only begins the same way is not the owner');
});

test('a missing setting stops the sweep with one plain line that names the key, before anything is done', () => {
  const w = world('miss-author'); setConfig(w, c => { delete c.authorId; });
  const r = w.sweep('start', '--kind', 'sweep', '--offline');
  assert.equal(r.status, 78); assert.ok(r.err.includes('"authorId"'), r.err); assert.equal(r.err.trim().split('\n').length, 1);
  assert.equal(fs.existsSync(w.logDir + '/sweep.lock'), false, 'no lock was taken');
  const v = world('miss-repo'); v.start(); setConfig(v, c => { delete c.repository; });
  v.put('prs.json', { is_last_page: true, pull_requests: [] }); v.put('walked.json', []); v.put('asked-answer.json', []);
  const p = v.sweep('plan', '--run', v.run);
  assert.equal(p.status, 78); assert.ok(p.err.includes('"repository"'), p.err);
});

test('a reachable check with no fetchUrl stops with one line naming the key (a real run asks the remote; --offline does not)', () => {
  const w = world('fetchurl'); setConfig(w, c => { delete c.fetchUrl; });
  const r = w.sweep('start', '--kind', 'sweep');
  assert.equal(r.status, 78); assert.ok(r.err.includes('"fetchUrl"'), r.err);
  assert.equal(fs.existsSync(w.logDir + '/sweep.lock'), false, 'no lock was taken');
  assert.equal(w.sweep('start', '--kind', 'sweep', '--offline').status, 0, 'offline needs no remote');
});
