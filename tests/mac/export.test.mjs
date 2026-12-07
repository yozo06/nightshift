// Offline checks of tools/export-public.mjs. Each check builds its own made-up source tree, deny list and names file in
// a scratch folder ($NS_TEST_TMP, or the system temp folder). Run: node --test tests/mac/export.test.mjs
// The planted private values are put together at run time, so this file itself passes the real deny list.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = process.env.NS_EXPORT_SCRIPT || path.resolve(HERE, '../../tools/export-public.mjs');
const HAS_GATE = fs.existsSync(path.resolve(HERE, '../../tools/lib.mjs'));
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(process.env.NS_TEST_TMP || os.tmpdir(), 'ns-export-')));
after(() => fs.rmSync(TMP, { recursive:true, force:true }));

const COMPANY = ['acme', 'corp'].join('');
const PLANT = {
  host: 'the wiki is at wiki.' + COMPANY + '.net now',
  email: 'write to ' + ['dev.person', 'example.org'].join('@'),
  home: 'kept in ' + ['', 'Users', 'someone', 'notes'].join('/'),
  name: 'reviewed by Quillby last night',
};
const REPO = ['frob', 'nitz'].join(''), KEY = ['qz', 'x'].join('');
const X = '[A-Za-z0-9._%+-]', DOT = '(?:\\s*[\\[(]\\s*dot\\s*[\\])]\\s*|\\s+dot\\s+)';
const DENY = { patterns: [
  { kind:'email', re:'(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+[@][A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+', why:'any e-mail address' },
  { kind:'email', re:'(?<![A-Za-z0-9._%+-])' + X + '+(?:\\s*[\\[(]\\s*at\\s*[\\])]\\s*[A-Za-z0-9-]+(?:' + DOT + '|\\.)|\\s+at\\s+[A-Za-z0-9-]+' + DOT + ')[A-Za-z0-9-]+', why:'an obfuscated e-mail address' },
  { kind:'company-host', re:COMPANY, why:'the made-up company' },
  { kind:'repository-name', re:REPO + '|\\bwidget\\b', why:'the made-up repository' },
  { kind:'project-key', re:'(?<![A-Za-z0-9])' + KEY.toUpperCase() + '(?![A-Za-z0-9])', why:'the made-up project key' },
  { kind:'ticket-id', re:KEY.toUpperCase() + '[-_]?\\d+', why:'the made-up ticket id' },
  { kind:'commit-hash', re:'(?<![A-Za-z0-9])(?=[0-9a-f]*\\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,11}(?![A-Za-z0-9])', why:'a short hash' },
  { kind:'hosted-page-id', re:'(?<![A-Za-z0-9])(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*\\d)[A-Za-z0-9]{20,31}(?![A-Za-z0-9])', caseSensitive:true, why:'a page id' },
  { kind:'user-folder-path', re:['/', 'Users', '/[^/\\s]+'].join(''), why:'a home folder' },
] };
const NAMES = ['Zarnoff Quillby'];
const MARK = '.export-staging';   // the marker the tool writes into its own staging folder

let n = 0;
// a fresh made-up source tree: files {rel: text}, manifest list (defaults to every file)
function tree(files, manifest) {
  const root = path.join(TMP, 'src' + (++n));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive:true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  fs.writeFileSync(path.join(root, 'public-manifest.json'), JSON.stringify({ files:manifest || Object.keys(files) }));
  const deny = path.join(TMP, 'deny' + n + '.json'); fs.writeFileSync(deny, JSON.stringify(DENY));
  const names = path.join(TMP, 'names' + n + '.json'); fs.writeFileSync(names, JSON.stringify(NAMES));
  return { root, deny, names, out: path.join(TMP, 'out' + n, 'public') };
}
// the names check is required, so a plain run says --no-names unless it brings --names (or --raw: no default at all)
function args(t, extra, out) {
  const x = extra || [];
  return ['--out', out || t.out, '--deny', t.deny, ...(x.includes('--names') || x.includes('--raw') ? [] : ['--no-names']), ...x.filter(a => a !== '--raw')];
}
function run(t, extra, out, script) {
  const r = spawnSync(process.execPath, [script || SCRIPT, ...args(t, extra, out)],
    { env: Object.assign({}, process.env, { NS_ROOT:t.root }), encoding:'utf8' });
  return { code:r.status, stdout:r.stdout, stderr:r.stderr };
}
const CLEAN = { 'README.md':'# a tool\n\nplain words only\n', 'tools/a.mjs':'export const a = 1;\n', 'docs/b.md':'more plain words\n' };
const listing = dir => fs.readdirSync(dir, { recursive:true }).map(String).sort();

