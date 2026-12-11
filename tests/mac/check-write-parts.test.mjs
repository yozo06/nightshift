// The check after the one write (tools/check-write.mjs) with the example documents, loaded unchanged, as the
// documents of a write: it reports the write as exact, and it reports a changed yourState, point, reason or draft as a difference.
//   node --test tests/mac/check-write-parts.test.mjs
// A throwaway home folder with one invented session record. Nothing outside the temp folder is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fix, tmpRoot, TOOLS } from './sweep-harness.mjs';

const SLUG = 'test-page-id', SINCE = '2026-12-08T01:00:00.000Z';
const OPS = () => [
  { op: 'set', path: 'reviews/pr-9002-20261208T0100', data: fix('review-threads.json') },
  { op: 'set', path: 'reviews/pr-9003-20261208T0100', data: fix('review-threads-flags.json') },
  { op: 'set', path: 'reviews/pr-9004-20261208T0100', data: fix('review-threads-old.json') },
  { op: 'set', path: 'state/queue', data: fix('queue-your-state.json') },
];
let n = 0;
// sent: the ops the session really sent (a copy, perhaps changed); want: the ops the run built
function check(sent, want) {
  const root = tmpRoot('cw' + (++n)), home = root + '/home';
  fs.mkdirSync(home + '/records/projects/p', { recursive: true });
  const at = ms => new Date(Date.parse(SINCE) + ms).toISOString();
  const lines = [{ type: 'assistant', timestamp: at(60000), message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'mcp__claude-artifacts__db_write', input: { slug: SLUG, ops: sent } }] } },
    { type: 'user', timestamp: at(61000), message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'ok' }] }] } }];
  fs.writeFileSync(home + '/records/projects/p/s.jsonl', lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  const far = new Date('2030-01-01T00:00:00Z'); fs.utimesSync(home + '/records/projects/p/s.jsonl', far, far);
  fs.writeFileSync(root + '/ops.json', JSON.stringify(want));
  const r = spawnSync(process.execPath, [process.env.NS_TEST_CHECK_WRITE || TOOLS + 'check-write.mjs', '--ops', root + '/ops.json', '--since', SINCE], { encoding: 'utf8', env: Object.assign({}, process.env, { HOME: home, NS_RECORDS_ROOT: home + '/records/projects' }) });
  return { status: r.status, json: JSON.parse(r.stdout) };
}

test('the example documents, unchanged, are found in the session exactly as built', () => {
  const r = check(OPS(), OPS());
  assert.equal(r.status, 0); assert.equal(r.json.found, true); assert.equal(r.json.exact, true); assert.deepEqual(r.json.diff, []); assert.equal(r.json.ops, 4);
});

test('a yourState, a reason, a draft or a thread id that differs between the build and what was sent is reported', () => {
  const changes = {
    'a yourState': ops => { ops[3].data.list[0].yourState = 'unapproved'; },
    'a yourState dropped': ops => { delete ops[3].data.list[1].yourState; },
    'a reason': ops => { ops[0].data.yours[0].reason = 'Another reason.'; },
    'a draft': ops => { ops[0].data.yours[0].draft = 'Another draft?'; },
    'a thread id': ops => { ops[0].data.yours[0].thread = 1; },
    'yoursUnchecked': ops => { delete ops[1].data.yoursUnchecked; },
  };
  for (const [name, change] of Object.entries(changes)) {
    const sent = OPS(); change(sent);
    const r = check(sent, OPS());
    assert.equal(r.status, 1, name); assert.equal(r.json.exact, false, name); assert.equal(r.json.diff.length, 1, name);
    assert.match(r.json.diff[0], /^differs: (reviews|state)\//, name);
  }
});
