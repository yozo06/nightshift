// Shared by sweep.mjs and build-review.mjs: git without a shell, the privacy filter, and the review-document builder.
// Nothing here talks to the network except `git fetch` in sweep.mjs. Nothing here reads or prints a credential.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { defaultRoot, repoPath, fetchUrl, ownerNames, generatedPaths, prLinkBase, projectKey, repository, pageSlug, recordsRoot, knownWords } from './settings.mjs';

// The folders and links that are the owner's own come from config.json, through settings.mjs (see config.example.json).
// NS is the tool's own folder (the one above tools/). NS_SWEEP_REPO points the sweep at another clone: for tests only,
// never set in a real sweep. A key a tool needs and config.json does not hold stops that tool with one plain line.
export const NS = defaultRoot();
export const sweepRepo = () => process.env.NS_SWEEP_REPO || repoPath();
export { repoPath, prLinkBase, projectKey, repository, pageSlug, recordsRoot, fetchUrl, ownerNames, generatedPaths };

export const die = (code, msg) => { console.error(msg); process.exit(code); };
export const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
export const readJsonOr = (p, d) => { try { return readJson(p); } catch (e) { return d; } };
// written to a side file first and then renamed, so a run that is killed mid-write never leaves half a file behind
export const writeJson = (p, v) => { fs.writeFileSync(p + '.tmp', JSON.stringify(v, null, 1)); fs.renameSync(p + '.tmp', p); };
export const posInt = v => (Number.isInteger(v) && v > 0 ? v : typeof v === 'string' && /^[1-9]\d{0,8}$/.test(v) ? +v : null);
const str = (v, n) => (typeof v === 'string' ? v : '').trim().slice(0, n);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);
// The one person's name that reaches the page: a pull request's author, as Bitbucket shows it (the owner's decision,
// 7 Dec 2026, so he knows whom to talk to). It travels in a field of its own, never inside a text, and only a plain
// name passes: letters, spaces and . ' - , at most 60 characters. Anything else (a link, a key, a mail address) is dropped.
export const plainName = v => { const t = (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim(); return /^\p{L}[\p{L}\p{M} .'-]{0,59}$/u.test(t) ? t : ''; };
// like str, but a text over its length ends at its last whole sentence when that keeps at least half of it
const sent = (v, n) => { const t = typeof v === 'string' ? v.trim() : ''; if (t.length <= n) return t;
  const cut = t.slice(0, n), end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  return end >= n / 2 ? cut.slice(0, end + 1) : cut.slice(0, n - 1).trimEnd() + '\u2026'; };

// The owner's own state on a queue row (contracts/reviews-stay-true.md, section 1): a fixed word, never a text.
// reviewers is a pull request's reviewer rows as Bitbucket lists them ({ slug, name, status }). isOwnerRow says whether a
// row is the owner's (sweep.mjs decides, with its own owner list). The status is read the way team.mjs reads it: an exact word.
export const YOUR_STATES = ['approved', 'unapproved', 'needs_work', 'not_listed'];
export const validYourState = v => YOUR_STATES.includes(v);
const STATUS_WORD = { APPROVED:'approved', UNAPPROVED:'unapproved', NEEDS_WORK:'needs_work' };
export const yourStateOf = (reviewers, isOwnerRow) => {
  const row = (Array.isArray(reviewers) ? reviewers : []).find(r => r && typeof r === 'object' && isOwnerRow(r));
  return row && typeof row.status === 'string' && Object.hasOwn(STATUS_WORD, row.status) ? STATUS_WORD[row.status] : 'not_listed';
};

// What a Reload on a pull request that is already reviewed at its newest commit comes to (contracts/reload.md, section 2).
// watermark: the start time of the run that last wrote a review for it. yours: the parsed pr-<n>/yours.json that `said` writes
// (or null when it is missing or unreadable). Only times and counts decide; no word of a comment is read.
//   'unreadable': there is no usable list of his threads.  'threads': the comments were cut short, or a reply to one of his
//   threads is later than the watermark (a reply at exactly the watermark is not newer), or a reply has no readable time
//   (it cannot be shown to be old).  'unchanged': none of that.
export const reloadDecision = ({ watermark, yours } = {}) => {
  if (!yours || typeof yours !== 'object' || Array.isArray(yours) || !Array.isArray(yours.threads) || typeof yours.partial !== 'boolean') return 'unreadable';
  if (yours.partial) return 'threads';
  const w = typeof watermark === 'string' ? Date.parse(watermark) : NaN;
  for (const t of yours.threads) {
    if (!t || typeof t !== 'object' || t.reply !== true) continue;
    const at = typeof t.replyAt === 'string' ? Date.parse(t.replyAt) : NaN;
    if (!isFinite(at) || !isFinite(w) || at > w) return 'threads';
  }
  return 'unchanged';
};

// The watermark of one entry of the sweep's memory (st.reviewed[pr]): seenAt, the start of the run that wrote the review.
// An entry written before version 16 has none. The run's start is then read from the review id (pr-<n>-<YYYYMMDDTHHMM>, UTC,
// cut to the minute, so never later than the real start: the safe side, one extra follow-up at most). Only when the id cannot
// be read does its `at` decide (the end of that run's write, which can be later than a reply the review never saw).
export const watermarkOf = was => {
  if (!was || typeof was !== 'object') return undefined;
  if (typeof was.seenAt === 'string' && isFinite(Date.parse(was.seenAt))) return was.seenAt;
  const m = typeof was.id === 'string' ? /-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})$/.exec(was.id) : null;
  if (m) {
    const fromId = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00.000Z`;
    if (isFinite(Date.parse(fromId))) return fromId;
  }
  return was.at;
};

// git with an argument array (no shell), and file names taken literally (never as patterns)
const GIT_ENV = Object.assign({}, process.env, { GIT_LITERAL_PATHSPECS:'1', GIT_TERMINAL_PROMPT:'0' });
export const git = (repo, args, extra) => execFileSync('git', ['-C', repo, ...args], Object.assign({ encoding:'utf8', maxBuffer:512 * 1024 * 1024, env:GIT_ENV, stdio:['ignore', 'pipe', 'pipe'] }, extra || {}));
export const gitOk = (repo, args) => { try { return git(repo, args).trim(); } catch (e) { return null; } };

/* The privacy filter. Everything the sweep writes to the hosted page goes through it. It does not ask anyone to reword:
   it replaces what it finds, the same way every time, and counts what it replaced.
   names: display names and usernames of the people on the open pull requests, plus the owner's; a local list of
   merchant or shop names (log/deny.txt, one per line) is added when it exists. That file never leaves this Mac. */
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const COMMON = new Set(['service', 'account', 'access', 'token', 'tokens', 'admin', 'jenkins', 'build', 'test', 'tests', 'user', 'users', 'team', 'release', 'beta', 'main', 'master',
  'system', 'support', 'checkout', 'payment', 'payments', 'order', 'orders', 'review', 'reviewer', 'author', 'approver', 'merchant', 'customer', 'bitbucket',
  // the filter's own placeholders and the words of the sweep's own fixed sentences: a name that equals one of these is
  // not replaced, or the sweep's own text would trip the last check and stop every run
  'name', 'link', 'number', 'email', 'removed', 'looked', 'like', 'secret', 'good', 'approve', 'small', 'fixes', 'then', 'fine', 'needs', 'work', 'your', 'call', 'point', 'points',
  'look', 'nothing', 'raise', 'pull', 'request', 'requests', 'queue', 'privacy', 'filter', 'replaced', 'word', 'words', 'this', 'read', 'drafted', 'comment', 'before', 'post',
  'comments', 'description', 'list', 'changed', 'files', 'diff',
  'fixed', 'answered', 'still', 'open', 'earlier', 'missed', 'round', 'follow', 'settled']);
export function makeGate(names) {
  const parts = new Set();
  for (const n of Array.isArray(names) ? names : []) {
    if (typeof n !== 'string') continue;
    const full = n.trim().toLowerCase(); if (full.length >= 4) parts.add(full);
    for (const p of full.split(/[\s._@-]+/)) if (p.length >= 4 && !/^\d+$/.test(p)) parts.add(p);
  }
  for (const w of COMMON) parts.delete(w);
  for (const w of knownWords()) parts.delete(w.toLowerCase());   // the owner's own product and company words (config.json: knownWords)
  const nameRes = [...parts].sort((a, b) => b.length - a.length).map(p => new RegExp('(?<![A-Za-z0-9])' + esc(p) + '(?![A-Za-z0-9])', 'gi'));
  const SECRET = /BBDC-[A-Za-z0-9+/=_-]{6,}|(?:eyJ[A-Za-z0-9_-]{10,}\.){2}|\b(?:sk|pk|rk|rzp)_(?:live|test)_[A-Za-z0-9]{8,}|\bAKIA[0-9A-Z]{12,}|\b(?:shpat|shpss|shpca|ghp|gho|xoxa|xoxb|xoxp|xoxs)[_-][A-Za-z0-9_-]{8,}|\b(?:sk-ant-|glpat-|xkeysib-)[A-Za-z0-9_-]{8,}|\bAIza[0-9A-Za-z_-]{20,}|-----BEGIN [A-Z ]+-----|\b[0-9a-fA-F]{32,}\b/;
  // a long unbroken run with capitals, small letters and digits is treated as a key. A file path has several slashes and is left alone.
  const LONG = /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/=_-]{40,}(?![A-Za-z0-9+/=_-])/g;
  // Nor is a long branch or test-case name: three or more plain lowercase words joined by - or _ (first real sweep: a
  // 61-character target branch was removed as a secret).
  const wordy = m => m.split(/[-_/]+/).filter(w => /^[a-z]{3,}$/.test(w)).length >= 3;
  const keyLike = text => (text.match(LONG) || []).some(m => /[a-z]/.test(m) && /[A-Z]/.test(m) && /\d/.test(m) && (m.match(/\//g) || []).length < 3 && !wordy(m));
  const RULES = [   // in this order
    ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, '[email]'],
    ['handle', /[A-Za-z0-9._-]+@[A-Za-z]{2,}\b|(?<![A-Za-z0-9])@[A-Za-z][A-Za-z0-9._-]+/g, '[name]'],      // a payment handle, or an @mention
    ['link', /\bhttps?:\/\/[^\s)>\]]+|\bwww\.[^\s)>\]]+|\b[a-z0-9-]+\.myshopify\.com\b/gi, '[link]'],
    ['phone', /(?<![0-9A-Za-z])\+?(?:\d[\s-]?){9,14}\d(?![0-9A-Za-z])/g, '[number]'],
    ['number', /(?<![0-9A-Za-z.#-])#?\d{6,}(?![0-9A-Za-z])/g, '[number]'],
    // the reviewers' own working files: he never sees them, so their names mean nothing on the page
    ['runfile', /\bsaid\.txt\b/g, 'the comments'],
    ['runfile', /\babout\.txt\b/g, 'the description'],
    ['runfile', /\bchanged\.txt\b/g, 'the list of changed files'],
    ['runfile', /\b(?:diff|since)\.patch\b/g, 'the diff'],
    ['runfile', /\byours\.txt\b/g, 'your comments'],
    ['runfile', /\bearlier\.txt\b/g, 'the earlier review'],
  ];
  // clean(text) -> the text with every hit replaced; hits is a Map kind -> count, added to as it goes
  function clean(text, hits) {
    if (typeof text !== 'string' || !text) return '';
    const bump = k => hits && hits.set(k, (hits.get(k) || 0) + 1);
    if (SECRET.test(text) || keyLike(text)) { bump('secret'); return '[removed: it looked like a secret]'; }
    let t = text;
    for (const [kind, re, to] of RULES) t = t.replace(re, () => { bump(kind); return to; });
    for (const re of nameRes) t = t.replace(re, () => { bump('name'); return '[name]'; });
    return t;
  }
  const dirty = text => { const h = new Map(); clean(text, h); return [...h.keys()]; };   // what is still in a text: [] when clean
  return { clean, dirty, size:parts.size };
}
export function loadNames(file) {
  const names = readJsonOr(file, null);
  if (!Array.isArray(names) || !names.some(n => typeof n === 'string' && n.trim())) die(64, 'names.json is missing or empty: ' + file);
  let deny = [];
  // the local list sits in the log folder; a test that moves that folder (NS_SWEEP_LOG) must not read the real one
  try { deny = fs.readFileSync((process.env.NS_SWEEP_LOG || NS + '/log') + '/deny.txt', 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')); } catch (e) { /* optional */ }
  return names.concat(deny);
}

/* The owner's threads of one review (contracts/reviews-stay-true.md, section 2).
   list: the script's own file for this pull request (sweep.mjs said writes yours.json):
     { partial, more, threads:[{ n, point, where, reply (a comment by someone else follows his last), resolved, first (the first
       comment's id or null), offer (a reply may be sent to it) }] }
   answer: the reviewers' answer, [{ number, result, reason, draft?, sure? }], one entry per thread that has a reply.
   The answer is taken whole or not at all. Nothing a model wrote becomes a thread id, a link, a place, a point or a state. */
const RESULTS = ['fixed', 'holds', 'not_settled'], STATE_OF = { fixed:'fixed', holds:'answered', not_settled:'open' };
function yoursOf({ list, answer, url, cs, cl }) {
  const L = list && typeof list === 'object' ? list : {};
  const threads = (Array.isArray(L.threads) ? L.threads : []).filter(t => t && typeof t === 'object' && posInt(t.n) != null).slice(0, 8);
  const partial = L.partial === true, more = Number.isInteger(L.more) && L.more >= 1 ? L.more : 0;
  const judged = new Set(threads.filter(t => t.reply === true).map(t => posInt(t.n)));
  // one entry per judged thread, each number once and only numbers from the list: otherwise the whole answer is refused
  const by = new Map();
  let ok = answer === undefined || answer === null ? judged.size === 0 : Array.isArray(answer) && answer.length === judged.size;
  if (ok && Array.isArray(answer)) for (const x of answer) {
    const n = x && typeof x === 'object' ? posInt(x.number) : null;
    if (n == null || !judged.has(n) || by.has(n)) { ok = false; break; }
    by.set(n, x);
  }
  const entries = [];
  for (const t of threads) {
    const point = cs(t.point, 400); if (!point) continue;
    const x = ok ? by.get(posInt(t.n)) : null, result = x ? oneOf(x.result, RESULTS, null) : null, first = posInt(t.first);
    const reason = result ? cs(x.reason, 300) : '', draft = result === 'not_settled' ? cs(x.draft, 600) : '';
    const e = { point, state:result ? STATE_OF[result] : 'open', where:cl(t.where, 200) || 'general' };
    // no_reply is the script's word; it never says it when the comments were cut short (a reply may be out of sight)
    if (result) e.result = result; else if (t.reply !== true && !partial) e.result = 'no_reply';
    if (result) e.sure = oneOf(x.sure, ['checked', 'likely', 'question'], 'likely');
    if (reason) e.reason = reason;
    if (draft) e.draft = draft;
    if (t.offer === true && first != null) e.thread = first;
    if (first != null) e.link = url + '?commentId=' + first;
    entries.push(e);
  }
  return { entries, partial, more, unchecked:!ok && entries.length > 0 };
}

/* One review document for the page, from a checked walk. Reads git only.
   o = { repo, pr, base, head (a ref or commit), walk, meta:{ title, target, updatedAt, reviewedAt, approvals?, openTasks?, round?, changeLine?, author?, follow? }, gate }
   Returns { doc, hits (Map kind -> count), general (spots that are not on a changed line) }. */
export function buildReview(o) {
  const { repo, pr, base, head, walk, meta, gate } = o;
  if (!walk || typeof walk !== 'object' || !Array.isArray(walk.spots) || typeof walk.verdict !== 'string') throw new Error('walk has no verdict or no spots list');
  const url = prLinkBase() + pr, hits = new Map(), cl = (v, n) => gate.clean(str(v, n), hits), cs = (v, n) => gate.clean(sent(v, n), hits);
  let files = 0, added = 0, removed = 0;
  for (const l of git(repo, ['diff', '--numstat', '--no-renames', base, head]).split('\n')) {
    const m = /^(\d+|-)\t(\d+|-)\t/.exec(l); if (!m) continue;
    files++; added += m[1] === '-' ? 0 : +m[1]; removed += m[2] === '-' ? 0 : +m[2];
  }
  // which lines of a file, as it is in the pull request, are in the diff: added, or context within three lines of a change
  const lineKinds = new Map();
  const kindsOf = file => {
    if (lineKinds.has(file)) return lineKinds.get(file);
    const kinds = new Map();
    let text = '';
    try { text = git(repo, ['diff', '-U3', '--no-color', '--no-renames', base, head, '--', file]); } catch (e) { text = ''; }
    let n = 0, inHunk = false;
    for (const l of text.split('\n')) {
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
      if (h) { n = +h[1]; inHunk = true; continue; }
      if (!inHunk) continue;
      if (l.startsWith('+')) { kinds.set(n, 'ADDED'); n++; }
      else if (l.startsWith(' ')) { kinds.set(n, 'CONTEXT'); n++; }
      else if (l.startsWith('-') || l.startsWith('\\')) { /* the old side, or "no newline": no line on the new side */ }
      else inHunk = false;
    }
    lineKinds.set(file, kinds);
    return kinds;
  };
  // a spot's file must be a file this pull request changes, and its name must itself pass the filter. Anything else the
  // reviewer wrote there is dropped: the point is kept and goes out as a general comment.
  const changed = new Set(git(repo, ['diff', '--name-only', '--no-renames', '-z', base, head]).split('\0').filter(Boolean));
  const realFile = v => { const f = str(v, 400); return f && changed.has(f) && !gate.dirty(f).length ? f : ''; };
  const round = Number.isInteger(meta.round) && meta.round > 1 ? meta.round : 1, follow = meta.follow === true;
  const spots = walk.spots.filter(s => s && typeof s === 'object').slice(0, 9).map((s, i) => {
    const file = realFile(s.file), line = file && Number.isInteger(s.line) && s.line > 0 ? s.line : null;
    const level = oneOf(s.level, ['eyes', 'check', 'fine'], 'check');
    const kind = file && line != null ? kindsOf(file).get(line) : null;
    return {
      id:'s' + (i + 1), level, title:cl(s.title, 160), file, line,
      url:file && line != null ? url + '/diff#' + encodeURIComponent(file) + '?t=' + line : url + '/diff',
      why:cs(s.why, 700), checked:cs(s.checked, 700), sure:oneOf(s.sure, ['checked', 'likely', 'question'], 'likely'),
      comment:level === 'fine' ? '' : cl(s.comment, 2000),
      anchor:kind ? { path:file, line, lineType:kind } : null,   // not in the diff: the page posts it as a general comment
      // a follow-up may raise a point on code that did not change only when it is serious, and then it says so
      ...(follow && level !== 'fine' && s.missedEarlier === true ? { missed:true } : {}),
    };
  });
  const doc = {
    pr, project:projectKey(), repo:repository(), title:cl(meta.title, 200) || 'PR ' + pr, url:url + '/overview', target:cl(meta.target, 120),
    head:git(repo, ['rev-parse', '--short=12', head + '^{commit}']).trim(), files, added, removed,
    approvals:Number.isInteger(meta.approvals) ? meta.approvals : null, openTasks:Number.isInteger(meta.openTasks) ? meta.openTasks : null,
    verdict:oneOf(walk.verdict, ['approve', 'approve_after_fixes', 'needs_work', 'needs_you'], 'needs_you'),
    verdictLine:cs(walk.verdictLine, 300), summary:cs(walk.summary, 700),
    others:(Array.isArray(walk.others) ? walk.others : []).filter(x => x && str(x.point, 400)).slice(0, 5)
      .map(x => ({ point:cs(x.point, 400), state:oneOf(x.state, ['open', 'answered', 'fixed'], 'open'), where:cl(x.where, 200) })),
    spots, notChecked:(Array.isArray(walk.notChecked) ? walk.notChecked : []).map(t => cs(t, 400)).filter(Boolean).slice(0, 8),
    reviewedAt:str(meta.reviewedAt, 40), prUpdatedAt:str(meta.updatedAt, 40), round,
  };
  // his own threads on this pull request and what became of each: the script's list (o.yours, from sweep.mjs said) decides
  // which threads there are and what they say; the reviewers' answer (walk.yours) only adds a result, a reason and a draft
  const y = yoursOf({ list:o.yours, answer:walk.yours, url:doc.url, cs, cl });
  if (y.entries.length) doc.yours = y.entries;
  if (y.partial) doc.yoursPartial = true;
  if (y.more) doc.yoursMore = y.more;
  if (y.unchecked) doc.yoursUnchecked = true;
  if (follow) doc.follow = true;
  const author = plainName(meta.author);
  if (author) doc.author = author;   // never through the filter and never in reviewTexts: see plainName
  const changeLine = cl(meta.changeLine, 120) || cl(walk.changeLine, 120);
  if (round > 1 && changeLine) doc.changeLine = changeLine;
  if (!doc.reviewedAt || Number.isNaN(Date.parse(doc.reviewedAt))) throw new Error('meta needs a reviewedAt time');
  const n = [...hits.values()].reduce((a, b) => a + b, 0);
  if (n) doc.notChecked = doc.notChecked.concat('The privacy filter replaced ' + n + (n === 1 ? ' word' : ' words') + ' in this review. Read a drafted comment before you post it.').slice(0, 9);
  return { doc, hits, general:spots.filter(s => s.level !== 'fine' && !s.anchor).length };
}
// every text of a review document that is shown on the page (links and file paths are built from git, not from a person's words)
export function reviewTexts(doc) {
  const out = [doc.title, doc.target || '', doc.verdictLine, doc.summary, doc.changeLine || ''];
  for (const x of doc.others || []) out.push(x.point, x.where);
  for (const x of doc.yours || []) out.push(x.point, x.where, x.reason || '', x.draft || '');
  for (const s of doc.spots || []) out.push(s.title, s.file || '', s.why, s.checked, s.comment);
  return out.concat(doc.notChecked || []);
}

/* ---------- R1: what a script may read from the page, and who holds the lock ---------- */
// The lock directory of a sweep or night run: { run, ageMs }, or null when none is held. run is null when the lock
// exists but names no run yet (held, owner unknown). Reads only: never creates, touches or removes anything.
export const lockHolder = () => {
  const lock = (process.env.NS_ROOT || NS) + '/log/sweep.lock';
  let info = null; try { info = fs.statSync(lock); } catch (e) { return null; }
  let run = null; try { const r = fs.readFileSync(lock + '/run', 'utf8').trim(); if (/^run-\d{8}T\d{6}$/.test(r)) run = r; } catch (e) { /* no owner written yet */ }
  return { run, ageMs:Math.max(0, Date.now() - info.mtimeMs) };
};

// The page's own answers (db_get, db_list) are in this session's record on this Mac, as the comments step reads
// get_pr_comments: the call and its result are matched by the call's id, never by text that merely looks like one.
// Free-text collections are refused by name: no script ever gets anyone's words from them.
const FREE_TEXT = new Set(['notes', 'questions', 'chats', 'replies', 'changes']);
const ANSWER_MAX = 5e6, PAGES_MAX = 200;
// The blocks of an answer are joined with a line break. The real answer for existing documents is three blocks: the summary ends in `}` with no line
// break after it, then comes the tag, so blocks joined with nothing between them put the summary and the opening tag on one line (10 Dec 2026).
const answerText = b => (Array.isArray(b.content) ? b.content.map(x => (x && typeof x.text === 'string' ? x.text : '')).join('\n') : typeof b.content === 'string' ? b.content : '');
// the answer is a summary line, then one document a line inside a tag, then a reminder; an empty list may be one { docs:[] } line
function readAnswer(text, tool) {
  if (typeof text !== 'string' || text.length > ANSWER_MAX) return null;
  let whole = null; try { whole = JSON.parse(text); } catch (e) { whole = null; }
  if (whole && typeof whole === 'object' && typeof whole.result === 'string') { text = whole.result; try { whole = JSON.parse(text); } catch (e) { whole = null; } }
  const objs = []; let bad = false;
  if (whole && typeof whole === 'object' && !Array.isArray(whole)) objs.push(whole);
  // however the blocks were joined, a `}` that runs straight into a tag (opening or closing) gets a line break: the page escapes < and > inside a
  // document's text, so that pair cannot occur inside a document
  else for (const l of text.replace(/\}(?=<\/?untrusted-document)/g, '}\n').split(/\r?\n/)) {
    const t = l.trim(); if (t[0] !== '{') continue;   // the tag and the reminder are passed over; none of their words are used
    try { const o = JSON.parse(t); if (o && typeof o === 'object' && !Array.isArray(o)) objs.push(o); else bad = true; } catch (e) { bad = true; }
  }
  if (bad) return null;
  const isDoc = o => typeof o.id === 'string' && ('data' in o || o.tooLarge === true);
  if (tool === 'get') {
    const sum = objs.find(o => 'exists' in o);
    if (!sum) return null;
    const cursor = typeof sum.nextCursor === 'string' ? sum.nextCursor : '';
    if (sum.exists === false) return { docs:[], cursor };
    const body = objs.find(o => o !== sum);
    if (!body || cursor) return null;   // a document that comes in parts is not read
    return { docs:[{ id:null, data:body, ...(Number.isInteger(sum.version) ? { version:sum.version } : {}) }], cursor };
  }
  let docs = objs.filter(isDoc);
  const sum = objs.find(o => !isDoc(o));
  if (sum && Array.isArray(sum.docs)) { if (docs.length || !sum.docs.every(isDoc)) return null; docs = sum.docs; }
  else if (!sum && !docs.length) return null;
  if (sum && Number.isInteger(sum.count) && sum.count !== docs.length) return null;
  return { docs, cursor:sum && typeof sum.nextCursor === 'string' ? sum.nextCursor : '' };
}
// When a run id is given, the record that names it is this run's own session: only it is read. A session that never named
// the run (a VPN stop prints no id) falls back to every record changed since the start.
export function preferRunRecord(files, runId) {
  if (typeof runId !== 'string' || !/^run-\d{8}T\d{6}$/.test(runId)) return files;
  const own = files.filter(f => { try { return fs.readFileSync(f, 'utf8').includes(runId); } catch (e) { return false; } });
  return own.length ? own : files;
}
const pageName = (v, whole) => {
  const t = typeof v === 'string' ? v.trim().replace(/^\/+/, '') : '';
  return /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(t) && (whole || !t.includes('/')) ? t : null;
};
// opts: { tool:'db_get'|'db_list', path? (db_get), collection? (db_list), sinceMs, slug?, runId? (prefer that run's own record) }
// Returns { docs:[{ id, data, version? }], complete, reason?, refused? }. complete is false when no answer is on record
// since sinceMs, a page is missing, an answer is over 5 MB or does not parse, or a document came without its data.
export function readPageAnswers(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const tool = o.tool === 'db_get' ? 'get' : o.tool === 'db_list' ? 'list' : null;
  const fail = (reason, extra) => Object.assign({ docs:[], complete:false, reason }, extra || {});
  if (!tool) return fail('tool must be db_get or db_list');
  if (typeof o.sinceMs !== 'number' || !isFinite(o.sinceMs)) return fail('sinceMs must be a time in milliseconds');
  const want = tool === 'get' ? pageName(o.path, true) : pageName(o.collection, false);
  if (!want) return fail('the path or collection name is not a plain name');
  if (FREE_TEXT.has(want.split('/')[0].toLowerCase())) return fail('refused: free-text collection', { refused:true });
  const slug = typeof o.slug === 'string' && o.slug ? o.slug : pageSlug();
  const root = recordsRoot(), files = [];
  const ls = d => { try { return fs.readdirSync(d, { withFileTypes:true }); } catch (e) { return []; } };
  for (const d of ls(root)) if (d.isDirectory()) for (const f of ls(root + '/' + d.name)) {
    if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
    const full = root + '/' + d.name + '/' + f.name; let info = null; try { info = fs.statSync(full); } catch (e) { continue; }
    if (info.mtimeMs >= o.sinceMs && info.size < 400e6) files.push(full);
  }
  files.splice(0, files.length, ...preferRunRecord(files, o.runId));
  const nameRe = new RegExp('(?:^|__)db_' + tool + '$');
  let best = null;   // the newest answer to the first page, from one record
  for (const file of files) {
    const pending = new Map(), calls = [];
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch (e) { continue; }
    for (const line of text.split('\n')) {
      if (!line.includes('db_' + tool) && ![...pending.keys()].some(k => line.includes(k))) continue;
      let r = null; try { r = JSON.parse(line); } catch (e) { continue; }
      const at = Date.parse(r && r.timestamp || ''), c = r && r.message && r.message.content;
      if (!isFinite(at) || at < o.sinceMs || !Array.isArray(c)) continue;
      for (const b of c) {
        if (!b || typeof b !== 'object') continue;
        if (r.type === 'assistant' && b.type === 'tool_use' && nameRe.test(String(b.name)) && b.input && typeof b.input === 'object' && !('asLevel' in b.input) && String(b.input.slug).includes(slug)
          && pageName(tool === 'get' ? b.input.path : b.input.collection, tool === 'get') === want) pending.set(String(b.id), { at, input:b.input });
        if (r.type === 'user' && b.type === 'tool_result' && pending.has(String(b.tool_use_id)) && !b.is_error) {
          const p = pending.get(String(b.tool_use_id)); calls.push({ at:p.at, input:p.input, text:answerText(b) });
        }
      }
    }
    const cursorOf = c => (typeof c.input.cursor === 'string' ? c.input.cursor : '');
    const firsts = calls.filter(c => !cursorOf(c)).sort((a, b) => b.at - a.at);
    if (!firsts.length) continue;
    let cur = firsts[0], complete = true, reason, all = [];
    for (let n = 0; ; n++) {
      const a = readAnswer(cur.text, tool);
      if (!a) { complete = false; reason = 'an answer could not be read'; break; }
      all = all.concat(a.docs);
      if (!a.cursor) break;
      if (tool === 'get') { complete = false; reason = 'a document that comes in parts is not read'; break; }
      const next = calls.filter(c => cursorOf(c) === a.cursor && c.at >= cur.at).sort((x, y) => x.at - y.at)[0];
      if (!next || n >= PAGES_MAX) { complete = false; reason = 'a page is missing'; break; }
      cur = next;
    }
    if (!best || firsts[0].at > best.at) best = { at:firsts[0].at, all, complete, reason };
  }
  if (!best) return fail('no ' + o.tool + ' answer for ' + want + ' since the start time');
  let docs = best.all;
  if (tool === 'get') docs = docs.map(d => Object.assign({}, d, { id:want }));
  else {
    const byId = new Map(); let tooLarge = false;
    for (const d of docs) {
      if (!('data' in d)) tooLarge = true;
      byId.set(d.id, Object.assign({ id:d.id, data:'data' in d ? d.data : null }, Number.isInteger(d.version) ? { version:d.version } : {}, 'data' in d ? {} : { tooLarge:true }));
    }
    docs = [...byId.values()];
    if (tooLarge && best.complete) { best.complete = false; best.reason = 'a document came without its data: db_get it'; }
  }
  return Object.assign({ docs, complete:best.complete }, best.reason ? { reason:best.reason } : {});
}

/* ---------- pull requests that left the open list (contracts/closed-and-check.md, section 2) ---------- */
// The newest answer to list_pull_requests for one state (OPEN or MERGED; the repository named), asked after sinceMs, taken from this
// session's own record on this Mac. A call and its result are matched by the call's id, never by text that merely looks like one; the
// call's own `state` argument tells a merged list from an open one. A long answer that the app saved to a file of its own is read from
// that file, and only when the file sits under the records folder. Returns { at, rows, lastPage } or null. Used by the day counter
// (tally.mjs) and by plan (sweep.mjs), both for MERGED. Reads only.
export function findListAnswer({ sinceMs, repo, runId, state, diag }) {   // diag (optional): an object that gets `unread`, the number of answers to the call that could not be read
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v), want = String(state || '').toUpperCase();
  if (!want || typeof sinceMs !== 'number' || !isFinite(sinceMs) || typeof repo !== 'string' || !repo) return null;
  const base = recordsRoot(), files = [];
  const ls = d => { try { return fs.readdirSync(d, { withFileTypes:true }); } catch (e) { return []; } };
  for (const d of ls(base)) if (d.isDirectory()) for (const f of ls(base + '/' + d.name)) {
    if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
    const full = base + '/' + d.name + '/' + f.name; let info = null; try { info = fs.statSync(full); } catch (e) { continue; }
    if (info.mtimeMs >= sinceMs && info.size < 400e6) files.push(full);
  }
  files.splice(0, files.length, ...preferRunRecord(files, runId));
  const unwrap = v => { if (isObj(v) && typeof v.result === 'string') { try { v = JSON.parse(v.result); } catch (e) { return null; } } return Array.isArray(v) || isObj(v) ? v : null; };
  let best = null;
  for (const file of files) {
    const asked = new Map(); let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch (e) { continue; }
    for (const line of text.split('\n')) {
      if (!line.includes('list_pull_requests') && ![...asked.keys()].some(k => line.includes(k))) continue;
      let o = null; try { o = JSON.parse(line); } catch (e) { continue; }
      const at = Date.parse(o && o.timestamp || ''), c = o && o.message && o.message.content;
      if (!isFinite(at) || at < sinceMs || !Array.isArray(c)) continue;
      for (const b of c) {
        if (!isObj(b)) continue;
        if (o.type === 'assistant' && b.type === 'tool_use' && /(?:^|__)list_pull_requests$/.test(String(b.name)) && isObj(b.input) && String(b.input.state).toUpperCase() === want && String(b.input.repo_slug).toLowerCase() === repo.toLowerCase()) asked.set(String(b.id), at);
        if (o.type === 'user' && b.type === 'tool_result' && asked.has(String(b.tool_use_id)) && b.is_error && isObj(diag)) diag.unread = (diag.unread || 0) + 1;   // an error answer is not a list, and is said so
        if (o.type === 'user' && b.type === 'tool_result' && asked.has(String(b.tool_use_id)) && !b.is_error) {
          const t = Array.isArray(b.content) ? b.content.map(x => (x && typeof x.text === 'string' ? x.text : '')).join('') : typeof b.content === 'string' ? b.content : '';
          let v = null; try { v = unwrap(JSON.parse(t)); } catch (e) { v = null; }
          if (!v) {   // a long answer: the app saved it to a file of its own and left only the path
            const m = /saved to (\/[^\s"']+\.(?:txt|json))/.exec(t);
            if (m) { try { const real = fs.realpathSync(m[1]); if (real.startsWith(fs.realpathSync(base) + '/') && fs.statSync(real).size < 30e6) v = unwrap(readJsonOr(real, null)); } catch (e) { v = null; } }
          }
          const rows = Array.isArray(v) ? v : isObj(v) && Array.isArray(v.pull_requests) ? v.pull_requests : null;
          if (!rows && isObj(diag)) diag.unread = (diag.unread || 0) + 1;
          if (rows && (!best || at > best.at)) best = { at, rows, lastPage:isObj(v) && typeof v.is_last_page === 'boolean' ? v.is_last_page : null };
        }
      }
    }
  }
  return best;
}

// The marks of pull requests that were reviewed and have since left the open list: { "<pr>": { state:'merged', at? } }, kept in the tool's
// own state file next to the record of reviewed pull requests. Pure: returns a new map and changes nothing.
//   marks    the earlier marks (an entry that is not a valid mark is dropped here)
//   reviewed the record of reviewed pull requests (keys are pull request numbers)
//   open     a Set of the numbers in this run's open list: a mark for one of these is dropped, and none is added for one
//   merged   the rows of this run's merged list, or null when the run has none (kind session, or the answer is missing or unreadable):
//            then the earlier marks are carried and none is added
// A row counts only when it is in the merged list (its own `state`, when it has one, is MERGED), has a usable number, is not open, and the
// tool has a review for it. `at` is the row's `updated_on` as an ISO time (close to the merge time); left out when it cannot be read.
const MARK_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;
export const markTime = v => (typeof v === 'string' && MARK_TIME.test(v) && isFinite(Date.parse(v)) ? v : null);
const msOf = v => { const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? +v : NaN;
  if (isFinite(n)) return n < 1e11 ? n * 1000 : n;
  const t = typeof v === 'string' ? Date.parse(v) : NaN; return isFinite(t) ? t : null; };
const isoOf = v => { const ms = msOf(v); const d = ms != null ? new Date(ms) : null; return d && isFinite(d.getTime()) ? d.toISOString() : null; };
const markNumber = k => { const pr = posInt(k); return pr != null && String(pr) === String(k) ? pr : null; };
export function updateClosed({ marks, reviewed, open, merged }) {
  const has = pr => !!reviewed && typeof reviewed === 'object' && Object.hasOwn(reviewed, String(pr));
  const out = {}, src = marks && typeof marks === 'object' && !Array.isArray(marks) ? marks : {};
  for (const [k, m] of Object.entries(src)) {
    const pr = markNumber(k);
    if (pr == null || open.has(pr) || !has(pr) || !m || typeof m !== 'object' || m.state !== 'merged') continue;
    const at = markTime(m.at); out[pr] = Object.assign({ state:'merged' }, at ? { at } : {});
  }
  if (!Array.isArray(merged)) return out;
  for (const x of merged) {
    if (!x || typeof x !== 'object' || (typeof x.state === 'string' && x.state !== 'MERGED')) continue;
    const pr = posInt(x.id);
    if (pr == null || open.has(pr) || !has(pr)) continue;
    const at = isoOf(x.updated_on) || (out[pr] && out[pr].at) || null;
    out[pr] = Object.assign({ state:'merged' }, at ? { at } : {});
  }
  return out;
}
// The rows of `state/queue.closed` (contract section 2): { pr, state, at? }, newest `at` first, rows with no `at` last (equal times: the
// larger number first, so the order is the same every run), at most 300. A pull request that is in the list is never a row.
// Returns [] when there are none (the caller then leaves the field out).
export const CLOSED_MAX = 300;
export function closedRows({ marks, reviewed, inList }) {
  const rows = [];
  for (const [k, m] of Object.entries(marks && typeof marks === 'object' && !Array.isArray(marks) ? marks : {})) {
    const pr = markNumber(k);
    if (pr == null || inList.has(pr) || !reviewed || typeof reviewed !== 'object' || !Object.hasOwn(reviewed, k) || !m || typeof m !== 'object' || m.state !== 'merged') continue;
    const at = markTime(m.at); rows.push(Object.assign({ pr, state:'merged' }, at ? { at } : {}));
  }
  rows.sort((a, b) => (a.at ? 0 : 1) - (b.at ? 0 : 1) || (a.at && b.at ? Date.parse(b.at) - Date.parse(a.at) : 0) || b.pr - a.pr);
  return rows.slice(0, CLOSED_MAX);
}