test('a clean tree exports, and a second export is byte-identical', () => {
  const t = tree(CLEAN);
  const r1 = run(t);
  assert.equal(r1.code, 0, r1.stderr);
  assert.equal(r1.stdout.trim().split('\n').filter(l => /names not checked/.test(l)).length, 1);
  assert.equal(fs.readFileSync(path.join(t.out, 'EXPORT.json'), 'utf8'), JSON.stringify({ files:3, patterns:DENY.patterns.length, namesChecked:false }) + '\n');
  assert.ok(!fs.existsSync(t.out + '.leaks.json'));
  const out2 = path.join(TMP, 'again' + n, 'public');
  assert.equal(run(t, [], out2).code, 0);
  assert.deepEqual(listing(t.out), listing(out2));
  for (const f of listing(t.out)) {
    if (fs.statSync(path.join(t.out, f)).isDirectory()) continue;
    assert.ok(fs.readFileSync(path.join(t.out, f)).equals(fs.readFileSync(path.join(out2, f))), f + ' differs');
  }
});

test('with --names a clean tree says namesChecked true', { skip: !HAS_GATE && 'the names gate (tools/lib.mjs) is not in this tree yet' }, () => {
  const t = tree(CLEAN);
  const r = run(t, ['--names', t.names]);
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /names not checked/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(t.out, 'EXPORT.json'), 'utf8')).namesChecked, true);
});

// one planted value on line 3 of a manifest file: exit 1, a report without the text, no out folder
function leaks(plant, kind, extra) {
  const t = tree(Object.assign({}, CLEAN, { 'docs/c.md':'line one\nline two\n' + plant + '\nline four\n' }));
  const r = run(t, extra ? extra(t) : []);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(t.out), 'the out folder must be gone');
  const text = fs.readFileSync(t.out + '.leaks.json', 'utf8');
  const rep = JSON.parse(text);
  assert.deepEqual(rep.hits.map(h => [h.file, h.line, h.kind]), [['docs/c.md', 3, kind]]);
  assert.ok(rep.hits.every(h => typeof h.why === 'string' && h.why));
  assert.ok(!text.includes(plant), 'the report must not hold the line');
  for (const w of plant.split(/[\s/]+/).filter(w => w.length > 6)) assert.ok(!text.includes(w), 'the report must not hold the matched text');
  assert.ok(!(r.stdout + r.stderr).includes(plant));
  return rep;
}
test('a planted company host fails the export', () => { leaks(PLANT.host, 'company-host'); });
test('a planted email fails the export', () => { leaks(PLANT.email, 'email'); });
test('a planted absolute home path fails the export', () => { leaks(PLANT.home, 'user-folder-path'); });
test('a planted name from the names file fails the export', { skip: !HAS_GATE && 'the names gate (tools/lib.mjs) is not in this tree yet' }, () => {
  const rep = leaks(PLANT.name, 'person-name', t => ['--names', t.names]);
  assert.equal(rep.namesChecked, true);
});
test('a name hidden in a link is still found', { skip: !HAS_GATE && 'the names gate (tools/lib.mjs) is not in this tree yet' }, () => {
  leaks('see https://example.com/u/zarnoff-q', 'person-name', t => ['--names', t.names]);
});
test('a capitalised company name is found too (every pattern is case-insensitive)', () => {
  leaks('Wiki.' + COMPANY.toUpperCase() + '.net', 'company-host');
});

test('a private-looking file name fails the export, and the report withholds the name', () => {
  const bad = 'notes-' + COMPANY + '.md';
  const t = tree(Object.assign({}, CLEAN, { [bad]:'plain words\n' }));
  const r = run(t);
  assert.equal(r.code, 1);
  assert.ok(!fs.existsSync(t.out));
  const text = fs.readFileSync(t.out + '.leaks.json', 'utf8');
  assert.ok(!text.includes(COMPANY));
  const rep = JSON.parse(text);
  assert.deepEqual(rep.hits.map(h => [h.where, h.line, h.kind, h.entry]), [['file name', 0, 'company-host', 4]]);
});

