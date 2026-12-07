#!/usr/bin/env node
// Makes the public copy of Night Shift. Local files only: no network, no git, nothing created online.
//
//   node tools/export-public.mjs --out <dir> --deny <deny.json> (--names <names.json> | --no-names) [--manifest <file>]
//
// 1. Copies ONLY the files named in public-manifest.json (explicit paths, no wildcards) from the source root into a
//    staging folder beside --out (<out>.partial-<pid>). --out itself is never written until the scan is clean.
// 2. Scans every staged file and every file name with every deny pattern (all case-insensitive, except a pattern that
//    says "caseSensitive": true because its meaning is the case), and with the names gate (makeGate in tools/lib.mjs).
//    Each line is scanned as written and again normalised (NFKD, combining marks and invisible characters removed, %XX,
//    \uXXXX, \xXX and &#NN; escapes decoded, 'a' + 'b' joined), a run of letters that mixes Latin with Cyrillic or Greek
//    is a hit of its own, and each line is also scanned joined to the next non-blank line (as written, and with that
//    line's leading spaces removed). Lines end at \r\n, \r or \n.
//    --names is required; --no-names skips the names gate on purpose and the export says so.
// 3. Any hit: exit 1, a report at <out>.leaks.json (beside the out folder, not in it) with file, line, kind and the
//    pattern's "why" only, never the matched text, and the staging folder is removed.
//    No hit: <out>/EXPORT.json = {files, patterns, namesChecked} is written (no dates: two exports are byte-identical),
//    the staging folder is renamed to --out, exit 0.
// Refusals (bad arguments, --out inside the source, --out not empty, --out in a git work tree, a bad manifest, deny list
// or names gate, a failed copy): exit 2, and --out is not written. A staging folder left by a killed run is removed by
// the next run, but only when it holds the marker this tool wrote (any other folder with that name, or one of a running
// export, is refused). The folder beside --out is never zipped or published, and a .partial- folder is not a scanned tree.
// If a leak is found and the report cannot be written, one line says so; the exit code stays 1.
// Not seen by the scan: text that is encoded, reversed, or built at run time from pieces.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const refuse = msg => { console.error('export refused: ' + msg); process.exit(2); };

// ---- arguments ----
const WITH_VALUE = new Set(['out', 'deny', 'names', 'manifest']);
const opt = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length;) {
  const k = argv[i], name = typeof k === 'string' && k.startsWith('--') ? k.slice(2) : '';
  if (name !== 'no-names' && !WITH_VALUE.has(name)) refuse('unknown argument ' + JSON.stringify(k));
  if (Object.hasOwn(opt, name)) refuse(k + ' given twice');
  if (name === 'no-names') { opt[name] = true; i += 1; continue; }
  const v = argv[i + 1];
  if (typeof v !== 'string' || !v || v.startsWith('--')) refuse('missing value for ' + k);
  opt[name] = v; i += 2;
}
if (!opt.out) refuse('--out is required');
if (!opt.deny) refuse('--deny is required');
if (opt.names && opt['no-names']) refuse('give --names or --no-names, not both');
if (!opt.names && !opt['no-names']) refuse('--names is required (or pass --no-names to leave the names check out on purpose)');

// ---- where things are ----
// the real path of p, also when p (or its last parts) does not exist yet
function realish(p) {
  let cur = path.resolve(p); const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest.reverse()); }
    catch (e) { const up = path.dirname(cur); if (up === cur) return path.resolve(p); rest.push(path.basename(cur)); cur = up; }
  }
}
const inside = (a, b) => a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);

let ROOT;
try { ROOT = fs.realpathSync.native(path.resolve(process.env.NS_ROOT || path.join(HERE, '..'))); } catch (e) { refuse('the source root does not exist'); }
if (!fs.statSync(ROOT).isDirectory()) refuse('the source root is not a folder');
const OUT = realish(opt.out);
const REPORT = OUT + '.leaks.json';

if (inside(OUT, ROOT)) refuse('--out is inside the source root');
if (inside(ROOT, OUT)) refuse('the source root is inside --out');
if (fs.existsSync(OUT)) {
  const st = fs.lstatSync(OUT);
  if (!st.isDirectory()) refuse('--out exists and is not a folder');
  if (fs.readdirSync(OUT).length) refuse('--out is not empty');
}
for (let d = OUT; ; d = path.dirname(d)) {
  if (fs.existsSync(path.join(d, '.git'))) refuse('--out is in a git work tree');
  if (path.dirname(d) === d) break;
}

