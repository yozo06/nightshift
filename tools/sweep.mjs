#!/usr/bin/env node
// The Night Shift sweep, the mechanical part. The agent that runs a sweep only does what a script cannot: it asks the
// Bitbucket connector for the open pull requests, runs the review workflow, and hands the page's database the documents
// this script built. Everything else (what to pick, fetching code, ids, times, the privacy filter, the documents, the
// record of the run) is decided here, the same way every time. See ../sweep.md for the steps.
//
//   node sweep.mjs start --kind night|sweep|session
//   node sweep.mjs prs   --run <id> --from <the saved list answer>
//   node sweep.mjs plan  --run <id> [--more <ISO time>|none] [--landed yes|no] [--reviewer on|off|none]
//   node sweep.mjs plan  --run <id> --settle     (second pass, only when plan listed `reloads`: decides each one)
//   node sweep.mjs said  --run <id> --pr <n> [--from <the saved comments answer>]   (without --from: read from the session transcript)
//   node sweep.mjs build --run <id> [--journal <workflow journal.jsonl>] [--versions queue=3,news=2,meta=5,team=1]
//   node sweep.mjs done  --run <id> --written yes|no
//   node sweep.mjs seed  --file <json>          (once: the reviews already on the page, [{ pr, head, id, at }])
//
// plan also reads <run folder>/asked-answer.json when it exists: the page's "requests" collection, saved as received.
// Each valid request (a pull request he asked for by number) is taken first, six picks at most in all; the answer to
// each goes into state/queue as `asked`. --reviewer off (the Reviewer is paused) lets plan pick only what was asked for.
//
// plan also finds this run's merged-list answer (list_pull_requests, state MERGED) in the session's own record and keeps a mark in the
// state file (`closed`) for each pull request it has a review for that is not open and is on that list. build writes the marks as
// state/queue.closed (contracts/closed-and-check.md). A session run, or a missing or unreadable answer, carries the earlier marks.
//
// It never posts, approves, merges, pushes or commits. It fetches into refs/remotes/review* of the local clone only.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { NS, sweepRepo, fetchUrl, ownerNames, generatedPaths, repository, recordsRoot, die, readJson, readJsonOr, writeJson, posInt, git, gitOk, makeGate, loadNames, buildReview, reviewTexts, plainName, yourStateOf, validYourState, reloadDecision, watermarkOf, findListAnswer, updateClosed, closedRows } from './lib.mjs';
import { authorId } from './settings.mjs';

// NS_SWEEP_LOG moves the run folders, the lock and the memory elsewhere: for tests only, never set in a real sweep
const LOG = process.env.NS_SWEEP_LOG || NS + '/log', RUNS = LOG + '/runs', STATE = LOG + '/sweep-state.json', LOCK = LOG + '/sweep.lock';
// where team.mjs leaves the team's totals (it follows the log folder when a test moves that)
const TEAM = process.env.NS_TEAM_DIR || (process.env.NS_SWEEP_LOG ? LOG + '/team' : NS + '/team');
// The clone the sweep reads and fetches into (repoPath; NS_SWEEP_REPO moves it, for tests only).
const REPO = sweepRepo();
// The owner: the account name (authorId) and any other names the code host shows for them (ownerNames), all from config.json (tools/settings.mjs).
const OWNER = [authorId(), ...ownerNames()];
const OWNER_LOW = new Set(OWNER.map(o => o.toLowerCase()));
const ID_START = new RegExp('^' + authorId().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:[_@]|$)', 'i');
// his own pull requests are listed and never reviewed. On some code hosts a username carries the mail domain (name_domain).
const isMine = x => ID_START.test(String(x.author_slug || '')) || OWNER_LOW.has(String(x.author || '').trim().toLowerCase());
// A reviewer row carries slug, name and status (not author_slug / author), so isMine cannot read it as it is: the row is
// the owner's when its slug or name is in the owner list above, or isMine reads it as his once its fields are renamed.
const ownerRow = r => { const s = String(r.slug || '').trim().toLowerCase(), n = String(r.name || '').trim().toLowerCase();
  return OWNER.some(o => o.toLowerCase() === s || o.toLowerCase() === n) || isMine({ author_slug:r.slug, author:r.name }); };
// his own state on a pull request (approved, unapproved, needs_work, not_listed), from the reviewer rows the list already carries
const yourState = x => yourStateOf(x.reviewers, ownerRow);
const PER = 6, MAX_FILES = 60, MAX_LINES = 4000, MAX_ALL = 15000, NEWS_MAX = 60;
// The most bytes of one part file (as writeJson writes it). The page's database takes a write only through one tool call that is copied out character
// by character: 108 KB went through once, 119 KB did not (10 Dec 2026), and the same content in seven calls of 13 to 36 KB went through exactly.
const PART_MAX = 36000;
// The size of a change is what a person wrote. Files a tool writes (generated types, the merged spec,
// lockfiles) are not counted, and tests count only toward the ceiling on the whole diff: counted raw, the busiest pull
// requests at the top of the list were the ones skipped (first real sweep, 5 Dec 2026).
// Lock files are always counted as made; the repository's own generated files come from config.json (generatedPaths).
const MADE_LOCKS = /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|stack\.yaml\.lock)$/;
const MADE_OWN = generatedPaths().flatMap(s => { try { return [new RegExp(s)]; } catch (e) { return []; } });
const isMade = p => MADE_LOCKS.test(p) || MADE_OWN.some(r => r.test(p));
const TEST = /^tests?\//;
const TARGET_OK = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const [cmd, ...argv] = process.argv.slice(2);
const opt = k => { const i = argv.indexOf('--' + k); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null; };
const flag = k => argv.includes('--' + k);
const say = v => console.log(JSON.stringify(v, null, 1));
const SSH_ENV = Object.assign({}, process.env, { GIT_TERMINAL_PROMPT:'0', GIT_SSH_COMMAND:'ssh -o BatchMode=yes -o ConnectTimeout=12' });

function loadState() {
  let had = {};
  if (fs.existsSync(STATE)) { try { had = readJson(STATE); } catch (e) { die(64, 'STOP. ' + STATE + ' is damaged. Nothing was done; a person must look at it.'); } }
  return Object.assign({ v:1, lastStart:null, lastQueue:null, reviewed:{}, news:[], fails:{}, pending:null, closed:{} }, had);   // closed: the marks of reviewed pull requests that left the open list (a file from before that has none)
}
// what a run's write means for the memory: its reviews are on the page, and its failures are counted
function applyResult(st, dir) {
  const R = readJsonOr(dir + '/out/result.json', null), P = readJsonOr(dir + '/plan.json', null);
  if (!R || !P) return false;
  for (const r of R.reviews) { st.reviewed[r.pr] = { head:r.head, id:r.id, at:R.runDoc.end, round:r.round, seenAt:P.start }; delete st.fails[r.pr]; }   // seenAt (this run's start) is the watermark a Reload compares replies with
  // a pull request is parked after two failures of its own. When no review at all came back, the fault was the run's.
  const ranAtAll = R.reviews.length > 0 || R.failed.some(f => f.code === 'builder');
  for (const f of R.failed) {
    if (f.code !== 'builder' && !ranAtAll) continue;
    const k = P.picks.find(x => x.pr === f.pr), h = k ? k.head.slice(0, 12) : '', was = st.fails[f.pr]; st.fails[f.pr] = { head:h, n:was && was.head === h ? was.n + 1 : 1 };
  }
  st.news = R.news; st.lastQueue = R.queue; st.lastStart = P.start;
  if (Array.isArray(R.asked)) st.asked = R.asked;   // the twenty newest answers: the page holds the same list
  // What was answered is remembered apart from that list, and for far longer. The page keeps an answered request until he clears
  // it, and it can hold more than twenty; if the memory were only the list the page shows, the oldest answer would fall out of
  // it and its request would be done again, run after run.
  if (Array.isArray(R.answeredNow)) {
    const seen = new Set(), keep = [];
    for (const x of R.answeredNow.concat(Array.isArray(st.answered) ? st.answered : [])) {
      if (!x || typeof x !== 'object' || !Number.isInteger(x.pr) || typeof x.at !== 'string' || seen.has(x.pr + '|' + x.at)) continue;
      seen.add(x.pr + '|' + x.at); keep.push({ pr:x.pr, at:x.at });
    }
    st.answered = keep.slice(0, ASK_MEMORY);
  }
  return true;
}
function runDir() {
  const id = opt('run');
  if (!id || !/^run-\d{8}T\d{6}$/.test(id)) die(64, '--run must look like run-20261205T181203');
  const dir = RUNS + '/' + id;
  if (!fs.existsSync(dir + '/run.json')) die(64, 'no such run: ' + id);
  return { id, dir, run:readJson(dir + '/run.json') };
}
const unlock = () => { try { fs.rmSync(LOCK, { recursive:true, force:true }); } catch (e) { /* nothing to remove */ } };
const holdsLock = id => { try { return fs.readFileSync(LOCK + '/run', 'utf8') === id; } catch (e) { return false; } };
// plan and build go on only while this run still holds the lock (a run that slept for hours may have lost it to a newer one)
function mustHold(id) {
  if (!holdsLock(id)) die(3, 'STOP. This run no longer holds the lock: a newer sweep took over. Write nothing to the page and end.');
  const now = new Date(); try { fs.utimesSync(LOCK, now, now); } catch (e) { /* the check above already passed */ }
}