test('a file not in the manifest is never copied (nor scanned)', () => {
  const t = tree(Object.assign({}, CLEAN, { 'private/secret-notes.md':PLANT.email + '\n' }), Object.keys(CLEAN));
  const r = run(t);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(t.out, 'private')));
  assert.deepEqual(listing(t.out).filter(f => !fs.statSync(path.join(t.out, f)).isDirectory()), ['EXPORT.json', 'README.md', 'docs/b.md', 'tools/a.mjs']);
});

test('--out inside the source is refused and nothing is written', () => {
  const t = tree(CLEAN);
  const before = listing(t.root);
  const r = run(t, [], path.join(t.root, 'out', 'public'));
  assert.equal(r.code, 2);
  assert.match(r.stderr, /inside the source root/);
  assert.deepEqual(listing(t.root), before);
  assert.ok(!fs.existsSync(path.join(t.root, 'out.leaks.json')));
});

test('the source inside --out is refused', () => {
  const t = tree(CLEAN);
  assert.equal(run(t, [], path.dirname(t.root)).code, 2);
});

test('a non-empty --out is refused and left alone', () => {
  const t = tree(CLEAN);
  fs.mkdirSync(t.out, { recursive:true }); fs.writeFileSync(path.join(t.out, 'keep.txt'), 'mine\n');
  const r = run(t);
  assert.equal(r.code, 2); assert.match(r.stderr, /not empty/);
  assert.deepEqual(fs.readdirSync(t.out), ['keep.txt']);
});

test('an --out in a git work tree is refused', () => {
  const t = tree(CLEAN);
  fs.mkdirSync(path.join(path.dirname(t.out), '.git'), { recursive:true });
  const r = run(t);
  assert.equal(r.code, 2); assert.match(r.stderr, /git work tree/);
  assert.ok(!fs.existsSync(t.out));
});

test('wildcards, parent folders, links and missing files in the manifest are refused', () => {
  for (const bad of [['docs/*.md'], ['../x.md'], ['/abs.md'], ['README.md', 'README.md'], ['nope.md'], ['docs']]) {
    const t = tree(CLEAN, bad);
    const r = run(t);
    assert.equal(r.code, 2, JSON.stringify(bad) + ' was not refused');
    assert.ok(!fs.existsSync(t.out));
  }
  const t = tree(CLEAN, ['README.md', 'link.md']);
  fs.symlinkSync(path.join(t.root, 'README.md'), path.join(t.root, 'link.md'));
  assert.equal(run(t).code, 2);
});

test('a deny list with no patterns or a broken pattern is refused', () => {
  const t = tree(CLEAN);
  fs.writeFileSync(t.deny, JSON.stringify({ patterns:[] }));
  assert.equal(run(t).code, 2);
  fs.writeFileSync(t.deny, JSON.stringify({ patterns:[{ kind:'x', re:'(', why:'broken' }] }));
  assert.equal(run(t).code, 2);
  assert.ok(!fs.existsSync(t.out));
});

test('an empty names file is refused', () => {
  const t = tree(CLEAN);
  fs.writeFileSync(t.names, '[]');
  assert.equal(run(t, ['--names', t.names]).code, 2);
});

test('a stale leak report is removed by a clean export', () => {
  const t = tree(CLEAN);
  fs.mkdirSync(path.dirname(t.out), { recursive:true });
  fs.writeFileSync(t.out + '.leaks.json', '{}');
  assert.equal(run(t).code, 0);
  assert.ok(!fs.existsSync(t.out + '.leaks.json'));
});

// ---- hardening round ----
// the kinds in the report of a run that must fail with exit 1; the plant may hold newlines
function leakKinds(plant, extra) {
  const t = tree(Object.assign({}, CLEAN, { 'docs/c.md':'line one\nline two\n' + plant + '\nline four\n' }));
  const r = run(t, extra ? extra(t) : []);
  assert.equal(r.code, 1, JSON.stringify(plant) + ' was not found: ' + r.stdout + r.stderr);
  assert.ok(!fs.existsSync(t.out), 'the out folder must be gone');
  const rep = JSON.parse(fs.readFileSync(t.out + '.leaks.json', 'utf8'));
  return { kinds:[...new Set(rep.hits.map(h => h.kind))].sort(), rep, t };
}
function passes(text) {
  const t = tree(Object.assign({}, CLEAN, { 'docs/c.md':text }));
  const r = run(t);
  assert.equal(r.code, 0, JSON.stringify(text) + ' was refused: ' + r.stdout + r.stderr);
}
const wait = ms => new Promise(res => setTimeout(res, ms));
const deadPid = () => { for (let p = 4000000; ; p--) { try { process.kill(p, 0); } catch (e) { if (e.code === 'ESRCH') return p; } } };

