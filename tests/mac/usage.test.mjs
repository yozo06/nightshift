// Tests for tools/usage.mjs.   node --test tests/mac/usage.test.mjs
// Synthetic session records and a throwaway root only. NS_USAGE_TOOL: a deliberately broken copy, to prove the tests can fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), FIX = HERE + '/fixtures/';
const TOOL = process.env.NS_USAGE_TOOL || HERE + '/../../tools/usage.mjs';
const TMP = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ns-usage-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));   // a test removes what it made
let k = 0;
const T = s => '2026-12-07T' + s + '.000Z';
const U = (i, o, r, w) => ({ input_tokens: i, output_tokens: o, cache_read_input_tokens: r, cache_creation_input_tokens: w });
const line = (ts, id, model, usage, text) => JSON.stringify({ type: 'assistant', timestamp: T(ts), message: { id, model, usage, content: [{ type: 'text', text: text || 'x' }] } });
const plain = (ts, text) => JSON.stringify({ type: 'user', timestamp: T(ts), message: { content: [{ type: 'text', text }] } });
// a fresh world: records folder, night-shift folder, one run.json per run
function world(runs, files) {
  const w = TMP + '/w' + (++k), rec = w + '/records', ns = w + '/ns';
  for (const [rel, lines] of Object.entries(files)) { fs.mkdirSync(path.dirname(rec + '/' + rel), { recursive: true }); fs.writeFileSync(rec + '/' + rel, lines.join('\n') + '\n'); }
  fs.mkdirSync(ns, { recursive: true }); fs.copyFileSync(FIX + 'config.test.json', ns + '/config.json');   // the test's own settings file
  for (const [id, r] of Object.entries(runs)) { fs.mkdirSync(ns + '/log/runs/' + id, { recursive: true }); fs.writeFileSync(ns + '/log/runs/' + id + '/run.json', JSON.stringify(r)); }
  return { rec, ns, run: id => JSON.parse(fs.readFileSync(ns + '/log/runs/' + id + '/run.json', 'utf8')) };
}
const go = (w, args, env) => spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', env: Object.assign({}, process.env, { NS_ROOT: w.ns, NS_RECORDS_ROOT: w.rec, NS_NOW: T('20:00:00') }, env || {}) });
const R1 = 'run-20261207T170000', R2 = 'run-20261207T180000';

test('one run: sums per family and keeps the main model', () => {
  const w = world({ [R1]: { start: T('17:00:00'), end: T('17:30:00') } }, {
    'p/s1.jsonl': [plain('17:00:01', 'started ' + R1), line('17:05:00', 'm1', 'claude-sonnet-x', U(10, 100, 1000, 50)), line('17:06:00', 'm2', 'claude-sonnet-x', U(20, 200, 2000, 60))],
    'p/s1/subagents/agent-a.jsonl': [line('17:10:00', 'a1', 'claude-opus-y', U(1, 7, 70, 700)), line('17:11:00', 'a2', 'claude-opus-y', U(1, 7, 70, 700))],
  });
  const r = go(w, ['--run', R1]); assert.equal(r.status, 0, r.stderr);
  const u = w.run(R1).usage;
  assert.deepEqual(u.main, { model: 'claude-sonnet-x', in: 30, out: 300, cacheRead: 3000, cacheWrite: 110 });
  assert.deepEqual(u.subs.opus, { n: 1, in: 2, out: 14, cacheRead: 140, cacheWrite: 1400 });
  assert.equal(u.subs.sonnet.n, 0); assert.equal(u.minutes, 30); assert.equal(u.from, T('17:00:00')); assert.equal(u.to, T('17:30:00'));
});

test('cache reads are not counted as output', () => {
  const w = world({ [R1]: { start: T('17:00:00'), end: T('17:30:00') } }, { 'p/s.jsonl': [plain('17:00:01', R1), line('17:05:00', 'm1', 'claude-haiku-z', U(1, 2, 3000, 4000))] });
  go(w, ['--run', R1]); const u = w.run(R1).usage;
  assert.equal(u.main.out, 2); assert.equal(u.main.cacheRead, 3000); assert.equal(u.main.cacheWrite, 4000); assert.equal(u.main.in, 1);
});