// ---------- start: one sweep at a time, and only when Bitbucket answers ----------
function reach() {
  const FETCH = fetchUrl();
  const ask = () => spawnSync('git', ['ls-remote', FETCH, 'HEAD'], { timeout:40000, encoding:'utf8', env:SSH_ENV });
  let r = ask();
  if (r.status !== 0 && /publickey/i.test(String(r.stderr))) { spawnSync('ssh-add', ['--apple-load-keychain'], { timeout:15000 }); r = ask(); }
  if (r.status === 0) return null;
  return r.error && r.error.code === 'ETIMEDOUT' ? 'timeout' : /publickey/i.test(String(r.stderr)) ? 'ssh_key' : 'network';
}
function start() {
  const kind = opt('kind');
  if (!['night', 'sweep', 'session'].includes(kind)) die(64, '--kind must be night, sweep or session');
  if (!flag('offline')) fetchUrl();   // a missing setting stops here, before the lock is taken
  const pending = loadState().pending;   // read before the lock is taken: a damaged memory file must stop the run without leaving a lock behind
  fs.mkdirSync(RUNS, { recursive:true });
  try { fs.mkdirSync(LOCK); } catch (e) {
    const age = Date.now() - fs.statSync(LOCK).mtimeMs;
    if (age < 3 * 3.6e6) die(3, 'STOP. Another sweep is still running (it started ' + Math.round(age / 60000) + ' minutes ago). Nothing was done.');
    fs.utimesSync(LOCK, new Date(), new Date());   // a lock older than three hours is a run that died: take it over
  }
  const now = new Date(), id = 'run-' + now.toISOString().replace(/[-:]/g, '').slice(0, 15), dir = RUNS + '/' + id;
  fs.mkdirSync(dir, { recursive:true });
  fs.writeFileSync(LOCK + '/run', id);
  const run = { v:1, id, kind, start:now.toISOString() };
  const bad = flag('offline') ? null : reach();   // --offline: a test with the code already fetched; the record says so
  if (flag('offline')) run.offline = true;
  if (bad) {
    writeJson(dir + '/run.json', Object.assign(run, { end:new Date().toISOString(), ok:false, reach:false, reason:bad }));
    unlock();
    die(4, 'STOP. Bitbucket could not be reached over ssh (' + bad + '). Usually the VPN is off. Nothing was written to the page.');
  }
  writeJson(dir + '/run.json', run);
  say(Object.assign({ run:id, dir, writeHere:{ listAnswer:dir + '/list-answer.json', walked:dir + '/walked.json' } },
    pending ? { pendingRun:pending, pendingAsk:'db_get runs/' + pending + ' ; then pass --landed yes (it exists) or --landed no to plan' } : {}));
}

// ---------- prs, said: read a connector answer from a file, so nobody copies people's words by hand ----------
// The app saves a long tool answer to a file and shows only its path; a short one the session writes, as received, to
// the file this script names. Either way the file holds { "result":"<json text>" } or the json itself.
function answer() {
  const f = opt('from');
  if (!f || !path.isAbsolute(f)) die(64, '--from must be the full path of the saved answer');
  let real = null; try { real = fs.realpathSync(f); } catch (e) { die(64, '--from: no such file'); }
  const roots = [recordsRoot(), RUNS].map(r => { try { return fs.realpathSync(r) + '/'; } catch (e) { return null; } }).filter(Boolean);
  if (!roots.some(r => real.startsWith(r))) die(64, '--from must be a file the app saved under the session records folder (the recordsRoot setting), or a file in the run folder');
  const info = fs.statSync(real);
  if (!info.isFile() || info.size > 30e6) die(64, '--from is not a plain file under 30 MB');
  let v = readJsonOr(real, null);
  if (v && typeof v === 'object' && typeof v.result === 'string') { try { v = JSON.parse(v.result); } catch (e) { v = null; } }
  if (!v || typeof v !== 'object') die(64, '--from does not hold a JSON answer');
  return v;
}
function prs() {
  const { id, dir } = runDir(); mustHold(id);
  const v = answer(), arr = Array.isArray(v) ? v : Array.isArray(v.pull_requests) ? v.pull_requests : die(64, 'that file holds no list of pull requests');
  const keep = ['id', 'title', 'author_slug', 'author', 'destination_branch', 'created_on', 'updated_on', 'reviewers'];
  const list = arr.filter(x => x && typeof x === 'object').map(x => Object.fromEntries(keep.filter(k => k in x).map(k => [k, x[k]])));
  const lastPage = !Array.isArray(v) && typeof v.is_last_page === 'boolean' ? v.is_last_page : null;
  writeJson(dir + '/prs.json', { is_last_page:lastPage, pull_requests:list });
  // what each author wrote about the change stays in this folder, for the reviewers; it never goes to the page
  const desc = {};
  for (const x of arr) { const pr = x && typeof x === 'object' ? posInt(x.id) : null; if (pr != null && typeof x.description === 'string' && x.description.trim()) desc[pr] = x.description.slice(0, 20000); }
  writeJson(dir + '/desc.json', desc);
  say({ run:id, open:list.length, lastPage, next:'plan --run ' + id });
}
// The app records every tool answer in the session's transcript on this Mac. The newest get_pr_comments answer for
// this pull request, asked after this run started, is taken from there: nobody copies it. Only a real tool call and its
// own result are matched (by the call's id), never text that merely looks like one.
function fromTranscripts(pr, sinceMs) {
  const root = recordsRoot(), files = [];
  const ls = d => { try { return fs.readdirSync(d, { withFileTypes:true }); } catch (e) { return []; } };
  for (const d of ls(root)) if (d.isDirectory()) for (const f of ls(root + '/' + d.name)) {
    if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
    const full = root + '/' + d.name + '/' + f.name; let info = null; try { info = fs.statSync(full); } catch (e) { continue; }
    if (info.mtimeMs >= sinceMs && info.size < 400e6) files.push(full);
  }
  let best = null;
  for (const file of files) {
    const asked = new Map();
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.includes('get_pr_comments') && ![...asked.keys()].some(k => line.includes(k))) continue;
      let o = null; try { o = JSON.parse(line); } catch (e) { continue; }
      const at = Date.parse(o && o.timestamp || ''), c = o && o.message && o.message.content;
      if (!isFinite(at) || at < sinceMs || !Array.isArray(c)) continue;
      for (const b of c) {
        if (!b || typeof b !== 'object') continue;
        if (o.type === 'assistant' && b.type === 'tool_use' && /(?:^|__)get_pr_comments$/.test(String(b.name)) && b.input && posInt(Number(b.input.pr_id)) === pr && String(b.input.repo_slug).toLowerCase() === repository().toLowerCase()) asked.set(String(b.id), at);
        if (o.type === 'user' && b.type === 'tool_result' && asked.has(String(b.tool_use_id)) && !b.is_error) {
          const text = Array.isArray(b.content) ? b.content.map(x => x && typeof x.text === 'string' ? x.text : '').join('') : typeof b.content === 'string' ? b.content : '';
          let v = null; try { v = JSON.parse(text); if (v && typeof v.result === 'string') v = JSON.parse(v.result); } catch (e) { v = null; }
          if (v && typeof v === 'object' && Array.isArray(v.comments) && (!best || at > best.at)) best = { at, v };
        }
      }
    }
  }
  return best ? best.v : null;
}
function said() {
  const { id, dir, run } = runDir(); mustHold(id);
  const pr = posInt(Number(opt('pr'))), P = readJsonOr(dir + '/plan.json', null);
  if (!P || pr == null || !(P.picks.some(k => k.pr === pr) || (Array.isArray(P.reloads) && P.reloads.includes(pr)))) die(64, '--pr must be one of the picks or reloads plan printed for this run');
  const v = opt('from') ? answer() : fromTranscripts(pr, Date.parse(run.start));
  if (!v) die(65, 'NOT FOUND. No get_pr_comments answer for pull request ' + pr + ' since this run started. Call get_pr_comments for it, then run this again. If it is still not found, write the answer exactly as received to ' + dir + '/pr-' + pr + '/comments-answer.json and add --from with that path.');
  const cs = Array.isArray(v) ? v : Array.isArray(v.comments) ? v.comments : die(64, 'that file holds no list of comments');
  const one = x => String(x == null ? '' : x).replace(/\s+/g, ' ').trim();
  const d = readJsonOr(dir + '/desc.json', {})[pr], who = new Set();
  const lines = ['WHAT THE AUTHOR WROTE ABOUT THE CHANGE', typeof d === 'string' && d.trim() ? d.trim() : '(nothing)', '', 'COMMENTS SO FAR (' + cs.length + '), one per line: who | open or resolved | where | what'];
  for (const c of cs) {
    if (!c || typeof c !== 'object') continue;
    for (const k of ['author', 'author_slug']) if (typeof c[k] === 'string' && c[k].trim()) who.add(c[k].trim());
    const where = typeof c.anchor_path === 'string' && c.anchor_path ? c.anchor_path + (posInt(c.anchor_line) != null ? ':' + c.anchor_line : '') : 'general';
    lines.push('- ' + (c.depth > 0 ? '(a reply) ' : '') + one(c.author).slice(0, 80) + ' | ' + (c.thread_resolved ? 'resolved' : 'open') + ' | ' + where.slice(0, 300) + ' | ' + one(c.text).slice(0, 4000));
  }
  fs.writeFileSync(dir + '/pr-' + pr + '/said.txt', lines.join('\n') + '\n');
  writeJson(dir + '/pr-' + pr + '/who.json', [...who]);
  // His own threads, apart: every thread he wrote in, with the replies under it. A follow-up is built on these, and a
  // first review reports on them too. People appear by role; this file stays in the run folder.
  const P0 = ((readJsonOr(dir + '/prs.json', {}) || {}).pull_requests || []).find(x => x && typeof x === 'object' && posInt(x.id) === pr) || {};
  const sameAs = (c, x) => (typeof c.author_slug === 'string' && !!c.author_slug && c.author_slug === x.author_slug) || (typeof c.author === 'string' && !!c.author && c.author === x.author);
  const role = c => isMine(c) ? 'THE APPROVER' : sameAs(c, P0) ? 'THE PR AUTHOR' : 'SOMEONE ELSE';
  const list = [], ids = new Set();
  for (const c of cs) { if (!c || typeof c !== 'object') continue; const k = c.id != null ? String(c.id) : null; if (k && ids.has(k)) continue; if (k) ids.add(k); list.push(c); }
  const byId = new Map(list.filter(c => c.id != null).map(c => [String(c.id), c])), threads = new Map(), byOrder = new Set(); let top = null;
  for (const c of list) {
    let root = c;   // by the parent's id when the answer carries ids; otherwise by order: a reply follows its thread's first comment
    // A reply whose first comment is not in the answer (only the first 100 are read) stands alone: never under another thread.
    if (c.parent_id != null) { let n = 0; while (root.parent_id != null && byId.has(String(root.parent_id)) && n++ < 50) root = byId.get(String(root.parent_id)); }
    else if (c.depth > 0 && top) { root = top; byOrder.add(top); }   // a thread with a member placed by order is not trusted with a reply
    else top = c;
    if (!threads.has(root)) threads.set(root, []);
    threads.get(root).push(c);
  }
  const when = c => typeof c.created_date === 'number' ? c.created_date : typeof c.created_on === 'number' ? c.created_on : 0;
  for (const [root, t] of threads) t.sort((a, b) => a === root ? -1 : b === root ? 1 : when(a) - when(b));   // first comment first, then by time (else as received)
  // The script, not a model, makes the list of his threads (contracts/reviews-stay-true.md, section 2): what each says, where,
  // whether someone else wrote after his last comment, and whether a reply may be sent to it. A comments answer of 100 or
  // more was cut short: no reply is offered and no thread is said to have none.
  const partial = cs.length >= 100, pos = new Map(list.map((c, i) => [c, i]));
  const whereOf = root => typeof root.anchor_path === 'string' && root.anchor_path ? root.anchor_path + (posInt(root.anchor_line) != null ? ':' + root.anchor_line : '') : 'general';
  const newest = (some, f) => some.reduce((a, c) => Math.max(a, f(c)), 0);
  const all = [];
  for (const [root, t] of threads) {
    const li = t.reduce((a, c, i) => (isMine(c) ? i : a), -1); if (li < 0) continue;
    const point = one(t.find(isMine).text).slice(0, 1000); if (!point) continue;   // a comment with no words is not a point
    const after = t.slice(li + 1), first = posInt(root.id), resolved = !!root.thread_resolved;
    all.push({ root, t, point, where:whereOf(root), reply:after.length > 0, resolved, first,
      replyMs:newest(after, when), replyPos:newest(after, c => pos.get(c)), lastMs:newest(t, when), lastPos:newest(t, c => pos.get(c)),
      offer:!byOrder.has(root) && root.parent_id == null && !(root.depth > 0) && isMine(root) && !partial && !resolved && first != null });
  }
  // threads with a reply after his last comment first, the newest reply first; then the rest, the newest first. Eight at most.
  all.sort((a, b) => (a.reply ? 0 : 1) - (b.reply ? 0 : 1) || (a.reply ? b.replyMs - a.replyMs || b.replyPos - a.replyPos : b.lastMs - a.lastMs || b.lastPos - a.lastPos));
  const his = all.slice(0, 8), more = all.length - his.length;
  const yl = his.length ? ["THE APPROVER'S OWN COMMENT THREADS ON THIS PULL REQUEST (" + his.length + (more ? ' listed; ' + more + ' more are not listed' : '') + '). For each: where | open or resolved | whether anyone wrote after his last comment, then who wrote what, in order.']
    : ['THE APPROVER HAS NOT COMMENTED ON THIS PULL REQUEST.'];
  his.forEach((h, n) => {
    yl.push('', 'THREAD ' + (n + 1) + ' | ' + h.where.slice(0, 300) + ' | ' + (h.resolved ? 'resolved' : 'open') + ' | ' + (h.reply ? 'REPLY AFTER HIS LAST COMMENT' : 'NO REPLY SEEN (not judged)'));
    for (const c of h.t) yl.push('- ' + role(c) + (c === h.root ? '' : ' (a reply)') + ': ' + one(c.text).slice(0, 4000));
  });
  fs.writeFileSync(dir + '/pr-' + pr + '/yours.txt', yl.join('\n') + '\n');
  writeJson(dir + '/pr-' + pr + '/yours.json', { v:1, pr, partial, more, threads:his.map((h, n) => ({ n:n + 1, point:h.point, where:h.where, reply:h.reply,
    replyAt:h.reply && h.replyMs > 0 ? new Date(h.replyMs).toISOString() : null, resolved:h.resolved, first:h.first, offer:h.offer })) });
  say({ run:id, pr, comments:cs.length, people:who.size, yourThreads:all.length, listed:his.length, toJudge:his.filter(h => h.reply).length, partial });
}