// 1. an interrupted run
test('a killed run leaves no tree at --out; the next run removes the staging folder', async () => {
  const t = tree(Object.assign({}, CLEAN, { 'slow.md':'a'.repeat(40) + '!\n' }));
  const slow = path.join(TMP, 'slowdeny' + n + '.json');
  fs.writeFileSync(slow, JSON.stringify({ patterns:DENY.patterns.concat([{ kind:'slow', re:'^(a+)+$', why:'a test pattern that never finishes' }]) }));
  const child = spawn(process.execPath, [SCRIPT, '--out', t.out, '--deny', slow, '--no-names'], { env:Object.assign({}, process.env, { NS_ROOT:t.root }), stdio:'ignore' });
  const exited = new Promise(res => child.on('exit', res));
  const parent = path.dirname(t.out);
  const staged = () => fs.existsSync(parent) && fs.readdirSync(parent).filter(f => f.startsWith('public.partial-'));
  for (let i = 0; i < 400 && !(staged() && staged().length && fs.existsSync(path.join(parent, staged()[0], 'slow.md'))); i++) await wait(25);
  assert.ok(staged().length === 1, 'the copy must be in a staging folder');
  await wait(200);
  child.kill('SIGKILL'); await exited;
  assert.ok(!fs.existsSync(t.out), 'an unscanned tree must never be at --out');
  assert.ok(!fs.existsSync(t.out + '.leaks.json'));
  assert.equal(staged().length, 1);
  const r = run(t);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(staged(), []);
  assert.ok(fs.existsSync(path.join(t.out, 'EXPORT.json')));
});
test('a failed copy leaves no --out and no staging folder', { skip: process.getuid && process.getuid() === 0 && 'root can read any file' }, () => {
  const t = tree(CLEAN);
  fs.chmodSync(path.join(t.root, 'docs/b.md'), 0);
  const r = run(t);
  fs.chmodSync(path.join(t.root, 'docs/b.md'), 0o644);
  assert.equal(r.code, 2);
  assert.ok(!fs.existsSync(t.out));
  assert.deepEqual(fs.readdirSync(path.dirname(t.out)), []);
});
test('a staging folder left by a dead run is removed; one of a live run, or one that is not a folder, is refused', () => {
  const t = tree(CLEAN);
  const parent = path.dirname(t.out); fs.mkdirSync(parent, { recursive:true });
  const old = t.out + '.partial-' + deadPid();
  fs.mkdirSync(old); fs.writeFileSync(path.join(old, 'half.md'), 'x\n'); fs.writeFileSync(path.join(old, MARK), 'x\n');
  assert.equal(run(t).code, 0);
  assert.ok(!fs.existsSync(old));
  fs.rmSync(t.out, { recursive:true });
  const live = t.out + '.partial-' + process.pid;
  fs.mkdirSync(live); fs.writeFileSync(path.join(live, MARK), 'x\n');
  let r = run(t);
  assert.equal(r.code, 2); assert.ok(fs.existsSync(live)); assert.ok(!fs.existsSync(t.out));
  fs.rmSync(live, { recursive:true });
  const file = t.out + '.partial-' + deadPid();
  fs.writeFileSync(file, 'not a folder\n');
  r = run(t);
  assert.equal(r.code, 2); assert.ok(fs.existsSync(file)); assert.ok(!fs.existsSync(t.out));
});

// 2. the names check is required
test('without --names or --no-names the export refuses; --no-names says so in one line and in EXPORT.json', () => {
  const t = tree(CLEAN);
  let r = run(t, ['--raw']);
  assert.equal(r.code, 2); assert.match(r.stderr, /--names is required/);
  assert.ok(!fs.existsSync(t.out));
  r = run(t, ['--names', t.names, '--no-names']);
  assert.equal(r.code, 2); assert.ok(!fs.existsSync(t.out));
  r = run(t, ['--raw', '--no-names']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim().split('\n').filter(l => /names not checked/.test(l)).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(t.out, 'EXPORT.json'), 'utf8')).namesChecked, false);
});