test('two runs in one session are split by time', () => {
  const w = world({ [R1]: { start: T('17:00:00'), end: T('17:59:00') }, [R2]: { start: T('18:00:00'), end: T('18:30:00') } }, {
    'p/s.jsonl': [plain('17:00:01', R1), line('17:10:00', 'm1', 'claude-sonnet-x', U(1, 100, 0, 0)), plain('18:00:01', R2), line('18:10:00', 'm2', 'claude-sonnet-x', U(1, 40, 0, 0))],
  });
  go(w, ['--run', R1]); go(w, ['--run', R2]);
  assert.equal(w.run(R1).usage.main.out, 100); assert.equal(w.run(R2).usage.main.out, 40);
});

test('the same message id on several lines is counted once, also across agent records', () => {
  const w = world({ [R1]: { start: T('17:00:00'), end: T('17:30:00') } }, {
    'p/s.jsonl': [plain('17:00:01', R1), line('17:05:00', 'm1', 'claude-sonnet-x', U(1, 10, 0, 0)), line('17:05:01', 'm1', 'claude-sonnet-x', U(1, 10, 0, 0))],
    'p/s/subagents/agent-a.jsonl': [line('17:06:00', 'a1', 'claude-sonnet-x', U(0, 5, 0, 0)), line('17:06:01', 'a1', 'claude-sonnet-x', U(0, 5, 0, 0))],
  });
  go(w, ['--run', R1]); const u = w.run(R1).usage;
  assert.equal(u.main.out, 10); assert.equal(u.subs.sonnet.out, 5);
});

test('sub-agent folder: nested records, n counts only records that start in the window', () => {
  const w = world({ [R1]: { start: T('17:00:00'), end: T('17:30:00') } }, {
    'p/s.jsonl': [plain('17:00:01', R1)],
    'p/s/subagents/agent-a.jsonl': [line('17:10:00', 'a1', 'claude-opus-y', U(0, 1, 0, 0))],
    'p/s/subagents/deeper/more/agent-b.jsonl': [line('17:11:00', 'b1', 'claude-sonnet-x', U(0, 2, 0, 0))],
    'p/s/subagents/agent-c.jsonl': [line('16:30:00', 'c1', 'claude-haiku-z', U(0, 4, 0, 0)), line('17:12:00', 'c2', 'claude-haiku-z', U(0, 8, 0, 0))],
    'p/s/subagents/agent-d.jsonl': [line('18:30:00', 'd1', 'claude-haiku-z', U(0, 16, 0, 0))],
  });
  go(w, ['--run', R1]); const u = w.run(R1).usage;
  assert.equal(u.subs.opus.n, 1); assert.equal(u.subs.sonnet.n, 1); assert.equal(u.subs.sonnet.out, 2);
  assert.equal(u.subs.haiku.n, 0); assert.equal(u.subs.haiku.out, 8);   // started before the window: not a call of this run, but its in-window output counts
});

test('unknown and newer model ids are other for sub-agents; main keeps the id cut to 60', () => {
  const long = 'future-model-' + 'x'.repeat(80);
  const w = world({ [R1]: { start: T('17:00:00'), end: T('17:30:00') } }, {
    'p/s.jsonl': [plain('17:00:01', R1), line('17:05:00', 'm1', long, U(1, 3, 0, 0))],
    'p/s/subagents/agent-a.jsonl': [line('17:10:00', 'a1', 'brand-new-model-9', U(0, 9, 0, 0))],
  });
  go(w, ['--run', R1]); const u = w.run(R1).usage;
  assert.equal(u.subs.other.n, 1); assert.equal(u.subs.other.out, 9); assert.equal(u.main.model, long.slice(0, 60)); assert.equal(u.main.model.length, 60);
});

test('no end yet: the window runs to now', () => {
  const w = world({ [R1]: { start: T('17:00:00') } }, { 'p/s.jsonl': [plain('17:00:01', R1), line('19:10:00', 'm1', 'claude-sonnet-x', U(0, 6, 0, 0))] });
  go(w, ['--run', R1]); const u = w.run(R1).usage; assert.equal(u.main.out, 6); assert.equal(u.to, T('20:00:00')); assert.equal(u.minutes, 180);
});

test('no record for the run: run.json is left alone and the exit is not 0', () => {
  const w = world({ [R1]: { start: T('17:00:00'), end: T('17:30:00') } }, { 'p/s.jsonl': [plain('17:00:01', 'nothing here')] });
  const r = go(w, ['--run', R1]); assert.notEqual(r.status, 0); assert.equal('usage' in w.run(R1), false);
});

