// Tests for tools/settings.mjs and for how the tools use it.   node --test tests/mac/settings.test.mjs
// Throwaway folders only. NS_SETTINGS_TOOL: a deliberately broken copy, to prove the tests can fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), FIX = HERE + '/fixtures/', TOOLS = path.resolve(HERE, '../../tools');
const SETTINGS = process.env.NS_SETTINGS_TOOL || TOOLS + '/settings.mjs';
const TMP = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ns-settings-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));   // a test removes what it made
const GOOD = JSON.parse(fs.readFileSync(FIX + 'config.test.json', 'utf8'));
let k = 0;
// a root folder with the given settings (null: no config.json at all)
const root = cfg => { const d = TMP + '/r' + (++k); fs.mkdirSync(d + '/log/runs', { recursive: true }); if (cfg !== null) fs.writeFileSync(d + '/config.json', JSON.stringify(cfg)); return d; };
const without = key => { const c = Object.assign({}, GOOD); delete c[key]; return c; };
// call one exported function of settings.mjs in a child process
const call = (dir, fn, env) => spawnSync(process.execPath, ['--input-type=module', '-e', `import * as S from ${JSON.stringify(SETTINGS)}; console.log(JSON.stringify(S.${fn}()));`],
  { encoding: 'utf8', env: Object.assign({}, process.env, { NS_ROOT: dir, NS_RECORDS_ROOT: '' }, env || {}) });
const NEEDED = { repoPath: 'repoPath', prLinkBase: 'prLinkBase', projectKey: 'projectKey', repository: 'repository', pageSlug: 'pageSlug', botAccounts: 'botAccounts', recordsRoot: 'recordsRoot', fetchUrl: 'fetchUrl', authorId: 'authorId' };

test('every key a tool needs is returned when the file holds it', () => {
  const d = root(GOOD);
  for (const [fn, key] of Object.entries(NEEDED)) {
    const r = call(d, fn); assert.equal(r.status, 0, fn + ': ' + r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), GOOD[key], fn);
  }
});

test('a missing key stops the tool with one plain line that names the key, and there is no built-in value', () => {
  for (const [fn, key] of Object.entries(NEEDED)) {
    for (const d of [root(without(key)), root(null)]) {
      const r = call(d, fn);
      assert.equal(r.status, 78, fn); assert.equal(r.stdout, '', fn + ': nothing on stdout');
      const lines = r.stderr.trim().split('\n');
      assert.equal(lines.length, 1, fn + ': one line'); assert.ok(lines[0].includes('"' + key + '"'), fn + ': names the key: ' + lines[0]);
    }
  }
});

test('a value of the wrong kind counts as missing', () => {
  const bad = { prLinkBase: ['javascript:alert(1)', 'code.example.com/pulls/', '', 5, 'https://a b/'], botAccounts: [[], 'ci-bot', [1], [''], null], pageSlug: ['', '   ', 7, null], repoPath: ['', 3] };
  for (const [key, values] of Object.entries(bad)) for (const v of values) {
    const r = call(root(Object.assign({}, GOOD, { [key]: v })), key);
    assert.equal(r.status, 78, key + ' = ' + JSON.stringify(v)); assert.ok(r.stderr.includes('"' + key + '"'));
  }
  const damaged = root(null); fs.writeFileSync(damaged + '/config.json', '{ not json');
  assert.equal(call(damaged, 'pageSlug').status, 78, 'a damaged file holds nothing');
  const list = root(null); fs.writeFileSync(list + '/config.json', '["pageSlug"]');
  assert.equal(call(list, 'pageSlug').status, 78, 'a file that is not an object holds nothing');
});

test('a path starts from the home folder when it starts with ~/; the records folder can be moved by NS_RECORDS_ROOT', () => {
  const d = root(Object.assign({}, GOOD, { repoPath: '~/code/example-repo' }));
  assert.equal(JSON.parse(call(d, 'repoPath').stdout), os.homedir() + '/code/example-repo');
  assert.equal(JSON.parse(call(d, 'recordsRoot', { NS_RECORDS_ROOT: '/moved/records' }).stdout), '/moved/records');
  const none = root(without('recordsRoot'));
  assert.equal(JSON.parse(call(none, 'recordsRoot', { NS_RECORDS_ROOT: '/moved/records' }).stdout), '/moved/records', 'the test setting needs no file key');
});