// 3. case and boundaries
test('tokens in any letter case, next to an underscore or glued into an identifier, are found', () => {
  const C = COMPANY, K = KEY, R = REPO;
  const cap = w => w[0].toUpperCase() + w.slice(1);
  const cases = [
    [C + '_payments', 'company-host'], ['Payments_' + cap(C), 'company-host'], ['x' + C.toUpperCase() + 'tech', 'company-host'], [cap(C), 'company-host'],
    [R + '_backend', 'repository-name'], ['my' + cap(R) + 'Root', 'repository-name'], ['The ' + R.toUpperCase() + ' repo', 'repository-name'],
    [K.toUpperCase() + '-1234', 'ticket-id'], ['branch ' + K + '-1234-fix-it', 'ticket-id'], [K.toUpperCase() + '_1234', 'ticket-id'],
    [cap(K) + '-1234', 'ticket-id'], ['feature_' + K + '-77', 'ticket-id'],
    ['the ' + K + ' project', 'project-key'], ['branch_' + K.toUpperCase() + '_x', 'project-key'],
  ];
  for (const [plant, kind] of cases) assert.ok(leakKinds(plant).kinds.includes(kind), JSON.stringify(plant) + ' did not give ' + kind);
});
test('a project key inside an ordinary word is not a hit', () => { passes('the ' + KEY + 'ography of plain words\n'); });

// 4. the normalised second pass
const HOST = 'wiki.' + COMPANY + '.net';
const pct = s => [...s].map(c => '%' + c.charCodeAt(0).toString(16)).join('');
const wide = s => [...s].map(c => /[a-z]/.test(c) ? String.fromCharCode(c.charCodeAt(0) + 0xfee0) : c).join('');
const mid = (s, ch) => s.slice(0, 7) + ch + s.slice(7);
test('a company host hidden by escapes, joins or invisible characters is found', () => {
  const plants = {
    join: "const h = 'wiki." + COMPANY.slice(0, 4) + "' + '" + COMPANY.slice(4) + ".net';",
    join2: 'const h = "wiki.' + COMPANY.slice(0, 4) + '"+"' + COMPANY.slice(4) + '.net";',
    percent: pct(HOST), percentDouble: pct(pct(HOST)),
    zeroWidth: mid(HOST, '​'), softHyphen: mid(HOST, '­'), bom: mid(HOST, '﻿'),
    fullwidth: wide(HOST),
    unicode: HOST.slice(0, 5) + '\\u00' + HOST.charCodeAt(5).toString(16) + HOST.slice(6),
    hex: HOST.slice(0, 5) + '\\x' + HOST.charCodeAt(5).toString(16) + HOST.slice(6),
    entity: HOST.slice(0, 5) + '&#' + HOST.charCodeAt(5) + ';' + HOST.slice(6),
    entityHex: HOST.slice(0, 5) + '&#x' + HOST.charCodeAt(5).toString(16) + ';' + HOST.slice(6),
    split: 'see wiki.' + COMPANY.slice(0, 4) + '\n' + COMPANY.slice(4) + '.net please',
  };
  for (const [how, plant] of Object.entries(plants)) assert.ok(leakKinds(plant).kinds.includes('company-host'), how + ' was not found');
});
test('a split value is reported once, on the first of its two lines', () => {
  const { rep } = leakKinds('see wiki.' + COMPANY.slice(0, 4) + '\n' + COMPANY.slice(4) + '.net please');
  assert.deepEqual(rep.hits.map(h => [h.file, h.line, h.kind]), [['docs/c.md', 3, 'company-host']]);
});
test('harmless escapes and joins still export', () => {
  passes("const a = 'x' + 'y'; // 100% sure, %41 and \\u0041 and \\x41 and &#65; and café\n");
});

// 4b. text that is not UTF-8, and letters outside ASCII in a path
test('a file that is not valid UTF-8 is a hit of kind not-text', () => {
  const t = tree(Object.assign({}, CLEAN, { 'blob.dat':'x' }));
  fs.writeFileSync(path.join(t.root, 'blob.dat'), Buffer.from([0x68, 0x69, 0x80, 0xe3, 0x0a]));
  const r = run(t);
  assert.equal(r.code, 1);
  const rep = JSON.parse(fs.readFileSync(t.out + '.leaks.json', 'utf8'));
  assert.deepEqual(rep.hits.map(h => [h.file, h.line, h.kind]), [['blob.dat', 0, 'not-text']]);
});
test('a letter outside ASCII in a manifest path is a hit, and the report withholds the path', () => {
  const bad = 'notes-а.md';
  const t = tree(Object.assign({}, CLEAN, { [bad]:'plain words\n' }));
  const r = run(t);
  assert.equal(r.code, 1);
  const text = fs.readFileSync(t.out + '.leaks.json', 'utf8');
  assert.ok(!text.includes('notes-'));
  assert.deepEqual(JSON.parse(text).hits.map(h => [h.where, h.kind]), [['file name', 'non-ascii-path']]);
});