// ---------- what he has walked, and what really changed since ----------
// Every review document this Mac built (the sweeps' own, and the first hand-built ones), by its id: the commit it read.
function builtReviews() {
  const m = new Map(), ls = d => { try { return fs.readdirSync(d); } catch (e) { return []; } };
  const put = f => { const d = readJsonOr(f, null); if (d && typeof d === 'object' && typeof d.head === 'string' && d.head) m.set(path.basename(f, '.json'), { head:d.head, file:f }); };
  const first = path.dirname(LOG) + '/state-2026-12-03';
  for (const f of ls(first)) if (/^pr-\d+\.json$/.test(f)) put(first + '/' + f);
  for (const r of ls(RUNS)) for (const f of ls(RUNS + '/' + r + '/out')) if (/^pr-\d+-\d{8}T\d{4}\.json$/.test(f)) put(RUNS + '/' + r + '/out/' + f);
  return m;
}
// The newest review of a pull request that he has walked: its id and, when this Mac still has its document, the commit
// it read. The page records each walk; nothing new is stored here. null: he has walked none.
function seenOf(pr, walked, built) {
  const re = new RegExp('^pr-' + pr + '(?:-\\d{8}T\\d{4})?$'), mine = [...walked].filter(id => re.test(id));
  if (!mine.length) return null;
  mine.sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));   // an id with a time sorts by it; the first hand-built ones have none and are the oldest
  const id = mine[mine.length - 1], b = built.get(id);
  return { id, head:b ? b.head : null, file:b ? b.file : null };
}
// What the author changed since an earlier commit, without what only came in from the target branch: the earlier change
// is carried onto today's base in memory (no checkout, nothing written but a tree object), and what differs from the
// head after that is the author's own work. Returns that tree, or null when it cannot be known: the earlier commit is
// no longer on this Mac, or the two do not combine cleanly.
// True when no file the pull request changes differs between the two commits: a line number given at one holds at the other.
function ownFilesSame(a, b, base) {
  const names = args => { const o = gitOk(REPO, ['diff', '--name-only', '--no-renames', ...args]); return o === null ? null : o.split('\n').filter(Boolean); };
  const own = names([base, b]), moved = names([a, b]);
  if (!own || !moved) return false;
  const mine = new Set(own); return !moved.some(f => mine.has(f));
}
function carried(oldHead, base) {
  if (!oldHead || !base || gitOk(REPO, ['cat-file', '-e', oldHead + '^{commit}']) === null) return null;
  const out = gitOk(REPO, ['merge-tree', '--write-tree', '--no-messages', oldHead, base]), tree = out ? out.split('\n')[0].trim() : '';
  return /^[0-9a-f]{40,64}$/.test(tree) ? tree : null;
}
const oneLine = x => String(x == null ? '' : x).replace(/\s+/g, ' ').trim();

// ---------- plan: read the list, fetch the code, pick what to review ----------
const toMs = v => { const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? +v : NaN;
  if (isFinite(n)) return n < 1e11 ? n * 1000 : n;
  const t = Date.parse(String(v)); return isFinite(t) ? t : null; };
