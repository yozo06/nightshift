// Tests for tools/team.mjs.   node --test tests/mac/team.test.mjs
// The people are made up. Every run gets its own folders and its own settings file: nothing real is read or written.
// NS_TEAM_TOOL: a deliberately broken copy, to prove the tests can fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), FIX = HERE + '/fixtures/';
const TOOL = process.env.NS_TEAM_TOOL || HERE + '/../../tools/team.mjs';
const TMP = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ns-team-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));   // a test removes what it made
const CFG = JSON.parse(fs.readFileSync(FIX + 'config.test.json', 'utf8'));
const NOW = Date.now(), DAY = 864e5, ago = d => Math.round(NOW - d * DAY);
let k = 0;

function world(cfg = CFG) {
  const dir = TMP + '/w' + (++k), w = { dir, ns: dir + '/ns', rec: dir + '/records', team: dir + '/team', log: dir + '/ns/log' };
  fs.mkdirSync(w.ns + '/log', { recursive: true }); fs.mkdirSync(w.rec + '/proj/s1', { recursive: true });
  fs.writeFileSync(w.ns + '/config.json', JSON.stringify(cfg));
  return w;
}
const go = (w, args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8',
  env: Object.assign({}, process.env, { NS_ROOT: w.ns, NS_SWEEP_LOG: w.log, NS_TEAM_DIR: w.team, NS_TEAM_TRANSCRIPTS: w.rec }) });
const json = r => { try { return JSON.parse(r.stdout); } catch (e) { return null; } };
const put = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v)); };

// five made-up people (and a robot), by slug and display name
const WHO = { ana: ['ana-t', 'Ana Test'], ben: ['ben-s', 'Ben Sample'], cai: ['cai-m', 'Cai Mock'], dee: ['dee-f', 'Dee Fake'], bot: ['ci-bot-1', 'CI Robot'] };
const rev = (who, status) => ({ slug: WHO[who][0], name: WHO[who][1], status });
const row = (id, who, createdD, mergedD, over) => Object.assign({ id, state: 'MERGED', title: 'change ' + id, author_slug: WHO[who][0], author: WHO[who][1], destination_branch: 'release',
  created_on: ago(createdD), updated_on: ago(mergedD), reviewers: [rev('dee', 'APPROVED'), rev('bot', 'APPROVED')] }, over || {});
const MERGED = [row(201, 'ana', 5, 4), row(202, 'ana', 6, 3), row(203, 'ben', 4, 2), row(204, 'ben', 7, 1), row(205, 'cai', 3, 2), row(206, 'cai', 5, 1), row(207, 'bot', 3, 2), row(208, 'dee', 2, 1, { reviewers: [rev('ana', 'APPROVED')] })];
const OPEN = [row(301, 'ana', 2, 1, { state: 'OPEN', reviewers: [rev('ben', 'NEEDS_WORK')] }), row(302, 'ben', 1, 0.5, { state: 'OPEN', reviewers: [] }), row(303, 'bot', 1, 0.5, { state: 'OPEN', reviewers: [] })];
const saved = (w, name, v) => { const f = w.rec + '/proj/' + name; put(f, v); return f; };

test('a missing botAccounts setting stops lists with one line naming the key, and nothing is written', () => {
  const c = Object.assign({}, CFG); delete c.botAccounts;
  const w = world(c), m = saved(w, 'merged.json', MERGED), o = saved(w, 'open.json', OPEN);
  const r = go(w, ['lists', '--merged', m, '--open', o]);
  assert.equal(r.status, 78); assert.ok(r.stderr.includes('"botAccounts"')); assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.equal(fs.existsSync(w.team), false);
});

test('a missing projectKey setting also stops lists before anything is written', () => {
  const c = Object.assign({}, CFG); delete c.projectKey;
  const w = world(c), m = saved(w, 'merged.json', MERGED), o = saved(w, 'open.json', OPEN);
  const r = go(w, ['lists', '--merged', m, '--open', o]);
  assert.equal(r.status, 78); assert.ok(r.stderr.includes('"projectKey"')); assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.equal(fs.existsSync(w.team + '/store.json'), false, 'no store file was left behind');
});

