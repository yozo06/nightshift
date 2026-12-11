// Shared by the sweep tests (not a test itself). A throwaway world: an empty git clone, a log folder of its own
// (NS_SWEEP_LOG) and invented pull requests. Nothing outside the temp folder is read or written, and the network is never used.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIX = HERE + '/fixtures/';
export const TOOLS = HERE + '/../../tools/';
export const fix = f => JSON.parse(fs.readFileSync(FIX + f, 'utf8'));
const GENV = Object.assign({}, process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't',
  GIT_AUTHOR_DATE: '2026-12-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' });
export const git = (repo, ...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: GENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// The owner's names come from the test settings file (fixtures/config.test.json), so the tests and the tool read the same ones.
// slug: the user name form, name: the display form.
export const CFG = fix('config.test.json');
export const OWNER = [CFG.authorId, ...(CFG.ownerNames || [])];
export const OWNER_SLUG = OWNER.find(o => o.includes('_')) || OWNER[0], OWNER_NAME = OWNER.find(o => /\s/.test(o)) || OWNER[0];

// a temp folder for one test file; it is removed when the test process ends
const MADE = [];
process.on('exit', () => { for (const d of MADE) fs.rmSync(d, { recursive: true, force: true }); });   // a test removes what it made
export const tmpRoot = tag => { const d = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ns-sweep-' + tag + '-')); MADE.push(d); return d; };

// The tools read the owner's settings from config.json in the tool's root folder (NS_ROOT moves it). A test that calls a tool function in its
// own process gets a root of its own with the test settings; every world below gets one too, with its own clone and records folder.
export function settingsRoot(dir, extra) {
  const ns = dir + '/ns'; fs.mkdirSync(ns, { recursive: true });
  fs.writeFileSync(ns + '/config.json', JSON.stringify(Object.assign({}, CFG, extra || {})));
  return ns;
}
process.env.NS_ROOT = settingsRoot(tmpRoot('proc'));

// a git clone with one commit: the sweep needs a repo to ask, though nothing in these tests reads code from it
export function emptyRepo(root) {
  const repo = root + '/repo'; fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'beta'); fs.writeFileSync(repo + '/a.txt', 'a\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base');
  return repo;
}

// One sweep world. sweep(...) runs tools/sweep.mjs with the folders of this world; the home folder is a throwaway too.
// A tool step that did not end in the helper's 60 seconds is killed with nothing on stderr (seen once on 10 Dec 2026, cause not found). The failure
// then names itself: which step, and what it left running under this world's own temp folder (the tool's git and tar calls carry that path).
function stalled(args, root) {
  let left = [];
  try { left = String(spawnSync('ps', ['-axo', 'pid=,ppid=,etime=,state=,command='], { encoding: 'utf8', timeout: 5000 }).stdout || '').split('\n').filter(l => l.includes(root)).map(l => l.trim().slice(0, 240)); } catch (e) { left = []; }
  const note = 'STALLED: sweep.mjs ' + args.join(' ') + ' did not end in 60 s and was killed. Still running under this world: ' + (left.length ? '\n  ' + left.join('\n  ') : 'nothing') + '\n';
  console.error(note);
  return note;
}
export function world(tag) {
  const root = tmpRoot(tag), repo = emptyRepo(root), logDir = root + '/nslog', home = root + '/home';
  fs.mkdirSync(logDir, { recursive: true }); fs.mkdirSync(home, { recursive: true });
  const ns = settingsRoot(root, { repoPath: repo, recordsRoot: home + '/records/projects' });
  const env = Object.assign({}, process.env, { NS_ROOT: ns, NS_SWEEP_LOG: logDir, NS_SWEEP_REPO: repo, HOME: home });
  delete env.NS_RECORDS_ROOT;
  const sweep = (...args) => { const r = spawnSync(process.execPath, [process.env.NS_TEST_SWEEP || TOOLS + 'sweep.mjs', ...args], { encoding: 'utf8', env, timeout: 60000 });
    let json = null; try { json = JSON.parse(r.stdout); } catch (e) { json = null; }
    return { status: r.status, out: r.stdout, err: (r.error && r.error.code === 'ETIMEDOUT' ? stalled(args, root) : '') + (r.stderr || ''), json }; };
  const w = { root, repo, logDir, home, ns, env, sweep, run: null, dir: null };
  w.start = () => { const r = sweep('start', '--kind', 'sweep', '--offline'); if (r.status !== 0) throw new Error('start failed: ' + r.err); w.run = r.json.run; w.dir = logDir + '/runs/' + w.run; return r; };
  w.put = (rel, v) => { const f = w.dir + '/' + rel; fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); return f; };
  w.read = rel => JSON.parse(fs.readFileSync(w.dir + '/' + rel, 'utf8'));
  return w;
}