test('read-only on records, other run.json fields kept, nothing left behind', () => {
  const w = world({ [R1]: { start: T('17:00:00'), end: T('17:30:00'), ok: true, picks: 3 } }, { 'p/s.jsonl': [plain('17:00:01', R1), line('17:05:00', 'm1', 'claude-sonnet-x', U(1, 1, 1, 1))] });
  const before = fs.readFileSync(w.rec + '/p/s.jsonl', 'utf8'); go(w, ['--run', R1]);
  assert.equal(fs.readFileSync(w.rec + '/p/s.jsonl', 'utf8'), before);
  assert.equal(w.run(R1).picks, 3); assert.deepEqual(fs.readdirSync(w.ns + '/log/runs/' + R1), ['run.json']);
});

test('prints counts only: no record text, no record path', () => {
  const SECRET = 'unique record words';
  const w = world({ [R1]: { start: T('17:00:00'), end: T('17:30:00') } }, { 'proj-name-qq/sess-qq.jsonl': [plain('17:00:01', R1 + ' ' + SECRET), line('17:05:00', 'm1', 'claude-sonnet-x', U(1, 1, 1, 1), SECRET)] });
  const r = go(w, ['--run', R1]), all = r.stdout + r.stderr;
  assert.ok(!all.includes(SECRET)); assert.ok(!all.includes('proj-name-qq')); assert.ok(!all.includes('sess-qq')); assert.ok(!all.includes(w.rec));
  const bad = go(w, ['--run', 'run-20261207T170001']); assert.ok(!(bad.stdout + bad.stderr).includes(w.rec));
});

test('--prev recomputes a previous run whose usage is partial, and leaves a complete one', () => {
  const full = { main: { model: 'm', in: 1, out: 1, cacheRead: 1, cacheWrite: 1 }, subs: {}, minutes: 1, from: T('17:00:00'), to: T('17:59:00') };
  const w = world({ [R1]: { start: T('17:00:00'), end: T('17:59:00'), usage: Object.assign({}, full, { to: T('17:20:00') }) }, [R2]: { start: T('18:00:00'), end: T('18:30:00') } }, {
    'p/s.jsonl': [plain('17:00:01', R1), line('17:40:00', 'm1', 'claude-sonnet-x', U(0, 11, 0, 0)), plain('18:00:01', R2), line('18:10:00', 'm2', 'claude-sonnet-x', U(0, 22, 0, 0))],
  });
  go(w, ['--run', R2, '--prev']); assert.equal(w.run(R1).usage.main.out, 11); assert.equal(w.run(R2).usage.main.out, 22);
  const w2 = world({ [R1]: { start: T('17:00:00'), end: T('17:59:00'), usage: full }, [R2]: { start: T('18:00:00'), end: T('18:30:00') } }, { 'p/s.jsonl': [plain('17:00:01', R1), line('17:40:00', 'm1', 'claude-sonnet-x', U(0, 11, 0, 0)), plain('18:00:01', R2)] });
  go(w2, ['--run', R2, '--prev']); assert.equal(w2.run(R1).usage.main.out, 1);
});

test('a previous run with no end stops where the next run starts: the tokens of the next run are not counted twice', () => {
  const w = world({ [R1]: { start: T('17:00:00') }, [R2]: { start: T('18:00:00') } }, {
    'p/s.jsonl': [plain('17:00:01', R1), line('17:10:00', 'm1', 'claude-sonnet-x', U(0, 100, 0, 0)), plain('17:11:00', 'last step of ' + R1), plain('18:00:01', R2), line('18:10:00', 'm2', 'claude-sonnet-x', U(0, 40, 0, 0))],
  });
  assert.equal(go(w, ['--run', R2, '--prev']).status, 0);
  assert.equal(w.run(R1).usage.main.out, 100); assert.equal(w.run(R2).usage.main.out, 40);   // the day sums to 140, not 180
  assert.equal(w.run(R1).usage.to, T('17:13:00'), 'the last line that names the run, plus the 120 second margin, comes before the next run');
  // another session of the owner, after the next run began, is not this run's either
  const w2 = world({ [R1]: { start: T('17:00:00') }, [R2]: { start: T('18:00:00') } }, { 'p/s.jsonl': [plain('17:00:01', R1), line('17:10:00', 'm1', 'claude-sonnet-x', U(0, 100, 0, 0)), plain('17:11:00', 'last step of ' + R1), line('19:30:00', 'own', 'claude-sonnet-x', U(0, 999, 0, 0)), plain('19:31:00', R2)] });
  go(w2, ['--run', R2, '--prev']); assert.equal(w2.run(R1).usage.main.out, 100);
});