test('lists keeps people, leaves the robot out of reviews, and names the merged pull requests whose activity is still to read', () => {
  const w = world(), r = go(w, ['lists', '--merged', saved(w, 'merged.json', MERGED), '--open', saved(w, 'open.json', OPEN)]);
  assert.equal(r.status, 0, r.stderr);
  const out = json(r); assert.equal(out.merged, 8); assert.equal(out.open, 3); assert.equal(out.odd, 0);
  assert.ok(out.need.length > 0 && out.need.length <= 6);
  assert.match(out.next, /project PRJ, repo example\b/, 'the project and repository come from the settings');
  const st = JSON.parse(fs.readFileSync(w.team + '/store.json', 'utf8'));
  assert.deepEqual(st.merged['201'].approvers, [WHO.dee[0]], 'a robot approval is not an approval');
  assert.equal(st.people[WHO.ana[0]], 'Ana Test');
});

test('acts reads only the answers for the configured repository, and build writes a page that links with the configured base', () => {
  const w = world(); go(w, ['lists', '--merged', saved(w, 'merged.json', MERGED), '--open', saved(w, 'open.json', OPEN)]);
  const st0 = JSON.parse(fs.readFileSync(w.team + '/store.json', 'utf8'));
  // one call for the configured repository, one for another repository that must be ignored
  const calls = [];
  const activities = pr => JSON.stringify({ activities: [
    { action: 'OPENED', user: WHO.ana[0], created_date: st0.merged[pr].created },
    { action: 'APPROVED', user: WHO.dee[0], created_date: st0.merged[pr].created + 36e5 },
    { action: 'MERGED', user: WHO.ana[0], created_date: st0.merged[pr].merged }] });
  st0.need.forEach((pr, i) => {
    const repo = i === 0 ? 'Other-Repo' : 'EXAMPLE', id = 'toolu_' + pr;
    calls.push(JSON.stringify({ type: 'assistant', timestamp: new Date(NOW + 1000).toISOString(), message: { content: [{ type: 'tool_use', id, name: 'mcp__host__get_pr_activities', input: { project_key: 'PRJ', repo_slug: repo, pr_id: pr } }] } }));
    calls.push(JSON.stringify({ type: 'user', timestamp: new Date(NOW + 2000).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: activities(pr) }] }] } }));
  });
  put(w.rec + '/proj/s1.jsonl', calls.join('\n') + '\n');
  const a = go(w, ['acts', '--since', new Date(NOW - 60000).toISOString()]);
  assert.equal(a.status, 0, a.stderr);
  const read = json(a); assert.equal(read.read, st0.need.length - 1); assert.deepEqual(read.missing, [st0.need[0]], 'the other repository was not read');
  const b = go(w, ['build']); assert.equal(b.status, 0, b.stderr);
  const html = fs.readFileSync(w.team + '/team.html', 'utf8');
  assert.ok(html.includes(JSON.stringify(CFG.prLinkBase).slice(1, -1)), 'the link base is the setting');
  assert.ok(!html.includes('BB = \'http'), 'no host is written into the page script');
  const names = ['Ana Test', 'Ben Sample', 'Cai Mock', 'Dee Fake'];
  assert.ok(names.every(n => html.includes(n)), 'the per-person page has the names'); assert.ok(!html.includes('CI Robot'), 'the robot is not a person row');
  const summary = JSON.parse(fs.readFileSync(w.team + '/summary.json', 'utf8'));
  assert.ok(!names.some(n => JSON.stringify(summary).includes(n)) && !JSON.stringify(summary).includes('example.com'), 'the totals file holds no name and no host');
});

test('a robot account of the settings is matched whole, never by a bare prefix', () => {
  const c = Object.assign({}, CFG, { botAccounts: ['ci-bot'] });   // "ci-bot-1" is not "ci-bot": it counts as a person
  const w = world(c); go(w, ['lists', '--merged', saved(w, 'merged.json', MERGED), '--open', saved(w, 'open.json', OPEN)]);
  const st = JSON.parse(fs.readFileSync(w.team + '/store.json', 'utf8'));
  assert.deepEqual(st.merged['201'].approvers, [WHO.dee[0], WHO.bot[0]]);
});