// 5. .git in a manifest path
test('a manifest path with a .git segment, in any letter case, is refused', () => {
  for (const bad of ['.git/config', 'docs/.GIT/config', 'x/.Git']) {
    const t = tree(Object.assign({}, CLEAN, { [bad]:'plain\n' }), ['README.md', bad]);
    const r = run(t);
    assert.equal(r.code, 2, bad + ' was not refused'); assert.match(r.stderr, /\.git/);
    assert.ok(!fs.existsSync(t.out));
  }
});

// 6. --out in another letter case
const CASE_INSENSITIVE = fs.existsSync(TMP.replace(/ns-export-(.*)$/, (m, a) => 'NS-EXPORT-' + a));
test('--out that names the source in another letter case is the same place', { skip: !CASE_INSENSITIVE && 'this disk is case-sensitive' }, () => {
  const t = tree(CLEAN);
  const before = listing(t.root);
  const other = path.join(path.dirname(t.root), path.basename(t.root).toUpperCase(), 'pub');
  const r = run(t, [], other);
  assert.equal(r.code, 2, r.stderr); assert.match(r.stderr, /inside the source root/);
  assert.deepEqual(listing(t.root), before);
});

// 7. a crash in the names gate
test('a names gate that crashes refuses with exit 2 and does not echo a name', () => {
  const t = tree(CLEAN);
  const NAME = 'Zarnoff' + 'Secretname';
  for (const [how, lib] of [
    ['makeGate throws', 'export function makeGate() { throw new Error("' + NAME + '"); }\n'],
    ['import fails', 'export function makeGate( {\n'],
  ]) {
    const dir = path.join(TMP, 'gate' + (++n)); fs.mkdirSync(path.join(dir, 'tools'), { recursive:true });
    fs.copyFileSync(SCRIPT, path.join(dir, 'tools', 'export-public.mjs'));
    fs.writeFileSync(path.join(dir, 'tools', 'lib.mjs'), lib);
    const r = run(t, ['--names', t.names], path.join(TMP, 'gateout' + n, 'public'), path.join(dir, 'tools', 'export-public.mjs'));
    assert.equal(r.code, 2, how + ': ' + r.stderr);
    assert.match(r.stderr, /names gate failed to start/);
    assert.ok(!(r.stdout + r.stderr).includes(NAME));
    assert.ok(!fs.existsSync(path.join(TMP, 'gateout' + n, 'public')));
  }
  const dir = path.join(TMP, 'gate' + (++n)); fs.mkdirSync(path.join(dir, 'tools'), { recursive:true });
  fs.copyFileSync(SCRIPT, path.join(dir, 'tools', 'export-public.mjs'));
  fs.writeFileSync(path.join(dir, 'tools', 'lib.mjs'), 'export function makeGate() { return { size:1, dirty() { throw new Error("' + NAME + '"); } }; }\n');
  const r = run(t, ['--names', t.names], path.join(TMP, 'gateout' + n, 'public'), path.join(dir, 'tools', 'export-public.mjs'));
  assert.equal(r.code, 2, r.stderr);
  assert.ok(!(r.stdout + r.stderr).includes(NAME));
  assert.ok(!fs.existsSync(path.join(TMP, 'gateout' + n, 'public')));
});

// 8. long lines
test('a line over 20,000 characters is a hit of kind long-line and is not fed to the patterns', () => {
  const t = tree(Object.assign({}, CLEAN, { 'docs/long.md':'ok\n' + 'a'.repeat(200000) + '!\n' }));
  const slow = path.join(TMP, 'slowdeny' + n + '.json');
  fs.writeFileSync(slow, JSON.stringify({ patterns:DENY.patterns.concat([{ kind:'slow', re:'^(a+)+$', why:'a test pattern that never finishes' }]) }));
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [SCRIPT, '--out', t.out, '--deny', slow, '--no-names'], { env:Object.assign({}, process.env, { NS_ROOT:t.root }), encoding:'utf8', timeout:60000 });
  assert.equal(r.status, 1, r.stderr);
  assert.ok(Date.now() - t0 < 30000);
  const rep = JSON.parse(fs.readFileSync(t.out + '.leaks.json', 'utf8'));
  assert.deepEqual(rep.hits.map(h => [h.file, h.line, h.kind]), [['docs/long.md', 2, 'long-line']]);
});
test('a line of exactly 20,000 characters is scanned as usual', () => { passes('b'.repeat(20000) + '\n'); });