test('knownWords is optional: none when absent, and the file is read again for each root', () => {
  assert.deepEqual(JSON.parse(call(root(without('knownWords')), 'knownWords').stdout), []);
  assert.deepEqual(JSON.parse(call(root(GOOD), 'knownWords').stdout), GOOD.knownWords);
  const one = root(GOOD), two = root(Object.assign({}, GOOD, { pageSlug: 'a-different-page' }));
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import * as S from ${JSON.stringify(SETTINGS)};
    process.env.NS_ROOT = ${JSON.stringify(one)}; const a = S.pageSlug(); process.env.NS_ROOT = ${JSON.stringify(two)}; console.log(JSON.stringify([a, S.pageSlug()]));`], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(r.stdout), [GOOD.pageSlug, 'a-different-page']);
});

test('ownerNames and generatedPaths are optional: none when absent', () => {
  for (const key of ['ownerNames', 'generatedPaths']) {
    assert.deepEqual(JSON.parse(call(root(without(key)), key).stdout), [], key);
    assert.deepEqual(JSON.parse(call(root(GOOD), key).stdout), GOOD[key], key);
    assert.deepEqual(JSON.parse(call(root(Object.assign({}, GOOD, { [key]: 'not a list' })), key).stdout), [], key + ': a value of the wrong kind counts as absent');
  }
});

test('the root folder is the one above tools/ unless NS_ROOT moves it', () => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import * as S from ${JSON.stringify(SETTINGS)}; delete process.env.NS_ROOT; console.log(JSON.stringify([S.defaultRoot(), S.toolRoot()]));`], { encoding: 'utf8' });
  const [d, t] = JSON.parse(r.stdout); assert.equal(d, path.dirname(path.dirname(SETTINGS))); assert.equal(t, d);
});

test('the privacy filter leaves the words of knownWords alone and still masks other name parts', async () => {
  const d = root(GOOD);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { makeGate } from ${JSON.stringify(TOOLS + '/lib.mjs')};
    const g = makeGate(['Acme Widgetco Person']); console.log(JSON.stringify(g.clean('acme and widgetco and person')));`], { encoding: 'utf8', env: Object.assign({}, process.env, { NS_ROOT: d }) });
  assert.equal(r.status, 0, r.stderr); assert.equal(JSON.parse(r.stdout), 'acme and widgetco and [name]');
  const bare = spawnSync(process.execPath, ['--input-type=module', '-e', `import { makeGate } from ${JSON.stringify(TOOLS + '/lib.mjs')};
    const g = makeGate(['Acme Widgetco Person']); console.log(JSON.stringify(g.clean('acme and widgetco and person')));`], { encoding: 'utf8', env: Object.assign({}, process.env, { NS_ROOT: root(without('knownWords')) }) });
  assert.equal(JSON.parse(bare.stdout), '[name] and [name] and [name]', 'without the setting the words are masked like any name');
});

test('a tool that needs a missing key stops before it writes anything', () => {
  // usage.mjs needs the records folder: the run file must stay as it was
  const d = root(without('recordsRoot')), run = d + '/log/runs/run-20261207T170000';
  fs.mkdirSync(run, { recursive: true }); fs.writeFileSync(run + '/run.json', JSON.stringify({ start: '2026-12-07T17:00:00.000Z', end: '2026-12-07T17:30:00.000Z' }));
  const before = fs.readFileSync(run + '/run.json', 'utf8');
  const r = spawnSync(process.execPath, [TOOLS + '/usage.mjs', '--run', 'run-20261207T170000'], { encoding: 'utf8', env: Object.assign({}, process.env, { NS_ROOT: d, NS_RECORDS_ROOT: '' }) });
  assert.equal(r.status, 78); assert.ok(r.stderr.includes('"recordsRoot"')); assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.equal(fs.readFileSync(run + '/run.json', 'utf8'), before);
  // now.mjs needs the page id before it builds the file that holds the call
  const d2 = root(without('pageSlug')), run2 = d2 + '/log/runs/run-20261207T170000';
  fs.mkdirSync(run2, { recursive: true }); fs.writeFileSync(run2 + '/run.json', JSON.stringify({ v: 1, kind: 'night', start: '2026-12-07T17:00:00.000Z', reach: false }));
  fs.writeFileSync(d2 + '/log/x', 'x');
  const sess = d2 + '/records/p'; fs.mkdirSync(sess, { recursive: true });
  const r2 = spawnSync(process.execPath, [TOOLS + '/now.mjs', 'stop', '--reason', 'vpn', '--run', 'run-20261207T170000'], { encoding: 'utf8', env: Object.assign({}, process.env, { NS_ROOT: d2, NS_RECORDS_ROOT: d2 + '/records', NS_NOW: '2026-12-07T17:05:00Z' }) });
  assert.notEqual(r2.status, 0); assert.equal(fs.existsSync(run2 + '/out'), false, 'no ops file was written');
});

test('config.example.json lists exactly the keys the tools use, and none of them could hold a credential', () => {
  const ex = JSON.parse(fs.readFileSync(HERE + '/../../config.example.json', 'utf8'));
  const keys = Object.keys(ex).filter(x => x !== '_about').sort();
  assert.deepEqual(keys, Object.keys(GOOD).sort());
  assert.ok(!keys.some(x => /secret|token|password|passwd|apikey|credential/i.test(x)), 'no key that could hold a credential');
  for (const f of ['settings.mjs', 'lib.mjs']) {   // the only two files that name a key
    const text = fs.readFileSync(TOOLS + '/' + f, 'utf8');
    for (const m of text.matchAll(/\b(?:need|want)\('([A-Za-z]+)'/g)) assert.ok(keys.includes(m[1]), f + ' reads a key that config.example.json does not list: ' + m[1]);
  }
});