// ---- the deny list ----
let deny;
try { deny = JSON.parse(fs.readFileSync(path.resolve(opt.deny), 'utf8')); } catch (e) { refuse('the deny list cannot be read as JSON'); }
if (!deny || !Array.isArray(deny.patterns) || !deny.patterns.length) refuse('the deny list has no patterns');
const PATS = deny.patterns.map((p, i) => {
  if (!p || typeof p.re !== 'string' || !p.re || typeof p.kind !== 'string' || !p.kind || typeof p.why !== 'string' || !p.why) refuse('deny pattern ' + (i + 1) + ' needs kind, re and why');
  const flags = p.flags === undefined ? '' : p.flags;
  if (typeof flags !== 'string' || !/^[imsu]*$/.test(flags)) refuse('deny pattern ' + (i + 1) + ' has bad flags');
  if (p.caseSensitive !== undefined && typeof p.caseSensitive !== 'boolean') refuse('deny pattern ' + (i + 1) + ' has a bad caseSensitive');
  // every pattern is case-insensitive; only a pattern whose meaning is the case (a mixed-case run) opts out
  const all = p.caseSensitive ? flags.replace('i', '') : [...new Set(flags + 'i')].join('');
  try { return { kind:p.kind, why:p.why, re:new RegExp(p.re, all) }; } catch (e) { refuse('deny pattern ' + (i + 1) + ' does not compile'); }
});

// ---- the names gate (optional) ----
let gate = null;
if (opt.names) {
  let names;
  try { names = JSON.parse(fs.readFileSync(path.resolve(opt.names), 'utf8')); } catch (e) { refuse('the names file cannot be read as JSON'); }
  if (!Array.isArray(names) || !names.some(n => typeof n === 'string' && n.trim())) refuse('the names file is empty or not a list of names');
  const lib = path.join(HERE, 'lib.mjs');
  if (!fs.existsSync(lib)) refuse('--names needs the names gate (tools/lib.mjs), which is not beside this script');
  // a crash in the gate is a refusal (exit 2), never a leak (exit 1); the message may hold a name, so only its kind is said
  try { gate = (await import(pathToFileURL(lib).href)).makeGate(names); }
  catch (e) { refuse('the names gate failed to start (' + (e && (e.code || e.name) || 'error') + '); nothing was exported'); }
  if (!gate || typeof gate.dirty !== 'function' || !gate.size) refuse('the names gate has no name to look for (names under 4 letters or common words only)');
}

// ---- the manifest ----
const manifestPath = path.resolve(opt.manifest || path.join(ROOT, 'public-manifest.json'));
let manifest;
try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch (e) { refuse('the manifest cannot be read as JSON'); }
if (!manifest || !Array.isArray(manifest.files) || !manifest.files.length) refuse('the manifest has no files');
const FILES = [];
const seen = new Set();
manifest.files.forEach((f, i) => {
  const n = 'manifest entry ' + (i + 1);
  if (typeof f !== 'string' || !f) refuse(n + ' is not a path');
  if (/[*?[\]{}!\\]/.test(f)) refuse(n + ' has a wildcard or a backslash; name each file');
  if (f.startsWith('/') || f.endsWith('/') || path.posix.normalize(f) !== f || f.split('/').some(s => !s || s === '.' || s === '..')) refuse(n + ' is not a plain relative path');
  if (f.split('/').some(s => s.toLowerCase().replace(/[. ]+$/, '') === '.git')) refuse(n + ' has a .git folder or file in its path');
  if (f === 'EXPORT.json') refuse(n + ' is EXPORT.json, which the export writes itself');
  if (seen.has(f)) refuse(n + ' is listed twice');
  seen.add(f);
  const src = path.join(ROOT, f);
  let st;
  try { st = fs.lstatSync(src); } catch (e) { refuse(n + ' does not exist in the source'); }
  if (st.isSymbolicLink()) refuse(n + ' is a link; only plain files are copied');
  if (!st.isFile()) refuse(n + ' is not a file');
  if (!inside(fs.realpathSync.native(src), ROOT)) refuse(n + ' is outside the source root');
  FILES.push(f);
});

// ---- scan ----
const MAX_LINE = 20000;   // a longer line is not fed to the patterns (slow); it is a hit to review by hand
const EDGE = 2000;        // of two neighbouring lines, the scan joins the last and first EDGE characters
const LONG = { kind:'long-line', why:'a line over ' + MAX_LINE.toLocaleString('en-US') + ' characters is not scanned; review it by hand' };
const NOT_TEXT = { kind:'not-text', why:'a file that is not valid UTF-8 text cannot be scanned' };