// 9. the new patterns
test('an obfuscated e-mail, a short hash and a bare page id are found', () => {
  const user = 'dev.person', dom = 'example';
  assert.ok(leakKinds(user + ' [at] ' + dom + ' [dot] org').kinds.includes('email'));
  assert.ok(leakKinds(user + ' at ' + dom + ' dot org').kinds.includes('email'));
  assert.ok(leakKinds(user + '(at)' + dom + '.org').kinds.includes('email'));
  assert.ok(leakKinds('fixed in ' + ['9f3c', '2a1b7'].join('')).kinds.includes('commit-hash'));
  assert.ok(leakKinds('open ' + ['AbCdEf', 'GhIjKl', 'MnOpQr', '7x2'].join('')).kinds.includes('hosted-page-id'));
});
test('ordinary prose, plain words and one-case runs are not hits of the new patterns', () => {
  passes('look at foo.js and then read it. Arrive at noon. A dead beef is not a hash: deadbeef. ' + 'c'.repeat(26) + ' ' + 'AbCdEfGhIjKlMnOp' + '\n');
});

// ---- last pass ----
const UC = (...c) => String.fromCharCode(...c);   // letters built at run time, so this file holds no look-alike letter itself
test('look-alike, combining and default-ignorable characters inside a company host are found', () => {
  const plants = {
    graphemeJoiner: mid(HOST, UC(0x34f)), variationSelector: mid(HOST, UC(0xfe0f)), hangulFiller: mid(HOST, UC(0x3164)),
    halfwidthFiller: mid(HOST, UC(0xffa0)), combiningAcute: mid(HOST, UC(0x301)), tagVariation: mid(HOST, String.fromCodePoint(0xe0100)),
  };
  for (const [how, plant] of Object.entries(plants)) assert.ok(leakKinds(plant).kinds.includes('company-host'), how + ' was not found');
});
test('a Latin letter swapped for a Cyrillic or Greek look-alike is a hit of kind mixed-script', () => {
  for (const [how, ch] of [['cyrillic', UC(0x430)], ['greek', UC(0x3bf)]]) {
    const plant = 'see ' + HOST.replace(/[ao]/, ch) + ' please';
    assert.ok(leakKinds(plant).kinds.includes('mixed-script'), how + ' was not found');
  }
  assert.ok(leakKinds('see wi' + UC(0x301) + 'ki.' + COMPANY.slice(0, 2) + UC(0x430) + COMPANY.slice(3) + ' please').kinds.includes('mixed-script'));
});
test('a word in one script, or Latin next to Cyrillic with a space, is not a mixed-script hit', () => {
  passes(UC(0x43f, 0x440, 0x438, 0x432, 0x435, 0x442) + ' ' + UC(0x3b1, 0x3b2, 0x3b3) + ' cafe latin words\n');
});
test('the tool, its tests and the public text files hold no mixed-script word', () => {
  const root = path.resolve(HERE, '../..');
  const files = { 'tools/export-public.mjs':SCRIPT, 'tests/mac/export.test.mjs':fileURLToPath(import.meta.url), 'README.md':path.join(root, 'README.md'), 'DIRECTION.md':path.join(root, 'DIRECTION.md') };
  const have = Object.fromEntries(Object.entries(files).filter(([, p]) => fs.existsSync(p)).map(([k, p]) => [k, fs.readFileSync(p, 'utf8')]));
  const t = tree(have);
  const r = run(t);
  assert.ok(r.code === 0 || fs.existsSync(t.out + '.leaks.json'), r.stderr);
  if (r.code === 1) assert.ok(!JSON.parse(fs.readFileSync(t.out + '.leaks.json', 'utf8')).hits.some(h => h.kind === 'mixed-script'));
});