const isDraft = t => /^\s*[\[(]?\s*(draft|wip|do not merge|dnm)\b/i.test(t);

// ---------- what he asked for by number, and the Reviewer's pause (7 Dec 2026) ----------
// The page writes requests/pr-<n> = { pr, at } when he presses "Review this one". The session saves the collection, as
// received, to asked-answer.json in the run folder. Nothing in it is trusted: an id must be pr-<digits>, data must hold
// exactly pr (the same number) and at (a time), and nothing else. Anything else is ignored and counted. No text from it
// is ever used: the only things that leave this function are a whole number and a time of a fixed shape.
const ASK_ID = /^pr-([1-9]\d{0,8})$/, ASK_STATES = ['reviewed', 'not-open', 'skipped', 'failed', 'held', 'unchanged'], ASK_KEEP = 20, ASK_READ = 200;
const ASK_MEMORY = 400;   // answered (pr, at) pairs remembered in the state file: twice what one run reads, though only ASK_KEEP go to the page
const askTime = v => (typeof v === 'string' && /^[0-9TZ:.+-]{10,40}$/.test(v) && isFinite(Date.parse(v)) ? v : null);
// The page database's list answer is not one JSON value (seen on a real answer, 8 Dec 2026): a summary line, then one
// document a line inside a tag, then a reminder. Each line that is a JSON object with an "id" is a document; every other
// line (the summary, the tag, the reminder) is passed over and none of its words are used. An empty collection answers
// with one line, { docs:[] }, which the plain reading below already takes.
function askRows(text) {
  const rows = [];
  for (const l of text.split(/\r?\n/)) {
    const t = l.trim(); if (t[0] !== '{' || t[t.length - 1] !== '}') continue;
    let o = null; try { o = JSON.parse(t); } catch (e) { continue; }
    if (o && typeof o === 'object' && !Array.isArray(o) && 'id' in o) rows.push(o);
  }
  return rows;
}
function readAsked(dir) {
  const f = dir + '/asked-answer.json';
  if (!fs.existsSync(f)) return { valid:[], ignored:0 };
  let text = null, v = null;
  try { if (fs.statSync(f).size <= 5e6) text = fs.readFileSync(f, 'utf8'); } catch (e) { text = null; }
  if (text != null) { try { v = JSON.parse(text); } catch (e) { v = null; } }
  if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.result === 'string') { text = v.result; try { v = JSON.parse(text); } catch (e) { v = null; } }
  let list = Array.isArray(v) ? v : v && typeof v === 'object' ? [v.docs, v.items, v.documents, v.list, v.rows, v.results].find(x => Array.isArray(x)) : null;
  if (!list && text != null) { const rows = askRows(text); if (rows.length) list = rows; }   // the answer as it really comes: one document a line
  if (!list) return { valid:[], ignored:1 };   // the answer itself could not be read
  const valid = [], seen = new Set(); let ignored = Math.max(0, list.length - ASK_READ);
  for (const x of list.slice(0, ASK_READ)) {
    const m = x && typeof x === 'object' && typeof x.id === 'string' ? ASK_ID.exec(x.id) : null, d = x && typeof x === 'object' ? x.data : null;
    const keys = d && typeof d === 'object' && !Array.isArray(d) ? Object.keys(d).sort().join() : '';
    const t = m && keys === 'at,pr' && d.pr === +m[1] ? askTime(d.at) : null;
    if (!t || seen.has(+m[1])) { ignored++; continue; }
    seen.add(+m[1]); valid.push({ pr:+m[1], at:t });
  }
  return { valid, ignored };
}
// the one plain sentence kept with each answer (no pull request number in it: the number rides in its own field)
const ASK_LINE = { notOpen:'That pull request is not open, so there was nothing to review.', cutShort:'The list of open pull requests was cut short, so it could not be found. Ask again.',
  mine:'That is your own pull request. Your own pull requests are never reviewed.', odd:'Its target branch has an odd name, so it was not read.',
  unreadable:'The code could not be read this time. Ask again later.', ready:'A review of its latest code is already on the page.', tooLarge:'It is too large for one sweep, so it was not reviewed.',
  noChange:'There is no change in it to read.', unchanged:'Nothing changed since its review: the same code, and no new reply to your comments.',
  commentsUnreadable:'Its comments could not be read this time. Ask again later.', held:'This run was already full. The next run takes it.', other:'It was not reviewed this time.' };

// lay each picked change out as plain files, so the reviewers need nothing but reading
function layOut(dir, k) {
  const d = dir + '/pr-' + k.pr; fs.mkdirSync(d + '/tree', { recursive:true });
  const haveOld = !!k.prevHead && gitOk(REPO, ['cat-file', '-e', k.prevHead + '^{commit}']) !== null;
  const sinceNote = k.since ? ' since.patch holds what the author changed after that review, without what only came in from the target branch.'
    : haveOld ? ' since.patch compares the two commits; it may also show changes that only came in from the target branch.'
    : ' The earlier commit is not on this machine, so there is no since.patch: read the whole change.';
  fs.writeFileSync(d + '/about.txt', ['Pull request ' + k.pr, 'Title: ' + k.title, 'Target branch: ' + k.target, 'Size: ' + k.files + ' files, +' + k.ins + ' -' + k.del + '. Of those lines: ' + k.code + ' in hand-written code and specs, ' + k.test + ' in tests, ' + k.made + ' in files a tool writes (generated types, the merged spec, the cabal file, lockfiles).',
    k.follow && k.same ? 'FOLLOW-UP AT THE SAME COMMIT. Reviewed before' + (k.prevHead ? ' at commit ' + k.prevHead : '') + ', and the code has not changed since: since.patch exists and is empty. The approver asked for a reload because someone may have replied to his comments. Check his threads again and make no point about the code.'
        + (k.seenFile ? '' : ' The earlier review is not on this machine, so there is no earlier.txt.')
      : k.follow ? 'FOLLOW-UP. Reviewed before' + (k.prevHead ? ' at commit ' + k.prevHead : '') + ', and the approver has read that review. Changed since.' + sinceNote
        + (k.seenFile ? '' : ' The review he read is not on this machine, so there is no earlier.txt: raise only what is serious.')
      : k.why === 'changed' ? 'Reviewed before at commit ' + k.prevHead + ' and changed since.' + sinceNote : 'Not reviewed before.',
    'Approvals so far: ' + k.approvals, ''].join('\n'));
  fs.writeFileSync(d + '/diff.patch', git(REPO, ['diff', '--no-color', '--no-renames', '-U6', k.base, k.head]));
  fs.writeFileSync(d + '/changed.txt', git(REPO, ['diff', '--name-status', '--no-renames', k.base, k.head]));
  if (k.since) fs.writeFileSync(d + '/since.patch', git(REPO, ['diff', '--no-color', '--no-renames', '-U6', k.since, k.head]));
  else if (haveOld) { try { fs.writeFileSync(d + '/since.patch', git(REPO, ['diff', '--no-color', '--no-renames', '-U6', k.prevHead, k.head])); } catch (e) { /* the reviewers compare by reading */ } }
  // the points the review he walked had raised: a follow-up does not raise them again
  const old = k.seenFile ? readJsonOr(k.seenFile, null) : null, pts = old && Array.isArray(old.spots) ? old.spots.filter(s => s && typeof s === 'object' && s.level !== 'fine') : null;
  if (pts) fs.writeFileSync(d + '/earlier.txt', ['POINTS THE EARLIER REVIEW RAISED (' + pts.length + '). The approver has read them all. One per line: level | where | the point | the comment it drafted']
    .concat(pts.map(s => '- ' + oneLine(s.level) + ' | ' + (s.file ? oneLine(s.file) + (posInt(s.line) != null ? ':' + s.line : '') : 'general') + ' | ' + oneLine(s.title).slice(0, 300) + ' | ' + (oneLine(s.comment).slice(0, 2000) || '(none)'))).join('\n') + '\n');
  const tar = execFileSync('git', ['-C', REPO, 'archive', '--format=tar', k.head], { maxBuffer:1024 * 1024 * 1024 });
  execFileSync('tar', ['-x', '-C', d + '/tree'], { input:tar });
  (function noLinks(p) { for (const e of fs.readdirSync(p, { withFileTypes:true })) { const f = path.join(p, e.name); if (e.isSymbolicLink()) fs.unlinkSync(f); else if (e.isDirectory()) noLinks(f); } })(d + '/tree');
}

function plan() {
  if (flag('settle')) return settle();
  const { id, dir, run } = runDir(), st = loadState(), offline = !!run.offline;
  mustHold(id);
  const rv = opt('reviewer');
  if (rv !== null && !['on', 'off', 'none'].includes(rv)) die(64, '--reviewer must be on, off or none');
  const told = rv === 'on' || rv === 'off', paused = rv === 'off';   // paused: only what he asked for by number is picked
  const onlyAsked = paused || run.kind === 'session';   // a session run (he said "reload") serves his requests and picks nothing else; `paused` still follows the real setting
  // an earlier run built its write but never said whether it reached the page: the page itself is the record
  if (st.pending && st.pending !== id) {
    const landed = opt('landed');
    if (!['yes', 'no'].includes(landed)) die(64, 'An earlier run (' + st.pending + ') is unsettled. db_get runs/' + st.pending + ' and run plan again with --landed yes (it exists) or --landed no.');
    const pd = RUNS + '/' + st.pending;
    if (landed === 'yes' && /^run-\d{8}T\d{6}$/.test(st.pending) && applyResult(st, pd)) writeJson(pd + '/run.json', Object.assign(readJsonOr(pd + '/run.json', {}), { written:true, settledBy:id }));
    st.pending = null; writeJson(STATE, st);
  }
  const raw = readJson(dir + '/prs.json');
  const arr = Array.isArray(raw) ? raw : raw && Array.isArray(raw.pull_requests) ? raw.pull_requests : die(64, 'prs.json has no list of pull requests');
  const lastPage = Array.isArray(raw) ? null : raw.is_last_page;
  const truncated = lastPage === false || (lastPage !== true && arr.length >= 50);
  const names = OWNER.slice(), odd = [], prs = [], seen = new Set();
  const addName = v => { if (typeof v === 'string' && v.trim()) names.push(v.trim()); };
  for (const x of arr) {
    const pr = x && typeof x === 'object' ? posInt(x.id) : null;
    if (pr == null || seen.has(pr)) { odd.push({ code:'bad_entry' }); continue; }
    seen.add(pr);
    addName(x.author); addName(x.author_slug);
    for (const r of Array.isArray(x.reviewers) ? x.reviewers : []) if (r && typeof r === 'object') { addName(r.name); addName(r.slug); }
    const target = String(x.destination_branch || '').replace(/^refs\/heads\//, '');
    const up = toMs(x.updated_on);
    prs.push({ pr, title:typeof x.title === 'string' ? x.title.trim().slice(0, 300) : '', author:plainName(x.author), mine:isMine(x), yourState:yourState(x), target,
      targetOk:TARGET_OK.test(target) && !target.includes('..') && !target.includes('//') && !target.endsWith('/') && !target.endsWith('.lock'),
      updatedMs:up, approvals:(Array.isArray(x.reviewers) ? x.reviewers : []).filter(r => r && r.status === 'APPROVED').length });
  }
  if (!prs.length && arr.length) die(64, 'prs.json: no entry has a usable id');
  writeJson(dir + '/names.json', [...new Set(names)]);
  // Which reviewed pull requests have left the open list for good (contracts/closed-and-check.md, section 2). The merged list of this run
  // (step 2 of the recipe called it; the app recorded the answer) is found in this session's own record. A session run reads none, and a
  // missing or unreadable answer is not a reason to stop: the earlier marks are then carried and none is added.
  // What was found is said in plan's output and kept in run.json (`merged`): "found <n> rows", "none" (no answer, or a session run) or "unreadable"
  // (an answer was there and could not be read). The first real run then proves the finder, or shows the fault.
  let mergedRows = null, mergedSaid = 'none';
  if (run.kind !== 'session') {
    const diag = {};
    try { const f = findListAnswer({ sinceMs:Date.parse(run.start), repo:repository(), runId:id, state:'MERGED', diag }); mergedRows = f ? f.rows : null; mergedSaid = f ? 'found ' + f.rows.length + ' rows' : diag.unread ? 'unreadable' : 'none'; }
    catch (e) { mergedRows = null; mergedSaid = 'unreadable'; }
  }
  writeJson(dir + '/run.json', Object.assign(run, { merged:mergedSaid }));
  const marksWere = JSON.stringify(st.closed || {});
  st.closed = updateClosed({ marks:st.closed, reviewed:st.reviewed, open:new Set(prs.map(p => p.pr)), merged:mergedRows });
  if (JSON.stringify(st.closed) !== marksWere) writeJson(STATE, st);
  let orderByUpdate = true;
  for (let i = 1; i < prs.length; i++) if (prs[i].updatedMs != null && prs[i - 1].updatedMs != null && prs[i].updatedMs > prs[i - 1].updatedMs) orderByUpdate = false;

  // fetch every head and target in one call; if that fails, one by one, so a single bad branch cannot stop the sweep
  const theirs = prs.filter(p => !p.mine && p.targetOk);
  const headRef = p => 'refs/remotes/review/pr-' + p.pr, targetRef = t => 'refs/remotes/review-target/' + t, stale = new Set();
  if (!offline) {
    const hs = theirs.map(p => '+refs/pull-requests/' + p.pr + '/from:' + headRef(p)), ts = [...new Set(theirs.map(p => p.target))].map(t => '+refs/heads/' + t + ':' + targetRef(t));
    const fetch = specs => spawnSync('git', ['-C', REPO, 'fetch', '--no-tags', '--quiet', fetchUrl(), ...specs], { timeout:300000, encoding:'utf8', env:SSH_ENV }).status === 0;
    // a ref that could not be fetched tonight is not read at all: yesterday's copy of it would pass for today's
    if (hs.length && !fetch(hs.concat(ts))) for (const s of ts.concat(hs)) if (!fetch([s])) stale.add(s.split(':')[1]);
  }
  for (const p of theirs) {
    p.head = stale.has(headRef(p)) ? null : gitOk(REPO, ['rev-parse', '--verify', '--quiet', headRef(p) + '^{commit}']);
    p.hasTarget = !stale.has(targetRef(p.target)) && !!gitOk(REPO, ['rev-parse', '--verify', '--quiet', targetRef(p.target) + '^{commit}']);
  }

  // how much room: at night the pile of reviews he has not walked is topped up to six; when he asks, six more
  const walked = new Set((readJsonOr(dir + '/walked.json', [])).filter(x => typeof x === 'string'));
  const head12 = p => (p.head || '').slice(0, 12), prev = p => st.reviewed[p.pr] || null;
  // counted the way the page counts: the newest review of every listed pull request that he has not walked, whatever its commit
  const unread = p => !!prev(p) && !walked.has(prev(p).id);
  const waiting = prs.filter(unread).length;
  const moreAt = Date.parse(opt('more') || ''), lastStart = Date.parse(st.lastStart || '');
  const more = isFinite(moreAt) && (!isFinite(lastStart) || moreAt > lastStart);
  const room = run.kind === 'sweep' || more ? PER : Math.max(0, PER - waiting);

  // what he asked for by number that has not been answered yet, the oldest ask first
  // answered before: the memory of (pr, at) pairs, and the list last sent to the page (what an older state file holds)
  const A = readAsked(dir), had = (Array.isArray(st.answered) ? st.answered : []).concat(Array.isArray(st.asked) ? st.asked : []);
  const answered = r => had.some(h => h && h.pr === r.pr && h.at === r.at && h.state !== 'held');
  const todo = A.valid.filter(r => !answered(r)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.pr - b.pr), askedPr = new Set(todo.map(r => r.pr));

  const picks = [], queue = [], cand = [], synced = [], built = builtReviews(); let used = 0;
  prs.forEach((p, i) => {
    const q = { pr:p.pr, title:p.title, author:p.mine ? '' : p.author, updatedAt:p.updatedMs != null ? new Date(p.updatedMs).toISOString() : '', review:'none', note:'' };
    if (!p.mine) q.yourState = p.yourState;   // his own pull requests carry none
    queue.push(q);
    const skip = note => { q.review = 'skip'; q.note = note; };
    if (p.mine) return skip('Yours');
    if (!p.targetOk) return skip('Odd branch name');
    if (!p.head || !p.hasTarget) return skip('Could not be read');
    const was = prev(p);
    if (was && was.head === head12(p)) { q.review = 'ready'; return; }
    const base = gitOk(REPO, ['merge-base', p.head, targetRef(p.target)]);
    if (was) {
      // a push that only brought the target branch in changed nothing of the author's: the review he has still stands.
      // One case apart: a review he has not read yet still has comments to post, and their line numbers hold only
      // while the pull request's own files are as they were. If the sync moved one of them, it is reviewed again.
      const t = base ? carried(was.head, base) : null;
      if (t && gitOk(REPO, ['diff', '--numstat', '--no-renames', t, p.head]) === '' && (!unread(p) || ownFilesSame(was.head, p.head, base))) { q.review = 'ready'; synced.push(p.pr); return; }
      q.review = 'redo';
    }
    // a pull request he asked for by number is read even when it is a draft or has failed twice: he asked
    if (!askedPr.has(p.pr) && isDraft(p.title)) return skip('Draft');
    const f = st.fails[p.pr];
    if (!askedPr.has(p.pr) && f && f.head === head12(p) && f.n >= 2) return skip('Failed twice; needs a person');
    if (!base) return skip('Could not be read');
    // once he has walked a review of it, every later look is a follow-up (seen); a changed pull request whose newest
    // review he has not read replaces that review, so it takes no room in the pile (replaces)
    cand.push({ p, q, i, was, base, seen:was ? seenOf(p.pr, walked, built) : null, replaces:unread(p) });
  });
  const sizeOf = (from, to) => {
    const z = { files:0, ins:0, del:0, codeFiles:0, code:0, made:0, test:0 };
    for (const l of git(REPO, ['diff', '--numstat', '--no-renames', from, to]).split('\n')) {
      const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(l); if (!m) continue;
      const a = m[1] === '-' ? 0 : +m[1], b = m[2] === '-' ? 0 : +m[2];
      z.files++; z.ins += a; z.del += b;
      if (isMade(m[3])) z.made += a + b; else if (TEST.test(m[3])) z.test += a + b; else { z.codeFiles++; z.code += a + b; }
    }
    return z;
  };
  const take = ({ p, q, i, was, base, seen }) => {
    const whole = sizeOf(base, p.head), follow = !!seen;
    if (!whole.files) { q.review = 'skip'; q.note = 'No change to read'; return false; }
    // since: the tree to compare the head with, to see only what the author changed after the round he walked (or, when
    // he has walked none, after the last review). A follow-up reads only that, so that is what its size is.
    const from = follow ? seen.head || was.head : was ? was.head : null, since = from ? carried(from, base) : null;
    const ss = since ? sizeOf(since, p.head) : null, m = follow && ss ? ss : whole;
    if (m.codeFiles > MAX_FILES || m.code > MAX_LINES || m.ins + m.del > MAX_ALL) { q.review = 'skip'; q.note = 'Too large for one sweep'; return false; }
    picks.push({ pr:p.pr, why:follow ? 'follow' : was ? 'changed' : 'new', rank:i + 1, title:p.title, author:p.author, target:p.target, base, head:p.head,
      files:whole.files, ins:whole.ins, del:whole.del, code:whole.code, test:whole.test, made:whole.made, approvals:p.approvals,
      updatedAt:q.updatedAt, round:was ? (was.round || 1) + 1 : 1, prevHead:from, since, follow, seenId:follow ? seen.id : null, seenFile:follow ? seen.file : null,
      sinceSize:ss ? { files:ss.files, ins:ss.ins, del:ss.del, code:ss.code } : null });
    return true;
  };
  // what he asked for goes first. A request that needs no place (not open, his own, already reviewed, too large) is answered
  // here; one that needs a place and finds the six taken is held for the next run.
  const askedPlan = [], reloadPicks = new Map();
  for (const r of todo) {
    const c = cand.find(x => x.p.pr === r.pr), q = queue.find(x => x.pr === r.pr), e = { pr:r.pr, at:r.at };
    // a pull request that left the open list for good is not open, also when the list was cut short; any other that is not listed
    // may be beyond the cut, so a cut-short list says so
    if (!q) askedPlan.push(Object.assign(e, !Object.hasOwn(st.closed, String(r.pr)) && truncated ? { plan:'skipped', line:ASK_LINE.cutShort } : { plan:'not-open', line:ASK_LINE.notOpen }));
    else if (!c && q.review === 'ready' && st.reviewed[r.pr] && prs.some(x => x.pr === r.pr && !x.mine && x.head)) {
      // Reload: reviewed at its newest commit (also when only the target branch came in). No review is made here; the session reads
      // its comments (said), and the settle pass decides. At most six reloads a run; the rest are held.
      const p = prs.find(x => x.pr === r.pr), was = st.reviewed[r.pr], base = gitOk(REPO, ['merge-base', p.head, targetRef(p.target)]), whole = base ? sizeOf(base, p.head) : null;
      if (reloadPicks.size >= PER) askedPlan.push(Object.assign(e, { plan:'held', line:ASK_LINE.held }));
      else if (!whole) askedPlan.push(Object.assign(e, { plan:'failed', line:ASK_LINE.unreadable }));
      else if (!whole.files) askedPlan.push(Object.assign(e, { plan:'skipped', line:ASK_LINE.noChange }));
      else {
        // the pick a same-commit follow-up would be, laid out by the settle pass only when a newer reply is found
        reloadPicks.set(r.pr, { pr:p.pr, why:'follow', rank:prs.indexOf(p) + 1, title:p.title, author:p.author, target:p.target, base, head:p.head,
          files:whole.files, ins:whole.ins, del:whole.del, code:whole.code, test:whole.test, made:whole.made, approvals:p.approvals,
          updatedAt:q.updatedAt, round:(was.round || 1) + 1, prevHead:p.head, since:gitOk(REPO, ['rev-parse', '--verify', '--quiet', p.head + '^{tree}']) || null,
          follow:true, same:true, seenId:was.id, seenFile:(built.get(was.id) || {}).file || null, sinceSize:{ files:0, ins:0, del:0, code:0 } });
        fs.mkdirSync(dir + '/pr-' + r.pr, { recursive:true });
        askedPlan.push(Object.assign(e, { plan:'reload' }));
      }
    }
    else if (!c) {
      const why = q.review === 'ready' ? ['skipped', 'ready'] : q.note === 'Yours' ? ['skipped', 'mine'] : q.note === 'Odd branch name' ? ['skipped', 'odd'] : q.note === 'Could not be read' ? ['failed', 'unreadable'] : ['skipped', 'other'];
      askedPlan.push(Object.assign(e, { plan:why[0], line:ASK_LINE[why[1]] }));
    }
    else if (picks.length >= PER) askedPlan.push(Object.assign(e, { plan:'held', line:ASK_LINE.held }));
    else if (take(c)) { picks[picks.length - 1].asked = true; askedPlan.push(Object.assign(e, { plan:'pick' })); }
    else askedPlan.push(Object.assign(e, { plan:'skipped', line:q.note === 'Too large for one sweep' ? ASK_LINE.tooLarge : q.note === 'No change to read' ? ASK_LINE.noChange : ASK_LINE.other }));
  }
  if (todo.length) cand.splice(0, cand.length, ...cand.filter(c => !askedPr.has(c.p.pr)));
  // while the Reviewer is paused (or in a session run) nothing else is picked
  if (!onlyAsked) {
    // each reload keeps one place (what he asked for goes first); it stays empty if the reload turns out unchanged
    // follow-ups first, in Bitbucket's order: a pull request he has already walked does not wait behind the unread pile
    for (const c of cand) if (c.seen && picks.length < PER - reloadPicks.size) take(c);
    // then the rest, as before
    for (const c of cand) { if (c.seen || picks.length >= PER - reloadPicks.size || (!c.replaces && used >= room)) continue; if (take(c) && !c.replaces) used++; }
  }

  for (const k of picks) layOut(dir, k);
  const askedDoc = A.valid.length || A.ignored ? { requests:A.valid.length, answered:A.valid.length - todo.length, ignored:A.ignored, list:askedPlan } : null;
  const out = Object.assign({ run:id, kind:run.kind, start:run.start, merged:mergedSaid, truncated, orderByUpdate, open:prs.length, mine:prs.filter(p => p.mine).length, waiting, room, more, picks, queue, odd, synced },
    told ? { paused } : {}, askedDoc ? { asked:askedDoc } : {}, reloadPicks.size ? { reloads:[...reloadPicks.keys()], reloadPicks:Object.fromEntries(reloadPicks) } : {});
  writeJson(dir + '/plan.json', out);
  say(printPlan(out, dir));
}
// What plan prints, from plan.json alone, so the settle pass prints the same shape. `reloads` and the line under it appear only while
// a reload is still undecided.
function printPlan(out, dir) {
  const list = out.asked && Array.isArray(out.asked.list) ? out.asked.list : [], open = list.filter(a => a.plan === 'reload').map(a => a.pr);
  return Object.assign({ run:out.run, merged:typeof out.merged === 'string' ? out.merged : 'none', room:out.room, waiting:out.waiting, more:out.more, open:out.open, truncated:out.truncated, orderByUpdate:out.orderByUpdate },
    typeof out.paused === 'boolean' ? { paused:out.paused } : {},
    out.asked ? { asked:{ requests:out.asked.requests, answered:out.asked.answered, ignored:out.asked.ignored, taking:list.filter(a => a.plan === 'pick').map(a => a.pr),
      answeredNow:list.filter(a => a.plan !== 'pick' && a.plan !== 'held' && a.plan !== 'reload').map(a => ({ pr:a.pr, state:a.plan })), held:list.filter(a => a.plan === 'held').map(a => a.pr) } } : {},
    open.length ? { reloads:open, next:'Read the comments for the reloads too: for each, call get_pr_comments and run said, as for a pick. Then run plan --run ' + out.run + ' --settle and use the workflowArgs it prints.' } : {},
    { picks:out.picks.map(k => Object.assign({ pr:k.pr, why:k.why, files:k.files, lines:k.ins + k.del, code:k.code, tests:k.test, toolMade:k.made }, k.asked ? { asked:true } : {}, k.sinceSize ? { changedSince:k.sinceSize.ins + k.sinceSize.del } : {})),
    skipped:out.queue.filter(q => q.review === 'skip' && q.note !== 'Yours').map(q => ({ pr:q.pr, why:q.note })),
    syncedOnly:out.synced,
    workflowArgs:{ dir, prs:out.picks.map(k => k.pr), follow:out.picks.filter(k => k.follow).map(k => k.pr) } });
}
// The second pass (plan --settle): the comments of each reload were read (said). reloadDecision, by times and counts, says what each comes to:
// unchanged and unreadable are answered; threads is laid out as a follow-up at the same commit, through layOut, when the run has room, and held
// when it is full. Running it again changes nothing: a decided reload is no longer `reload`.
function settle() {
  const { id, dir } = runDir(); mustHold(id);
  const P = readJsonOr(dir + '/plan.json', null);
  if (!P || !Array.isArray(P.picks) || !Array.isArray(P.queue)) die(64, 'no plan for this run: run plan first');
  const st = loadState();
  for (const e of P.asked && Array.isArray(P.asked.list) ? P.asked.list : []) {
    if (!e || typeof e !== 'object' || e.plan !== 'reload') continue;
    const was = st.reviewed[e.pr], k = P.reloadPicks && P.reloadPicks[e.pr];
    const d = reloadDecision({ watermark:watermarkOf(was), yours:readJsonOr(dir + '/pr-' + e.pr + '/yours.json', null) });
    if (d === 'unchanged') Object.assign(e, { plan:'unchanged', line:ASK_LINE.unchanged });
    else if (d === 'unreadable' || !k) Object.assign(e, { plan:'failed', line:ASK_LINE.commentsUnreadable });
    else if (P.picks.length >= PER) Object.assign(e, { plan:'held', line:ASK_LINE.held });
    else { layOut(dir, k); P.picks.push(Object.assign({}, k, { asked:true })); e.plan = 'pick'; }
  }
  P.settled = true;
  writeJson(dir + '/plan.json', P);
  say(printPlan(P, dir));
}

// ---------- build: the documents for the page, filtered, and the write that carries them (in parts) ----------
function readJournal(file) {
  if (!new RegExp('^' + recordsRoot().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/[^\\s]+/journal\\.jsonl$').test(file) || file.includes('..')) die(64, '--journal must be the journal.jsonl the workflow named');
  const label = new Map(), walks = new Map();
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    let o; try { o = JSON.parse(l); } catch (e) { continue; }
    if (o && o.type === 'started' && typeof o.label === 'string') label.set(o.key, o.label);
    if (o && o.type === 'result') { const m = /^check:(\d+)$/.exec(label.get(o.key) || ''); if (m && o.result && typeof o.result === 'object') walks.set(+m[1], o.result); }
  }
  return walks;
}
const VERDICT = { approve:'Good to approve', approve_after_fixes:'Small fixes, then fine', needs_work:'Needs work', needs_you:'Needs your call' };
// The team's totals for the page (decided by the owner, 7 Dec 2026): totals and middle values only, never a name. The
// document is rebuilt here field by field from numbers and times, so nothing else in that file can ride along to the page.
function teamDoc() {
  const s = readJsonOr(TEAM + '/summary.json', null); if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  const n = v => (typeof v === 'number' && isFinite(v) && v >= 0 && v < 1e6 ? Math.round(v * 10) / 10 : null);
  const iso = v => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(v) && isFinite(Date.parse(v)) ? v : null);
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  // a middle value standing on fewer than five pull requests is not passed on, whatever the file says
  const mid = v => (n(obj(v).n) != null && n(obj(v).n) >= 5 && n(obj(v).mid) != null ? { n:n(v.n), mid:n(v.mid), lo:n(v.lo), hi:n(v.hi) } : null);
  // a time that came from one pull request (the first merge counted) is cut to its day before it leaves the Mac
  const day = v => { const t = iso(v); return t ? new Date(Math.floor(Date.parse(t) / 864e5) * 864e5).toISOString() : null; };
  const at = iso(s.at), o = obj(s.open), m = obj(s.merged), a = obj(s.acts);
  if (!at || s.v !== 2) return null;   // a file from an older team.mjs was counted under looser rules: it is not sent
  // Fewer than four people, or merges from fewer than three of them: a total would be one person's own number, so the
  // page gets an empty card. (team.mjs applies the same rule; this is the last gate before the page.)
  if (n(s.people) == null || n(s.people) < 4 || (n(m.n) !== 0 && !(n(m.authors) >= 3))) return { at, days:n(s.days), from:null, people:null, open:{ n:null, author:null, reviewer:null, ready:null, draft:null, more:false },
    merged:{ n:null, days:null }, rounds:null, first:null, noReview:null, acts:{ read:null, of:null } };
  return { at, days:n(s.days), from:day(s.from), people:n(s.people), open:{ n:n(o.n), author:n(o.author), reviewer:n(o.reviewer), ready:n(o.ready), draft:n(o.draft), more:o.more === true },
    merged:{ n:n(m.n), days:mid(m.days) }, rounds:mid(s.rounds), first:mid(s.first), noReview:n(s.noReview), acts:{ read:n(a.read), of:n(a.of) } };
}
function build() {
  const { id, dir, run } = runDir(), st = loadState(), P = readJson(dir + '/plan.json');
  mustHold(id);
  // the people who commented are named in said.txt, so their names are filtered too (who.json, written beside it)
  const who = P.picks.flatMap(k => { const w = readJsonOr(dir + '/pr-' + k.pr + '/who.json', []); return Array.isArray(w) ? w.filter(x => typeof x === 'string') : []; });
  const gate = makeGate(loadNames(dir + '/names.json').concat(who)), now = new Date().toISOString(), stamp = id.slice(4, 17);   // 20261205T1812
  const walks = opt('journal') ? readJournal(opt('journal')) : new Map();
  if (P.picks.length && !opt('journal') && !P.picks.some(k => fs.existsSync(dir + '/pr-' + k.pr + '/walk.json')))
    die(2, 'NOT BUILT. Reviews were planned but no --journal was given. The journal is the workflow\'s transcript folder plus /journal.jsonl. Nothing was written.');
  const ver = {}; for (const kv of (opt('versions') || '').split(',')) { const m = /^(queue|news|meta|team)=(\d+)$/.exec(kv.trim()); if (m) ver[m[1]] = +m[2]; }
  fs.mkdirSync(dir + '/out', { recursive:true });
  // The time the reviews carry is the time of this run's FIRST build (out/first-build.json), not of this one. A review part that is on the page can never be
  // sent a second time (the database refuses a second write of a document that exists, and a review carries no ifVersion), so when the last part is refused
  // because a version moved and the run builds again, its review parts must be byte for byte the ones already sent. Only reviewedAt uses it: every other
  // time (news, runs/<id> end, seconds) stays the current time and lives in the last part. A file that is missing or damaged is replaced by the current time.
  const firstAt = (() => { const f = readJsonOr(dir + '/out/first-build.json', null), t = f && typeof f === 'object' ? f.at : null;
    return typeof t === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(t) && new Date(t).toISOString() === t ? t : null; })();
  const reviewedAt = firstAt || now;
  const reviews = [], failed = [], hitsAll = new Map(), fresh = [];
  for (const k of P.picks) {
    const wf = dir + '/pr-' + k.pr + '/walk.json';
    if (walks.has(k.pr)) writeJson(wf, walks.get(k.pr));
    const walk = readJsonOr(wf, null);
    if (!walk) { failed.push({ pr:k.pr, step:'review', code:'no_walk' }); continue; }
    try {
      const rid = 'pr-' + k.pr + '-' + stamp;
      const b = buildReview({ repo:REPO, pr:k.pr, base:k.base, head:k.head, walk, gate, meta:{ title:k.title, target:k.target, updatedAt:k.updatedAt, reviewedAt, approvals:k.approvals, round:k.round, author:k.author, follow:k.follow === true },
        yours:readJsonOr(dir + '/pr-' + k.pr + '/yours.json', null) });   // the script's own list of his threads (said writes it)
      writeJson(dir + '/out/' + rid + '.json', b.doc);
      for (const [kind, n] of b.hits) hitsAll.set(kind, (hitsAll.get(kind) || 0) + n);
      const lv = l => b.doc.spots.filter(s => s.level === l).length;
      // his own points and what became of them: counts only, for the news line and the record of the run
      const ys = Array.isArray(b.doc.yours) ? b.doc.yours : [], yn = s => ys.filter(y => y.state === s).length, pts = n => n + (n === 1 ? ' point' : ' points');
      reviews.push(Object.assign({ pr:k.pr, id:rid, round:k.round, head:b.doc.head, verdict:b.doc.verdict, eyes:lv('eyes'), check:lv('check'), fine:lv('fine'), general:b.general,
        dropped:Array.isArray(walk.dropped) ? walk.dropped.length : 0, replaced:[...b.hits.values()].reduce((a, x) => a + x, 0) },
        k.follow ? { follow:true } : {}, ys.length ? { yours:{ n:ys.length, fixed:yn('fixed'), answered:yn('answered'), open:yn('open') } } : {}, { doc:b.doc }));
      const look = lv('eyes') + lv('check');
      const yline = ys.length ? 'Your ' + pts(ys.length) + ': ' + [[yn('fixed'), 'fixed'], [yn('answered'), 'answered'], [yn('open'), 'still open']].filter(x => x[0]).map(x => x[0] + ' ' + x[1]).join(', ') + '. ' : '';
      fresh.push({ id:'n-' + stamp + '-' + k.pr, at:now, kind:k.round > 1 ? 'review_redo' : 'review_ready', pr:k.pr, review:rid, title:b.doc.title,
        line:k.follow && yline ? yline + (look ? look + ' new ' + (look === 1 ? 'point' : 'points') + ' to look at.' : 'Nothing new to raise.')
          : VERDICT[b.doc.verdict] + '. ' + (look ? pts(look) + ' to look at.' : 'Nothing to raise.') });
    } catch (e) { failed.push({ pr:k.pr, step:'build', code:'builder' }); fs.writeFileSync(dir + '/pr-' + k.pr + '/build-error.txt', String(e && e.stack || e)); }
  }
  // the answer to each pull request he asked for: what this run found, then the earlier answers still carried (newest first, twenty at most)
  const oneL = x => String(x == null ? '' : x).replace(/\s+/g, ' ').trim();
  const cleanAsked = x => (x && typeof x === 'object' && Number.isInteger(x.pr) && x.pr > 0 && askTime(x.at) && ASK_STATES.includes(x.state)
    ? { pr:x.pr, at:x.at, state:x.state, line:gate.clean(oneL(x.line).slice(0, 200), hitsAll) } : null);
  const askedNow = [];
  for (const a of Array.isArray(P.asked && P.asked.list) ? P.asked.list : []) {
    if (!a || typeof a !== 'object') continue;
    if (a.plan === 'reload') {   // the settle pass was not run: nothing is lost and nothing is invented
      const was = st.reviewed[a.pr], d = reloadDecision({ watermark:watermarkOf(was), yours:readJsonOr(dir + '/pr-' + a.pr + '/yours.json', null) });
      askedNow.push(cleanAsked(d === 'unchanged' ? { pr:a.pr, at:a.at, state:'unchanged', line:ASK_LINE.unchanged } : { pr:a.pr, at:a.at, state:'held', line:ASK_LINE.held }));
      continue;
    }
    if (a.plan !== 'pick') { askedNow.push(cleanAsked({ pr:a.pr, at:a.at, state:a.plan, line:a.line })); continue; }
    const r = reviews.find(x => x.pr === a.pr), f = failed.find(x => x.pr === a.pr), look = r ? r.eyes + r.check : 0;
    askedNow.push(cleanAsked(r ? { pr:a.pr, at:a.at, state:'reviewed', line:'Reviewed. ' + VERDICT[r.verdict] + '. ' + (look ? look + (look === 1 ? ' point' : ' points') + ' to look at.' : 'Nothing to raise.') }
      : { pr:a.pr, at:a.at, state:'failed', line:f && f.code === 'no_walk' ? 'The reviewers sent nothing back for it. Ask again later.' : 'The review could not be put together. Ask again later.' }));
  }
  const asNow = askedNow.filter(Boolean).sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.pr - a.pr);
  const askedAll = [], haveAsked = new Set();
  for (const x of asNow.concat((Array.isArray(st.asked) ? st.asked : []).map(cleanAsked))) { if (x && !haveAsked.has(x.pr)) { haveAsked.add(x.pr); askedAll.push(x); } }
  askedAll.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.pr - a.pr);   // newest request first, as the page and the docs say
  askedAll.length = Math.min(askedAll.length, ASK_KEEP);
  // the queue as the page shows it: Bitbucket's order, and where each pull request stands after this sweep
  const done = new Set(reviews.map(r => r.pr));
  // the author's name rides in its own field (plainName): it is the one name the page shows, and it never goes through a text
  const list = P.queue.map(q => Object.assign({ pr:q.pr, title:gate.clean(q.title, hitsAll).slice(0, 160) }, plainName(q.author) ? { author:plainName(q.author) } : {},
    { updatedAt:q.updatedAt, review:done.has(q.pr) ? 'ready' : q.review, note:q.note },
    // a fixed word, or nothing: any other value (a plan written by hand, a damaged file) is dropped here, never written
    q.note !== 'Yours' && validYourState(q.yourState) ? { yourState:q.yourState } : {}));
  const closedNow = closedRows({ marks:st.closed, reviewed:st.reviewed, inList:new Set(list.map(q => q.pr)) });   // never one that is in the list
  const queueDoc = Object.assign({ syncedAt:P.start, truncated:!!P.truncated, orderByUpdate:!!P.orderByUpdate, list },   // the sweep's START time: a "more" pressed while it ran still counts
    typeof P.paused === 'boolean' ? { paused:P.paused } : {}, askedAll.length ? { asked:askedAll } : {}, closedNow.length ? { closed:closedNow } : {});
  if (Array.isArray(st.lastQueue)) {
    const had = new Set(st.lastQueue), came = list.filter(q => !had.has(q.pr) && q.review !== 'skip').length;
    if (came) fresh.push({ id:'n-' + stamp + '-queue', at:now, kind:'queue_new', pr:null, review:null, title:came + (came === 1 ? ' new pull request' : ' new pull requests') + ' in the queue', line:'' });
  }
  // earlier news is cleaned again with tonight's names: a name or a shop added to the list since must not stop the sweep
  const old = (Array.isArray(st.news) ? st.news : []).filter(n => n && typeof n === 'object').map(n => Object.assign({}, n, { title:gate.clean(String(n.title || ''), hitsAll), line:gate.clean(String(n.line || ''), hitsAll) }));
  const news = fresh.concat(old).slice(0, NEWS_MAX);
  const theirs = list.filter(q => q.note !== 'Yours');
  const metaDoc = { lastRunAt:P.start, queue:theirs.length, reviewed:theirs.filter(q => q.review === 'ready').length };
  const runDoc = { v:1, kind:P.kind, start:P.start, end:now, ok:true, reach:true, seconds:Math.round((Date.parse(now) - Date.parse(P.start)) / 1000),
    queue:{ open:P.open, mine:P.mine, truncated:!!P.truncated, orderByUpdate:!!P.orderByUpdate }, waiting:P.waiting, room:P.room, more:!!P.more,
    syncedOnly:Array.isArray(P.synced) ? P.synced.length : 0,
    picked:P.picks.map(k => Object.assign({ pr:k.pr, why:k.why, rank:k.rank, files:k.files, lines:k.ins + k.del, code:k.code || 0, tests:k.test || 0 }, k.asked ? { asked:true } : {})),
    reviewed:reviews.map(({ doc, ...r }) => r), failed,
    skipped:P.queue.filter(q => q.review === 'skip' && q.note !== 'Yours').map(q => ({ pr:q.pr, why:q.note })),
    agents:{ sonnet:P.picks.length, opus:P.picks.length - failed.filter(f => f.code === 'no_walk').length }, replaced:Object.fromEntries(hitsAll), odd:P.odd.length };
  if (typeof P.paused === 'boolean') runDoc.paused = P.paused;
  if (P.asked) { const n = s => asNow.filter(x => x.state === s).length;
    runDoc.asked = { requests:P.asked.requests, answered:P.asked.answered, ignored:P.asked.ignored, reviewed:n('reviewed'), unchanged:n('unchanged'), notOpen:n('not-open'), skipped:n('skipped'), failed:n('failed'), held:n('held') }; }
  if (run.offline) runDoc.offline = true;
  // last look before anything leaves this Mac: no text bound for the page may still trip the filter
  const left = [];
  reviews.forEach(r => reviewTexts(r.doc).forEach(t => gate.dirty(t).forEach(kd => left.push(r.id + ':' + kd))));
  list.forEach(q => gate.dirty(q.title).forEach(kd => left.push('queue:' + kd)));
  news.forEach(n => gate.dirty(n.title + ' ' + n.line).forEach(kd => left.push('news:' + kd)));
  askedAll.forEach(a => gate.dirty(a.line).forEach(kd => left.push('asked:' + kd)));
  if (left.length) die(2, 'NOT BUILT. The privacy filter still finds: ' + [...new Set(left)].join(', ') + '. Write nothing to the page; stop and say so.');
  const set = (p, data, v) => Object.assign({ op:'set', path:p }, v ? { ifVersion:v } : {}, { data });
  const ops = reviews.map(r => set('reviews/' + r.id, r.doc)).concat([
    set('state/queue', queueDoc, ver.queue), set('state/news', { list:news }, ver.news),
    Object.assign({ op:'merge', path:'meta/review' }, ver.meta ? { ifVersion:ver.meta } : {}, { data:metaDoc }),
    set('runs/' + id, runDoc)]);
  // A session run counts no team numbers. The newest team totals ride along, but only when the caller named state/team's version (team=0: it does not exist
  // yet). The database refuses a write to an existing document without its version, and it refuses the whole call: an
  // optional passenger must never be the reason the night's reviews do not land.
  const team = 'team' in ver && run.kind !== 'session' ? teamDoc() : null; if (team) ops.push(set('state/team', team, ver.team));
  if (!firstAt) { try { writeJson(dir + '/out/first-build.json', { at:reviewedAt }); } catch (e) { try { fs.rmSync(dir + '/out/first-build.json.tmp', { force:true }); } catch (e2) { /* the time is only a convenience */ } } }
  writeJson(dir + '/out/ops.json', ops);
  const parts = writeParts(dir, ops);
  writeJson(dir + '/out/result.json', Object.assign({ news, queue:list.map(q => q.pr), reviews:reviews.map(({ doc, ...r }) => r), failed, runDoc }, askedAll.length ? { asked:askedAll } : {},
    asNow.some(x => x.state !== 'held') ? { answeredNow:asNow.filter(x => x.state !== 'held').map(x => ({ pr:x.pr, at:x.at })) } : {}));
  st.pending = id; writeJson(STATE, st);   // until done says the write landed, the next sweep asks the page whether it did
  say({ run:id, opsFile:dir + '/out/ops.json', ops:ops.length, bytes:fs.statSync(dir + '/out/ops.json').size, parts,
    reviewed:reviews.map(r => ({ pr:r.pr, id:r.id, verdict:r.verdict, eyes:r.eyes, check:r.check })), failed, replaced:Object.fromEntries(hitsAll),
    versionsUsed:ver, next:'One db_write call per part, in order, each with exactly the ops in that part\'s file. After each: check-write --run ' + id + ' --part <n>. Then: done --written yes|no' });
}
// The write goes out in parts (out/parts/01.json, 02.json, ...), one db_write call each. The review ops come first, in their order, packed greedily
// while the part's file stays at or under PART_MAX (one review that is larger than that gets a part of its own: none is cut or dropped). Every other
// op, in its order, is the last part, always alone: runs/<id> travels in it, so that its presence on the page still means every part before it went through.
function writeParts(dir, ops) {
  const pdir = dir + '/out/parts';
  fs.rmSync(pdir, { recursive:true, force:true });   // a second build of the same run must not leave an older cut behind
  fs.mkdirSync(pdir, { recursive:true });
  const size = list => Buffer.byteLength(JSON.stringify(list, null, 1));   // what writeJson writes
  const cut = [];
  for (const o of ops.filter(x => x.path.startsWith('reviews/'))) {
    const cur = cut[cut.length - 1];
    if (cur && size(cur.concat([o])) <= PART_MAX) cur.push(o); else cut.push([o]);
  }
  cut.push(ops.filter(x => !x.path.startsWith('reviews/')));
  return cut.map((list, i) => { const file = pdir + '/' + String(i + 1).padStart(2, '0') + '.json'; writeJson(file, list); return { n:i + 1, file, ops:list.length, bytes:fs.statSync(file).size }; });
}