// the line as a reader or a runtime would see it: NFKD, combining marks and default-ignorable characters gone, %XX (bad
// bytes become U+FFFD), \uXXXX, \xXX and &#NN; escapes decoded, 'a' + 'b' joined. Repeats while it changes (double encoding).
const UNSEEN = /[\p{M}\p{Default_Ignorable_Code_Point}\p{Cf}]/gu;
const MIXED = /[\p{L}\p{M}]+/gu, LATIN = /\p{Script=Latin}/u, OTHER = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;
const mixedScript = t => (t.replace(/\p{Default_Ignorable_Code_Point}/gu, '').match(MIXED) || []).some(r => LATIN.test(r) && OTHER.test(r));
const cp = (n, m) => (n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)) ? String.fromCodePoint(n) : m;
const DECODERS = [
  [/(?:%[0-9a-f]{2})+/gi, m => new TextDecoder().decode(Uint8Array.from(m.match(/%[0-9a-f]{2}/gi), h => parseInt(h.slice(1), 16)))],
  [/\\u(d[89ab][0-9a-f]{2})\\u(d[c-f][0-9a-f]{2})/gi, (m, a, b) => String.fromCharCode(parseInt(a, 16), parseInt(b, 16))],
  [/\\u\{([0-9a-f]{1,6})\}|\\u([0-9a-f]{4})/gi, (m, a, b) => cp(parseInt(a || b, 16), m)],
  [/\\x([0-9a-f]{2})/gi, (m, a) => cp(parseInt(a, 16), m)],
  [/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi, (m, a, b) => cp(a ? parseInt(a, 16) : parseInt(b, 10), m)],
  [/['"`]\s*\+\s*['"`]/g, () => ''],
];
function normalise(text) {
  let cur = text;
  for (let round = 0; round < 4; round++) {
    let next = cur.normalize('NFKD').replace(UNSEEN, '');
    for (const [re, fn] of DECODERS) next = next.replace(re, fn);
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

// the kinds of hit in one text; each entry {kind, why}. Never returns the matched text.
function scanText(text) {
  const hits = new Map();
  const add = (kind, why) => hits.set(kind + '\u0000' + why, { kind, why });
  const norm = normalise(text);
  for (const t of norm === text ? [text] : [text, norm]) {
    if (t.length > MAX_LINE) { add(LONG.kind, LONG.why); continue; }
    for (const p of PATS) if (p.re.test(t)) add(p.kind, p.why);
    if (mixedScript(t)) add('mixed-script', 'letters of Latin and Cyrillic or Greek in one word (a look-alike letter can hide a name)');
    if (gate) {
      const k = gate.dirty(t);
      if (k.includes('name')) add('person-name', 'a name from the names file');
      if (k.includes('secret')) add('credential-like', 'the names gate found a secret-shaped text');
      // the gate hides names inside links, addresses and identifiers before it looks for names: look again on the words alone
      if (!k.includes('name') && gate.dirty(t.replace(/[^\p{L}\p{M}'\s-]+/gu, ' ')).includes('name'))
        add('person-name', 'a name from the names file, inside a link, address or identifier');
    }
  }
  return [...hits.values()];
}

function scanFile(rel, i) {
  const out = [];
  const nameHits = scanText(rel);
  if (/(?![\x00-\x7f])\p{L}/u.test(rel)) nameHits.push({ kind:'non-ascii-path', why:'a letter outside ASCII in a file path (a look-alike letter can hide a name)' });
  const label = nameHits.length ? '(file name withheld: manifest entry ' + (i + 1) + ')' : rel;
  const hit = (where, line, h) => out.push({ file:label, entry:i + 1, where, line, kind:h.kind, why:h.why });
  for (const h of nameHits) hit('file name', 0, h);
  const buf = fs.readFileSync(path.join(STAGE, rel));
  if (buf.includes(0)) { hit('text', 0, { kind:'binary', why:'a file with binary data cannot be scanned line by line' }); return out; }
  let text;
  try { text = new TextDecoder('utf-8', { fatal:true, ignoreBOM:true }).decode(buf); } catch (e) { hit('text', 0, NOT_TEXT); return out; }
  const lines = text.split(/\r\n|\r|\n/);
  const single = lines.map(scanText);
  const key = h => h.kind + '\u0000' + h.why;
  const after = [];   // after[n]: the next line that is not blank
  for (let m = lines.length - 1, next = -1; m >= 0; m--) { after[m] = next; if (lines[m].trim()) next = m; }
  lines.forEach((a, n) => {
    for (const h of single[n]) hit('text', n + 1, h);
    // a value split over two lines: the end of this line and the start of the next non-blank one, joined without the
    // newline (also with that line's leading spaces removed). Only what the lines do not already show on their own is
    // reported, on the first of the two lines.
    const m = after[n], b = lines[m];
    if (b === undefined || a.length > MAX_LINE || b.length > MAX_LINE) return;
    const known = new Set([...single[n], ...single[m]].map(key));
    for (const joined of new Set([a.slice(-EDGE) + b.slice(0, EDGE), a.slice(-EDGE) + b.trimStart().slice(0, EDGE)]))
      for (const h of scanText(joined)) if (!known.has(key(h))) { known.add(key(h)); hit('text', n + 1, h); }
  });
  return out;
}

// ---- copy into a staging folder, scan, decide ----
// --out is written only by the last rename, after a clean scan. A killed run leaves only <out>.partial-<pid>.
const STAGE = OUT + '.partial-' + process.pid;
const MARKER = '.export-staging';   // written into the staging folder when this tool makes it; a folder without it is never removed
const stageName = path.basename(OUT) + '.partial-';
let parentList = [];
try { parentList = fs.readdirSync(path.dirname(OUT)); } catch (e) { /* the parent does not exist yet */ }
for (const name of parentList) {
  if (!name.startsWith(stageName) || !/^\d+$/.test(name.slice(stageName.length))) continue;
  const old = path.join(path.dirname(OUT), name), pid = Number(name.slice(stageName.length));
  if (!fs.lstatSync(old).isDirectory()) refuse('a leftover staging item is not a folder; remove it by hand and run again');
  let alive = pid === process.pid;
  if (!alive) try { process.kill(pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; }
  if (alive) refuse('a staging folder of a running export is beside --out; wait for it');
  let marked = false;
  try { marked = fs.lstatSync(path.join(old, MARKER)).isFile(); } catch (e) { /* no marker */ }
  if (!marked) refuse('a folder named like a staging folder is beside --out but was not made by this tool; remove it by hand and run again');
  fs.rmSync(old, { recursive:true, force:true });   // left by a run that was killed: it was never scanned, so it is not kept
}
const dropStage = () => fs.rmSync(STAGE, { recursive:true, force:true });

let leaks;
try {
  fs.mkdirSync(path.dirname(OUT), { recursive:true });
  fs.mkdirSync(STAGE);
  fs.writeFileSync(path.join(STAGE, MARKER), 'made by export-public; safe to remove\n');
  for (const f of FILES) {
    fs.mkdirSync(path.dirname(path.join(STAGE, f)), { recursive:true });
    fs.copyFileSync(path.join(ROOT, f), path.join(STAGE, f), fs.constants.COPYFILE_EXCL);
  }
  leaks = FILES.flatMap(scanFile);
} catch (e) {
  dropStage();
  refuse('the copy or the scan failed (' + (e && (e.code || e.name) || 'error') + '); nothing was exported');
}

const summary = { files:FILES.length, patterns:PATS.length, namesChecked:!!gate };
if (!gate) console.log('names not checked (--no-names): do not publish this tree until a run with --names has passed');
if (leaks.length) {
  dropStage();
  try { fs.writeFileSync(REPORT, JSON.stringify(Object.assign({ result:'leaks found; nothing was exported', leaks:leaks.length }, summary, { hits:leaks }), null, 1) + '\n'); }
  catch (e) { console.error('LEAKS: ' + leaks.length + ' hits found, but the report could not be written (' + (e && (e.code || e.name) || 'error') + '). Nothing was exported.'); process.exit(1); }
  const kinds = [...new Set(leaks.map(l => l.kind))].sort();
  console.error('LEAKS: ' + leaks.length + ' hits (' + kinds.join(', ') + ') in ' + new Set(leaks.map(l => l.entry)).size + ' files. Report: ' + REPORT + '. Nothing was exported.');
  process.exit(1);
}
try {
  fs.rmSync(path.join(STAGE, MARKER));
  fs.writeFileSync(path.join(STAGE, 'EXPORT.json'), JSON.stringify(summary) + '\n');
  fs.renameSync(STAGE, OUT);
} catch (e) {
  dropStage();
  refuse('the scanned copy could not be moved to --out (' + (e && (e.code || e.name) || 'error') + '); nothing was exported');
}
fs.rmSync(REPORT, { force:true });   // a report from an earlier, leaky run no longer applies
console.log('exported ' + FILES.length + ' files, scanned with ' + PATS.length + ' patterns' + (gate ? ' and the names gate' : '') + ': no hit');