test('an encoded host with a stray invalid byte beside it is still found', () => {
  for (const plant of ['%ff' + pct(HOST), pct(HOST) + '%ff', '%ff' + pct(HOST) + '%ff', '%c3' + pct(HOST) + '%80%ff'])
    assert.ok(leakKinds(plant).kinds.includes('company-host'), plant.slice(0, 8) + ' was not found');
});

test('a host written with an escaped astral letter (surrogate pair) is found', () => {
  const c = 0x1d41a - 0x10000 + HOST.charCodeAt(7) - 97;   // the mathematical bold small letter for the 8th character
  const esc = '\\u' + (0xd800 + (c >> 10)).toString(16) + '\\u' + (0xdc00 + (c & 0x3ff)).toString(16);
  assert.ok(!(HOST.slice(0, 7) + esc + HOST.slice(8)).includes(COMPANY), 'the escape must not spell the host by itself');
  assert.ok(leakKinds(HOST.slice(0, 7) + esc + HOST.slice(8)).kinds.includes('company-host'));
});
test('a line that is under 20,000 characters but longer once normalised is a hit of kind long-line', () => {
  const { rep } = leakKinds('ﬃ'.repeat(7000));
  assert.deepEqual(rep.hits.map(h => [h.line, h.kind]), [[3, 'long-line']]);
});
test('a one-case run of 20 to 31 letters and a digit is not a hit of a caseSensitive pattern', () => {
  passes('q'.repeat(12) + '7' + 'q'.repeat(12) + '\n');
});
test('a leak leaves no staging folder beside --out', () => {
  const { t } = leakKinds(PLANT.host);
  assert.deepEqual(fs.readdirSync(path.dirname(t.out)).filter(f => f.includes('.partial-')), []);
});

test('a value split over a blank line, an indented line or a CR-only line end is found', () => {
  const head = 'see wiki.' + COMPANY.slice(0, 4), tail = COMPANY.slice(4) + '.net please';
  for (const [how, sep] of [['blank', '\n\n'], ['blanks with spaces', '\n  \n\t\n'], ['indented', '\n    '], ['cr only', '\r'], ['cr blank', '\r\r'], ['crlf indented', '\r\n  ']])
    assert.ok(leakKinds(head + sep + tail).kinds.includes('company-host'), how + ' was not found');
});

test('a staging-like folder without the tool\'s marker is refused and left alone', () => {
  const t = tree(CLEAN);
  fs.mkdirSync(path.dirname(t.out), { recursive:true });
  const other = t.out + '.partial-' + deadPid();
  fs.mkdirSync(other); fs.writeFileSync(path.join(other, 'mine.txt'), 'keep\n');
  const r = run(t);
  assert.equal(r.code, 2, r.stderr); assert.match(r.stderr, /not made by this tool/);
  assert.deepEqual(fs.readdirSync(other), ['mine.txt']);
  assert.ok(!fs.existsSync(t.out));
});
test('the marker is not in the exported tree', () => {
  const t = tree(CLEAN);
  assert.equal(run(t).code, 0);
  assert.ok(!listing(t.out).includes(MARK));
});

test('a report that cannot be written gives one line and exit 1, no stack trace', () => {
  const t = tree(Object.assign({}, CLEAN, { 'docs/c.md':PLANT.host + '\n' }));
  fs.mkdirSync(t.out + '.leaks.json', { recursive:true });
  const r = run(t);
  assert.equal(r.code, 1, r.stderr);
  assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
  assert.match(r.stderr, /report could not be written/);
  assert.doesNotMatch(r.stderr, /\n\s+at |node:internal/);
  assert.ok(!(r.stdout + r.stderr).includes(COMPANY));
  assert.ok(!fs.existsSync(t.out));
  assert.deepEqual(fs.readdirSync(path.dirname(t.out)).filter(f => f.includes('.partial-')), []);
});

// the two deny shapes that were quadratic (an e-mail run with no start anchor, a host with a free class on both sides),
// made up here the way the deny list now writes them
test('long lines just under the cap are scanned in linear time (200 lines of 19,999 characters in under 5 seconds)', () => {
  const t = tree(Object.assign({}, CLEAN, { 'docs/wide.md':('a'.repeat(19999) + '\n').repeat(200) }));
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [SCRIPT, ...args(t)], { env:Object.assign({}, process.env, { NS_ROOT:t.root }), encoding:'utf8', timeout:120000 });
  const ms = Date.now() - t0;
  assert.equal(r.status, 0, r.stderr);
  assert.ok(ms < 5000, 'took ' + ms + ' ms');
});