test('a run with no end stops near its own last step: the owner\'s later work in the same session is not counted, and the minutes are short', () => {
  const NEXT = 'run-20261208T170000', N = '2026-12-08T17:00:00.000Z';
  const w = world({ [R1]: { start: T('17:00:00'), kind: 'session' }, [NEXT]: { start: N } }, {
    'p/s.jsonl': [plain('17:00:01', R1), line('17:10:00', 'm1', 'claude-sonnet-x', U(0, 100, 0, 0)), plain('17:12:00', 'step ' + R1 + ' stopped'),
      line('19:00:00', 'own1', 'claude-sonnet-x', U(0, 5000, 0, 0)), line('23:00:00', 'own2', 'claude-sonnet-x', U(0, 7000, 0, 0)), JSON.stringify({ type: 'user', timestamp: N, message: { content: [{ type: 'text', text: NEXT }] } })],
  });
  const far = new Date('2030-01-01T00:00:00Z'); fs.utimesSync(w.rec + '/p/s.jsonl', far, far);   // the record was "written" after the next run began
  const rr = go(w, ['--run', NEXT, '--prev'], { NS_NOW: '2026-12-08T18:00:00Z' }); assert.equal(rr.status, 0, rr.stdout + rr.stderr);
  const u = w.run(R1).usage;
  assert.equal(u.main.out, 100); assert.equal(u.to, T('17:14:00')); assert.equal(u.minutes, 14);
});

test('--prev counts every earlier run of the last 14 days that has no usage, not only the one before; an old run is left alone', () => {
  const R0 = 'run-20261207T160000', OLD = 'run-20261120T100000';
  const w = world({ [OLD]: { start: '2026-11-20T10:00:00.000Z', end: '2026-11-20T10:30:00.000Z' }, [R0]: { start: T('16:00:00'), end: T('16:30:00'), reach: false }, [R1]: { start: T('17:00:00'), end: T('17:30:00') }, [R2]: { start: T('18:00:00'), end: T('18:30:00') } }, {
    'p/s.jsonl': [plain('16:00:01', R0), line('16:10:00', 'a', 'claude-sonnet-x', U(0, 5, 0, 0)), plain('17:00:01', R1), line('17:10:00', 'b', 'claude-sonnet-x', U(0, 6, 0, 0)), plain('18:00:01', R2), line('18:10:00', 'c', 'claude-sonnet-x', U(0, 7, 0, 0))],
    'p/old.jsonl': [JSON.stringify({ type: 'user', timestamp: '2026-11-20T10:00:01.000Z', message: { content: [{ type: 'text', text: OLD }] } })],
  });
  go(w, ['--run', R2, '--prev']);
  assert.equal(w.run(R0).usage.main.out, 5); assert.equal(w.run(R1).usage.main.out, 6); assert.equal(w.run(R2).usage.main.out, 7);
  assert.equal('usage' in w.run(OLD), false, 'older than 14 days');
});

test('--day totals over the IST day', () => {
  const us = out => ({ main: { model: 'm', in: 1, out, cacheRead: 2, cacheWrite: 3 }, subs: { opus: { n: 1, in: 1, out: 5, cacheRead: 0, cacheWrite: 0 }, sonnet: { n: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, haiku: { n: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, other: { n: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0 } }, minutes: 10 });
  const w = world({ [R1]: { start: T('17:00:00'), usage: us(10) }, [R2]: { start: T('18:00:00'), usage: us(20) }, 'run-20261207T200000': { start: T('20:00:00') }, 'run-20261206T100000': { start: '2026-12-06T10:00:00.000Z', usage: us(99) } }, {});
  const t = JSON.parse(go(w, ['--day', '2026-12-07']).stdout);   // 20:00Z is 01:30 IST on 8 Dec; 6 Dec 10:00Z is 6 Dec IST
  assert.equal(t.runs, 2); assert.equal(t.main.out, 30); assert.equal(t.subs.opus.n, 2); assert.equal(t.minutes, 20);
  const t8 = JSON.parse(go(w, ['--day', '2026-12-08']).stdout); assert.equal(t8.runs, 1); assert.equal(t8.withoutUsage, 1);
});