// ---------- done: remember what reached the page, tidy up ----------
function done() {
  const { id, dir, run } = runDir(), st = loadState(), written = opt('written');
  if (!['yes', 'no'].includes(written)) die(64, '--written must be yes or no');
  if (run.end) die(3, 'This run was already finished. Nothing was done.');
  const R = readJsonOr(dir + '/out/result.json', null), P = readJsonOr(dir + '/plan.json', null), mine = holdsLock(id);
  // yes: the memory takes the run's result. no: the memory keeps "pending", and the next sweep asks the page itself.
  if (written === 'yes' && mine && applyResult(st, dir)) { if (st.pending === id) st.pending = null; writeJson(STATE, st); }
  for (const e of fs.readdirSync(dir, { withFileTypes:true })) if (e.isDirectory() && /^pr-\d+$/.test(e.name)) fs.rmSync(path.join(dir, e.name, 'tree'), { recursive:true, force:true });
  writeJson(dir + '/run.json', Object.assign(run, { end:new Date().toISOString(), written:written === 'yes' }, R ? { reviewed:R.reviews.length, failed:R.failed.length } : {}, mine ? {} : { lostLock:true }));
  if (mine) unlock();
  const n = R ? R.reviews.length : 0;
  console.log(['Sweep ' + id + (run.offline ? ' (offline test)' : '') + ': ' + (n ? 'reviewed ' + n + ' (' + R.reviews.map(r => 'PR ' + r.pr).join(', ') + ')' : 'nothing new to review') + '.',
    R && R.failed.length ? 'Failed: ' + R.failed.map(f => 'PR ' + f.pr + ' at ' + f.step).join(', ') + '.' : null,
    P ? 'Queue: ' + P.open + ' open, ' + P.mine + ' yours; ' + P.waiting + ' reviews were still waiting for a walk.' : null,
    askedLine(P, R),
    !mine ? 'This run had lost the lock to a newer sweep, so nothing was recorded here.' : null,
    written === 'yes' ? 'Written to the page.' : 'NOT written to the page; the next sweep does this work again.'].filter(Boolean).join('\n'));
}

// one more line for the last message, only when the Reviewer was paused or he asked for something by number
function askedLine(P, R) {
  const a = R && R.runDoc && R.runDoc.asked, paused = !!P && P.paused === true;
  if (!a && !paused) return null;
  const parts = a ? [[a.reviewed, 'reviewed'], [a.unchanged, 'unchanged'], [a.notOpen, 'not open'], [a.skipped, 'skipped'], [a.failed, 'failed'], [a.held, 'held for the next run']].filter(x => x[0]).map(x => x[0] + ' ' + x[1]) : [];
  return [paused ? 'The Reviewer is paused: only pull requests he asked for are reviewed.' : null,
    a ? 'Asked for by number: ' + (parts.join(', ') || 'nothing new') + (a.ignored ? '; ' + a.ignored + ' not understood and ignored' : '') + '.' : null].filter(Boolean).join(' ');
}

function seed() {
  const st = loadState(), list = readJson(opt('file'));
  for (const x of Array.isArray(list) ? list : []) { const pr = posInt(x.pr); if (pr != null && typeof x.head === 'string' && typeof x.id === 'string' && !st.reviewed[pr]) st.reviewed[pr] = { head:x.head.slice(0, 12), id:x.id, at:String(x.at || ''), round:1 }; }
  fs.mkdirSync(LOG, { recursive:true }); writeJson(STATE, st);
  say({ reviewed:Object.keys(st.reviewed).length });
}

try {
  ({ start, prs, plan, said, build, done, seed }[cmd] || (() => die(64, 'usage: sweep.mjs start|prs|plan|said|build|done|seed (see the top of this file)')))();
} catch (e) {
  console.error('sweep.mjs ' + cmd + ' failed: ' + (e && e.message ? String(e.message).split('\n')[0].slice(0, 300) : 'unknown error'));
  process.exit(1);
}
