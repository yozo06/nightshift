#!/usr/bin/env node
// The team view, the mechanical part. It counts how pull requests flow, per person, as evidence for a feedback talk: no
// score, no ranking list, no judgement of a person. The code host's project, repository, link base and robot accounts,
// and the folder of the session records, come from config.json (tools/settings.mjs).
//
//   node team.mjs lists --merged <saved merged answer> (--run <run id> | --open <saved open answer>) [--cap 6]
//   node team.mjs acts  [--since <ISO time>]            (reads the get_pr_activities answers from the session records)
//   node team.mjs acts  --pr <n> --from <saved answer>  (one answer the app saved to a file)
//   node team.mjs build [--now <ISO time>]
//
// Where things go, and why:
//   team/store.json    what was read, by pull request: people, times, who reviewed. No comment text is kept.
//   team/team.html     the per-person page. It has colleagues' names next to numbers, so it stays on this Mac.
//   team/summary.json  totals and middle values only, no names: the one thing the hosted page may show.
// It never posts, approves or writes to Bitbucket, and it never prints a name.
import fs from 'node:fs';
import path from 'node:path';
import { NS, die, readJsonOr, writeJson, posInt, plainName } from './lib.mjs';
import { botAccounts, prLinkBase, projectKey, recordsRoot, repository } from './settings.mjs';

// NS_SWEEP_LOG, NS_TEAM_DIR and NS_TEAM_TRANSCRIPTS move the folders elsewhere: for tests only, never set in a real run
const LOG = process.env.NS_SWEEP_LOG || NS + '/log', RUNS = LOG + '/runs';
const TEAM = process.env.NS_TEAM_DIR || (process.env.NS_SWEEP_LOG ? LOG + '/team' : NS + '/team'), STORE = TEAM + '/store.json';
const records = () => process.env.NS_TEAM_TRANSCRIPTS || recordsRoot();
const DAY = 864e5, HOUR = 36e5, WINDOW = 30, MIN = 3, MIN_TEAM = 5, CAP = 6, KEEP_DAYS = 120;
const [cmd, ...argv] = process.argv.slice(2);
const opt = k => { const i = argv.indexOf('--' + k); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null; };
const say = v => console.log(JSON.stringify(v, null, 1));
const toMs = v => { const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? +v : NaN;
  if (isFinite(n)) return n < 1e11 ? n * 1000 : n;
  const t = Date.parse(String(v)); return isFinite(t) ? t : null; };
const slugOf = v => (typeof v === 'string' && /^[A-Za-z0-9._@-]{1,80}$/.test(v.trim()) ? v.trim() : '');
const isDraft = t => /^\s*[\[(]?\s*(draft|wip|do not merge|dnm)\b/i.test(String(t || ''));

// ---------- who counts ----------
// Accounts that are not people: the robot accounts named in config.json (botAccounts), matched whole (never by a bare
// prefix), plus any username he lists in team/not-people.txt. team/people.txt, when it exists, is his own list of who the team is.
const lines = f => { try { return fs.readFileSync(f, 'utf8').split('\n').map(l => l.trim().toLowerCase()).filter(l => l && !l.startsWith('#')); } catch (e) { return null; } };
const NOT = new Set(lines(TEAM + '/not-people.txt') || []), ONLY = lines(TEAM + '/people.txt');
let BOTS = null;
const bots = () => BOTS || (BOTS = new Set(botAccounts().map(x => x.toLowerCase())));
const isBot = s => { const v = String(s || '').toLowerCase(); return !v || bots().has(v) || NOT.has(v); };
// a comment a robot wrote under a person's account (an automatic review starts with a robot sign)
const isAuto = t => /^\s*\u{1F916}/u.test(String(t || ''));

// ---------- the store ----------
function loadStore() {
  let had = {};
  if (fs.existsSync(STORE)) { had = readJsonOr(STORE, null); if (!had || typeof had !== 'object') die(64, 'STOP. ' + STORE + ' is damaged. Nothing was done; a person must look at it.'); }
  const st = Object.assign({ v:1, people:{}, merged:{}, open:null, need:[], needAt:null }, had);
  for (const k of ['people', 'merged']) if (!st[k] || typeof st[k] !== 'object' || Array.isArray(st[k])) st[k] = {};
  if (!Array.isArray(st.need)) st.need = [];
  return st;
}
const save = st => { fs.mkdirSync(TEAM, { recursive:true }); writeJson(STORE, st); };
// One team step at a time: a night run and one started by hand must not write over each other. A lock older than ten
// minutes was left by a run that died, and is taken over.
function lock() {
  const f = TEAM + '/lock', mine = process.pid + ' ' + Date.now(); fs.mkdirSync(TEAM, { recursive:true });
  let age = null; try { age = Date.now() - fs.statSync(f).mtimeMs; } catch (e) { age = null; }
  if (age != null && age < 10 * 60e3) die(75, 'STOP. Another team step is running. Nothing was done.');
  if (age != null) fs.rmSync(f, { force:true });
  try { fs.writeFileSync(f, mine, { flag:'wx' }); } catch (e) { die(75, 'STOP. Another team step is running. Nothing was done.'); }
  // only the run that still holds the lock removes it: a slow run whose lock was taken over must leave the new one alone
  process.on('exit', () => { try { if (fs.readFileSync(f, 'utf8') === mine) fs.rmSync(f, { force:true }); } catch (e) { /* nothing to do */ } });
}
// The name Bitbucket shows for a username. Only a plain name is kept (letters, spaces, . ' -); anything else is dropped.
const person = (st, slug, name) => { const s = slugOf(slug); if (!s) return ''; const n = plainName(name); if (n) st.people[s] = n; else if (!(s in st.people)) st.people[s] = ''; return s; };

// ---------- reading a connector answer from a file, so nobody copies people's words by hand ----------
function readAnswer(f, what) {
  if (!f || !path.isAbsolute(f)) die(64, what + ' must be the full path of the saved answer');
  let real = null; try { real = fs.realpathSync(f); } catch (e) { die(64, what + ': no such file'); }
  const roots = [records(), RUNS, TEAM].map(r => { try { return fs.realpathSync(r) + '/'; } catch (e) { return null; } }).filter(Boolean);
  if (!roots.some(r => real.startsWith(r))) die(64, what + ' must be a file the app saved under the session records folder (the recordsRoot setting), or a file in a run folder');
  const info = fs.statSync(real);
  if (!info.isFile() || info.size > 30e6) die(64, what + ' is not a plain file under 30 MB');
  return unwrap(readJsonOr(real, null)) || die(64, what + ' does not hold a JSON answer');
}
function unwrap(v) {
  if (v && typeof v === 'object' && typeof v.result === 'string') { try { v = JSON.parse(v.result); } catch (e) { return null; } }
  return v && typeof v === 'object' ? v : null;
}
const rowsOf = (v, what) => (Array.isArray(v) ? v : Array.isArray(v.pull_requests) ? v.pull_requests : die(64, what + ' holds no list of pull requests')).filter(x => x && typeof x === 'object');
// Bitbucket's connector returns one page of 50. Was this list cut off? (the same test the sweep uses; a bare list of
  // 50 or more counts as cut off too)
const cutOff = v => (Array.isArray(v) ? v.length >= 50 : v.is_last_page === false || (v.is_last_page !== true && rowsOf(v, 'the list').length >= 50));

// ---------- lists: tonight's open list and the newest merged ones ----------
function lists() {
  bots(); projectKey(); repository(); lock();   // every setting this step needs is read here: a missing one stops before anything is written
  const st = loadStore(), now = Date.now(), cap = Math.min(60, Math.max(0, posInt(Number(opt('cap'))) ?? CAP));
  const mans = readAnswer(opt('merged'), '--merged'), mrows = rowsOf(mans, '--merged');
  let oans = null;
  if (opt('run')) {
    const id = opt('run'); if (!/^run-\d{8}T\d{6}$/.test(id)) die(64, '--run must look like run-20261205T181203');
    oans = readJsonOr(RUNS + '/' + id + '/prs.json', null); if (!oans || typeof oans !== 'object') die(64, 'that run has no list of open pull requests');
  } else oans = readAnswer(opt('open'), '--open');
  const orows = rowsOf(oans, 'the open list'), live = new Set();
  const seenName = (slug, name) => { const s = person(st, slug, name); if (s) live.add(s); return s; };
  // a reviewer's mark counts only from a person, and never from the author
  const marks = (x, status) => (Array.isArray(x.reviewers) ? x.reviewers : []).filter(r => r && typeof r === 'object' && r.status === status).map(r => slugOf(r.slug)).filter(s => s && !isBot(s) && s !== slugOf(x.author_slug));
  // The merged list gives only the newest 50. When tonight's oldest row is newer than the newest merge already stored,
  // merges in between were never seen: the record is whole only from tonight's oldest row on (st.since).
  // (a stored time later than now is a wrong clock somewhere: it must not make a gap look like an overlap)
  const stored = Object.values(st.merged).map(m => m.merged).filter(t => typeof t === 'number' && t <= now);
  const times = mrows.map(x => toMs(x.updated_on)).filter(t => t != null && t <= now), oldestRow = times.length ? Math.min(...times) : null;
  // An empty list says nothing, so what is known stays. Whether the list was cut off does not matter here: a list
  // that reaches back to the stored merges joins them, and one that does not leaves a gap.
  if (oldestRow != null) {
    if (!stored.length || oldestRow > Math.max(...stored)) st.since = oldestRow;
    else st.since = Math.min(typeof st.since === 'number' ? st.since : Math.min(...stored), oldestRow);   // the list overlaps what is stored: whole from the earlier of the two
  }
  let fresh = 0, odd = 0;
  for (const x of mrows) {
    const pr = posInt(x.id), created = toMs(x.created_on), merged = toMs(x.updated_on), slug = seenName(x.author_slug, x.author);
    if (pr == null || created == null || merged == null || !slug || (typeof x.state === 'string' && x.state !== 'MERGED')) { odd++; continue; }
    for (const r of Array.isArray(x.reviewers) ? x.reviewers : []) if (r && typeof r === 'object') seenName(r.slug, r.name);
    const was = st.merged[pr];
    if (!was) fresh++;
    // the list's last-change time is the merge time (checked on real data, 7 Dec); the activity's own merge event wins once read
    st.merged[pr] = Object.assign({ pr, acts:null }, was || {}, { title:String(x.title || '').trim().slice(0, 300), slug, target:String(x.destination_branch || '').slice(0, 100), created,
      merged:was && was.acts && was.mergedByEvent ? was.merged : merged, approvers:marks(x, 'APPROVED') });
  }
  const open = [];
  for (const x of orows) {
    const pr = posInt(x.id), slug = seenName(x.author_slug, x.author);
    if (pr == null || !slug || (typeof x.state === 'string' && x.state !== 'OPEN')) { odd++; continue; }
    for (const r of Array.isArray(x.reviewers) ? x.reviewers : []) if (r && typeof r === 'object') seenName(r.slug, r.name);
    open.push({ pr, title:String(x.title || '').trim().slice(0, 300), slug, target:String(x.destination_branch || '').slice(0, 100), created:toMs(x.created_on), updated:toMs(x.updated_on),
      approved:marks(x, 'APPROVED'), needsWork:marks(x, 'NEEDS_WORK'), draft:isDraft(x.title) });
  }
  st.open = { at:now, list:open, more:cutOff(oans) };
  for (const k of Object.keys(st.merged)) if (!(st.merged[k].merged > now - KEEP_DAYS * DAY)) delete st.merged[k];   // nothing is kept past four months
  // a name is kept only while its owner is on tonight's lists or on a stored pull request
  const used = new Set(live);
  for (const m of Object.values(st.merged)) { used.add(m.slug); for (const u of m.approvers || []) used.add(u); for (const e of m.acts && Array.isArray(m.acts.ev) ? m.acts.ev : []) if (e.u) used.add(e.u); }
  for (const s of Object.keys(st.people)) if (!used.has(s)) delete st.people[s];
  // which merged pull requests still need their activity read: the newest first, a few a night
  st.need = Object.values(st.merged).filter(m => !m.acts && m.merged > now - 2 * WINDOW * DAY).sort((a, b) => b.merged - a.merged).slice(0, cap).map(m => m.pr);
  st.needAt = now; save(st);
  say({ merged:mrows.length, newMerged:fresh, open:open.length, stored:Object.keys(st.merged).length, odd, need:st.need,
    next:st.need.length ? 'Call get_pr_activities (project ' + projectKey() + ', repo ' + repository() + ') for each number in need, then: team.mjs acts' : 'team.mjs build' });
}

// ---------- acts: what happened on a merged pull request, boiled down to who did what kind of thing, and when ----------
function digest(st, v) {
  const list = v && Array.isArray(v.activities) ? v.activities : null; if (!list) return null;
  const ev = [];
  for (const a of list) {
    if (!a || typeof a !== 'object') continue;
    const t = toMs(a.created_date), u = slugOf(a.user); if (t == null) continue;
    const kind = { OPENED:'open', MERGED:'merge', DECLINED:'decline', REOPENED:'reopen', APPROVED:'approve', REVIEWED:'needswork' }[a.action];
    if (kind) ev.push({ t, k:kind, u });
    else if (a.action === 'RESCOPED') ev.push({ t, k:'push', u, h:String(a.from_hash || '').slice(0, 12) });   // from_hash: the source branch's commit after the push
    else if (a.action === 'COMMENTED') {
      ev.push(Object.assign({ t, k:'comment', u:slugOf(a.comment_author) || u }, isAuto(a.comment_text) ? { auto:true } : {}));
      for (const r of Array.isArray(a.replies) ? a.replies : []) { const rt = r && typeof r === 'object' ? toMs(r.created_date) : null, ru = rt != null ? person(st, r.author_slug, r.author) : '';
        if (ru) ev.push(Object.assign({ t:rt, k:'comment', u:ru }, isAuto(r.text) ? { auto:true } : {})); }
    }   // UNAPPROVED (Bitbucket does it by itself on a push), UPDATED and anything new: not counted
  }
  ev.sort((a, b) => a.t - b.t);
  return { n:list.length, full:list.length < 100, ev };   // the connector returns the newest 100: with 100, the first events are missing
}
function recordFiles(sinceMs) {
  const files = [];
  (function walk(d, depth) {
    let list = []; try { list = fs.readdirSync(d, { withFileTypes:true }); } catch (e) { return; }
    for (const f of list) {
      const full = d + '/' + f.name;
      if (f.isDirectory()) { if (depth < 6 && f.name !== 'tool-results' && f.name !== 'memory') walk(full, depth + 1); continue; }
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
      let info = null; try { info = fs.statSync(full); } catch (e) { continue; }
      if (info.mtimeMs >= sinceMs && info.size < 400e6) files.push(full);
    }
  })(records(), 0);
  return files;
}
// The app records every tool answer in the session's record on this Mac (an agent's record sits in a folder beside it).
// Only a real get_pr_activities call and its own result are matched, by the call's id: never text that looks like one.
function fromRecords(want, sinceMs) {
  const best = new Map(), REPO_SLUG = repository().toLowerCase();
  for (const file of recordFiles(sinceMs)) {
    const asked = new Map();
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.includes('get_pr_activities') && ![...asked.keys()].some(k => line.includes(k))) continue;
      let o = null; try { o = JSON.parse(line); } catch (e) { continue; }
      const at = Date.parse(o && o.timestamp || ''), c = o && o.message && o.message.content;
      if (!isFinite(at) || at < sinceMs || !Array.isArray(c)) continue;
      for (const b of c) {
        if (!b || typeof b !== 'object') continue;
        if (o.type === 'assistant' && b.type === 'tool_use' && /(?:^|__)get_pr_activities$/.test(String(b.name)) && b.input && String(b.input.repo_slug).toLowerCase() === REPO_SLUG) {
          const pr = posInt(Number(b.input.pr_id)); if (pr != null && want.has(pr)) asked.set(String(b.id), pr);
        }
        if (o.type === 'user' && b.type === 'tool_result' && asked.has(String(b.tool_use_id)) && !b.is_error) {
          const pr = asked.get(String(b.tool_use_id));
          const text = Array.isArray(b.content) ? b.content.map(x => x && typeof x.text === 'string' ? x.text : '').join('') : typeof b.content === 'string' ? b.content : '';
          let v = null; try { v = unwrap(JSON.parse(text)); } catch (e) { v = null; }
          if (!v) {   // a long answer: the app saved it to a file of its own and left only that file's path here
            const m = /saved to (\/[^\s"']+\.(?:txt|json))/.exec(text);
            if (m) { try { const real = fs.realpathSync(m[1]); if (real.startsWith(fs.realpathSync(records()) + '/') && fs.statSync(real).size < 30e6) v = unwrap(readJsonOr(real, null)); } catch (e) { v = null; } }
          }
          if (v && Array.isArray(v.activities) && (!best.has(pr) || at > best.get(pr).at)) best.set(pr, { at, v });
        }
      }
    }
  }
  return best;
}
function acts() {
  lock();
  const st = loadStore();
  const take = (pr, v) => {
    const m = st.merged[pr], d = m ? digest(st, v) : null; if (!d) return false;
    m.acts = d;
    const done = d.ev.filter(e => e.k === 'merge').pop(); if (done) { m.merged = done.t; m.mergedByEvent = true; }
    return true;
  };
  if (opt('from')) {
    const pr = posInt(Number(opt('pr'))); if (pr == null || !st.merged[pr]) die(64, '--pr must be a merged pull request that lists has stored');
    const ok = take(pr, readAnswer(opt('from'), '--from')); st.need = st.need.filter(x => x !== pr); save(st);
    return say({ read:ok ? 1 : 0, missing:ok ? [] : [pr] });
  }
  const need = st.need.filter(pr => st.merged[pr] && !st.merged[pr].acts);
  const since = opt('since') ? Date.parse(opt('since')) : (st.needAt || Date.now()) - 5 * 60000;
  if (!isFinite(since)) die(64, '--since must be a time like 2026-12-07T06:00:00Z');
  const found = need.length ? fromRecords(new Set(need), since) : new Map(), missing = [];
  let read = 0;
  for (const pr of need) { if (found.has(pr) && take(pr, found.get(pr).v)) read++; else missing.push(pr); }
  st.need = missing; save(st);
  say({ read, missing, next:missing.length ? 'Not found for the numbers in missing: they are read on a later night. Go on: team.mjs build' : 'team.mjs build' });
}

// ---------- build: the numbers, the page for this Mac, and the totals for the hosted page ----------
const round1 = v => Math.round(v * 10) / 10;
function quant(vals, q) {   // the value a share q of the list is at or below (straight line between neighbours)
  const s = vals.filter(v => typeof v === 'number' && isFinite(v)).sort((a, b) => a - b); if (!s.length) return null;
  const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}
const median = vals => quant(vals, 0.5);
const middle = (vals, min) => (vals.length >= min ? { n:vals.length, mid:round1(median(vals)), lo:round1(quant(vals, 0.25)), hi:round1(quant(vals, 0.75)) } : null);
// Who an open pull request waits on. A reviewer's "needs work" puts it on the author; an approval makes it ready; a
// draft waits on nobody; anything else waits on a reviewer.
const waitsOn = o => (o.draft ? 'draft' : o.needsWork.length ? 'author' : o.approved.length ? 'ready' : 'reviewer');
// What one merged pull request's activity says. A review is an approval, a "needs work" or a comment, by a person who
// is not the author and not a robot. A round is a review followed by at least one push: authors push in bursts, so
// pushes are not counted one by one. Events after the merge (the CI robot's report) are not read. One limit: Bitbucket
// also records an update when only the target branch moved, and the first update of a pull request cannot be told
// apart from a push (later ones can, by the commit). Time between a decline and the reopen is not time open (shut).
function flow(m) {
  const a = m.acts; if (!a || !Array.isArray(a.ev)) return null;
  const isReview = e => (e.k === 'approve' || e.k === 'needswork' || (e.k === 'comment' && !e.auto)) && e.u && e.u !== m.slug && !isBot(e.u);
  let rounds = 0, pending = false, last = null, first = null, shut = 0, down = null; const firstBy = new Map();
  for (const e of a.ev) {
    if (e.t > m.merged) break;
    if (isReview(e)) { pending = true; if (first == null) first = e.t; if (!firstBy.has(e.u)) firstBy.set(e.u, e.t); }
    else if (e.k === 'push') { const moved = !!e.h && e.h !== last; if (e.h) last = e.h; if (moved && pending) { rounds++; pending = false; } }
    else if (e.k === 'decline') { if (down == null) down = e.t; }
    else if (e.k === 'reopen' && down != null) { shut += e.t - down; down = null; }
  }
  // with 100 events returned the oldest are cut off, so the first review and the count of rounds are not known
  return { full:a.full === true, rounds:a.full ? rounds : null, first:a.full ? first : null, firstBy, shut:Math.max(0, Math.min(shut, m.merged - m.created)) };
}
function build() {
  bots(); lock();
  const st = loadStore(), now = opt('now') ? Date.parse(opt('now')) : Date.now();
  if (!isFinite(now)) die(64, '--now must be a time like 2026-12-07T06:00:00Z');
  if (!st.open) die(64, 'Nothing to build from yet: run lists first.');
  const from = now - WINDOW * DAY, before = from - WINDOW * DAY, all = Object.values(st.merged).filter(m => m && posInt(m.pr) != null && typeof m.merged === 'number' && typeof m.created === 'number');
  // From when is the record of merges whole? From st.since when the merged list was ever cut off, else from the oldest
  // stored merge. Only merges from then on are counted, and the earlier period is compared only when all of it is there.
  const oldest = all.reduce((x, m) => Math.min(x, m.merged), Infinity), start = typeof st.since === 'number' ? st.since : oldest;
  const coverFrom = isFinite(start) && start > from ? start : from, hasBefore = isFinite(start) && start <= before;
  const inWin = all.filter(m => m.merged >= coverFrom && m.merged <= now), prevWin = hasBefore ? all.filter(m => m.merged > before && m.merged <= from) : [];
  const nameOf = s => st.people[s] || String(s).split(/[_@]/)[0].replace(/[._-]+/g, ' ').trim() || 'Unknown';
  const P = new Map(), of = s => { if (!P.has(s)) P.set(s, { slug:s, open:[], merged:[], prev:[], reviewed:new Set(), looks:[] }); return P.get(s); };
  // who is on the team: every person (his default), or only those on the list he gave. Robots never are.
  const member = s => !isBot(s) && (!ONLY || ONLY.includes(String(s).toLowerCase()) || ONLY.includes(nameOf(s).toLowerCase()));
  const days = ms => round1(ms / DAY);
  for (const o of st.open.list) {
    if (!member(o.slug)) continue;
    of(o.slug).open.push({ pr:o.pr, title:o.title, target:o.target, age:o.created != null ? days(now - o.created) : null, idle:o.updated != null ? days(now - o.updated) : null, waits:waitsOn(o) });
    for (const u of o.approved.concat(o.needsWork)) if (u !== o.slug && !isBot(u)) of(u).reviewed.add(o.pr);
  }
  const teamDays = [], teamRounds = [], teamFirst = [], by = { days:new Map(), rounds:new Map(), first:new Map() }, tick = (mp, u) => mp.set(u, (mp.get(u) || 0) + 1); let read = 0, noReview = 0;
  for (const m of inWin) {
    const f = flow(m), d = (m.merged - m.created - (f ? f.shut : 0)) / DAY;   // time spent declined is left out once the activity is read
    if (f && f.full) read++;
    if (member(m.slug)) {
      of(m.slug).merged.push({ pr:m.pr, title:m.title, target:m.target, days:round1(d), rounds:f ? f.rounds : null, approvals:(m.approvers || []).length, at:m.merged });
      teamDays.push(d); tick(by.days, m.slug);
      if (f && f.rounds != null) { teamRounds.push(f.rounds); tick(by.rounds, m.slug); }
      if (f && f.full) { if (f.first != null) { teamFirst.push((f.first - m.created) / HOUR); tick(by.first, m.slug); } else noReview++; }
    }
    for (const u of m.approvers || []) if (u !== m.slug && !isBot(u)) of(u).reviewed.add(m.pr);
    if (f) for (const [u, t] of f.firstBy) { of(u).reviewed.add(m.pr); if (f.full) of(u).looks.push((t - m.created) / HOUR); }
  }
  for (const m of prevWin) if (member(m.slug)) { const f = flow(m); of(m.slug).prev.push((m.merged - m.created - (f ? f.shut : 0)) / DAY); }
  // a row for everyone on the team with a pull request open now or merged in the window; with his own list, also for
  // someone on it who only reviewed
  const team = [...P.values()].filter(p => member(p.slug) && (p.open.length || p.merged.length || (ONLY && p.reviewed.size)));
  const people = team.map(p => {
    const dl = p.merged.map(x => x.days), rl = p.merged.map(x => x.rounds).filter(x => x != null);
    return { name:nameOf(p.slug), openN:p.open.length, oldest:p.open.reduce((x, o) => (o.age != null && o.age > x ? o.age : x), 0), onThem:p.open.filter(o => o.waits === 'author').length,
      mergedN:p.merged.length, days:dl.length >= MIN ? round1(median(dl)) : null, rounds:rl.length >= MIN ? round1(median(rl)) : null,
      reviewN:p.reviewed.size, look:p.looks.length >= MIN ? round1(median(p.looks)) : null,
      before:hasBefore ? { mergedN:p.prev.length, days:p.prev.length >= MIN ? round1(median(p.prev)) : null } : null,
      open:p.open.sort((a, b) => (b.age || 0) - (a.age || 0)), merged:p.merged.sort((a, b) => b.at - a.at).map(({ at, ...x }) => x) };
  }).sort((a, b) => a.name.localeCompare(b.name));   // alphabetical: never a ranking
  const range = vals => { const v = vals.filter(x => x != null); return v.length >= 4 ? { lo:round1(quant(v, 0.25)), hi:round1(quant(v, 0.75)) } : null; };
  const mid = { openN:range(people.map(p => p.openN)), mergedN:range(people.map(p => p.mergedN)), days:range(people.map(p => p.days)), rounds:range(people.map(p => p.rounds)),
    reviewN:range(people.map(p => p.reviewN)), look:range(people.map(p => p.look)) };
  const openAll = st.open.list.filter(o => member(o.slug)), w = k => openAll.filter(o => waitsOn(o) === k).length;
  // A middle value for the team needs five or more pull requests from three or more authors, none of them with more
  // than half of those pull requests: otherwise the middle and its range are one person's own times. Rounds and the
  // first review come from the activity, which is read a few pull requests a night: they are shown only once at least
  // half of the merged pull requests have been read, and the count they stand on goes with them (n).
  const spread = (authors, n) => authors.size >= 3 && Math.max(...authors.values()) * 2 <= n;
  const teamMid = (vals, authors, readN) => (spread(authors, vals.length) && (readN == null || readN * 2 >= teamDays.length) ? middle(vals, MIN_TEAM) : null);
  const listAt = new Date(st.open.at).toISOString();   // the time Bitbucket was read, not the time of this count
  const totals = { v:2, at:listAt, days:WINDOW, from:new Date(Math.floor(coverFrom / DAY) * DAY).toISOString(), people:people.length,
    open:{ n:openAll.length, author:w('author'), reviewer:w('reviewer'), ready:w('ready'), draft:w('draft'), more:st.open.more === true },
    merged:{ n:teamDays.length, authors:by.days.size, days:teamMid(teamDays, by.days) }, rounds:teamMid(teamRounds, by.rounds, teamRounds.length), first:teamMid(teamFirst, by.first, teamFirst.length + noReview),
    noReview, acts:{ read, of:inWin.length } };
  // What may leave this Mac: the totals, and only for a team of four or more whose merges come from three or more of
  // them (or that has no merge at all). Below that a total is one person's own number.
  const enough = people.length >= 4 && (teamDays.length === 0 || by.days.size >= 3);
  const summary = enough ? totals : { v:2, at:listAt, days:WINDOW, from:null, people:null, open:{}, merged:{}, rounds:null, first:null, noReview:null, acts:{} };
  const data = { at:listAt, days:WINDOW, from:new Date(coverFrom).toISOString(), listAt, short:coverFrom > from + DAY, hasBefore, min:MIN, people, mid, totals, linkBase:prLinkBase() };
  fs.mkdirSync(TEAM, { recursive:true });
  fs.writeFileSync(TEAM + '/team.html.tmp', page(data)); fs.renameSync(TEAM + '/team.html.tmp', TEAM + '/team.html');
  writeJson(TEAM + '/summary.json', summary);
  // `line` is the one line a run may repeat in its last message: the same rules as the totals that leave the Mac
  const line = enough ? 'Team: ' + people.length + ' people, ' + (totals.open.more ? 'at least ' : '') + totals.open.n + ' open, ' + totals.merged.n + ' merged' : 'Team: too few people for totals';
  say(Object.assign(enough ? { people:people.length, open:totals.open.n, merged:totals.merged.n, activityRead:read + ' of ' + inWin.length } : {}, { line, page:TEAM + '/team.html', summary:TEAM + '/summary.json' }));
}

// The page for this Mac: one file, its data inside it. Every name and title is put on the page as text, never as markup.
function page(data) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Team · Night Shift</title>
<style>
:root{color-scheme:light dark;--bg:#f6f5f1;--card:#fff;--ink:#1b1a18;--ink2:#56534c;--ink3:#8b877e;--line:#e3e0d8;--teal:#0f766e;--gold:#a16207;--risk:#b42318;--soft:#f0eee8}
@media (prefers-color-scheme:dark){:root{--bg:#131311;--card:#1c1b19;--ink:#edece8;--ink2:#b7b3aa;--ink3:#8a867d;--line:#2f2d29;--teal:#5eead4;--gold:#fbbf24;--risk:#fda29b;--soft:#232220}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
main{max-width:1080px;margin:0 auto;padding:28px 20px 60px}h1{font-size:24px;line-height:1.2;margin:0 0 4px;letter-spacing:-.01em}
.sub{color:var(--ink2);margin:0 0 4px}.quiet{color:var(--ink3);font-size:13px;margin:0}.note{background:var(--soft);border:1px solid var(--line);border-radius:12px;padding:10px 14px;margin:14px 0;font-size:13.5px;color:var(--ink2)}
.note b{color:var(--ink)}.tot{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 18px}.tot div{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px 14px;min-width:150px;flex:1}
.tot b{display:block;font-size:20px;font-variant-numeric:tabular-nums}.tot span{font-size:12.5px;color:var(--ink3)}
.wrap{background:var(--card);border:1px solid var(--line);border-radius:14px;overflow-x:auto}table{border-collapse:collapse;width:100%;min-width:760px}
th{font-size:11.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink3);text-align:left;font-weight:600;padding:10px 12px;border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top;font-variant-numeric:tabular-nums}tr:last-child>td{border-bottom:0}
tr.p{cursor:pointer}tr.p:hover td{background:var(--soft)}tr.p td:first-child{font-weight:600;white-space:nowrap}tr.p button{all:unset;cursor:pointer}tr.p button:focus-visible{outline:2px solid var(--teal);outline-offset:3px;border-radius:4px}
.s{display:block;font-size:12.5px;color:var(--ink3);font-weight:400}.warn{color:var(--gold)}tr.mid td{background:var(--soft);color:var(--ink2);font-size:13.5px}
tr.d>td{background:var(--soft);padding:6px 12px 14px}.d h3{font-size:11.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink3);margin:12px 0 4px;font-weight:600}
.d ul{list-style:none;margin:0;padding:0}.d li{padding:5px 0;border-bottom:1px dashed var(--line);display:flex;gap:10px;flex-wrap:wrap;align-items:baseline}.d li:last-child{border-bottom:0}
.d a{color:var(--teal);text-decoration:none;font-weight:600;white-space:nowrap}.d a:hover{text-decoration:underline}.d .t{flex:1;min-width:220px}.d .m{color:var(--ink2);font-size:13px}
dl{margin:18px 0 0;display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;font-size:13.5px}dt{font-weight:600}dd{margin:0;color:var(--ink2)}
</style></head><body><main>
<h1>Team</h1><p class="sub" id="sub"></p><p class="quiet" id="cover"></p>
<div class="note"><b>Evidence for a talk, not a verdict.</b> No score and no ranking: the rows are in alphabetical order. These numbers cannot see leave, on-call, incidents, design work, pairing or work in other repos. Each one is a question to ask, not an answer. This page stays on this Mac.</div>
<div class="tot" id="tot"></div><div class="wrap"><table><thead><tr><th>Person</th><th>Open now</th><th>Merged</th><th>Rounds</th><th>Reviewing</th></tr></thead><tbody id="rows"></tbody></table></div>
<dl><dt>People</dt><dd>Everyone with a pull request open now or merged in the period. With your own list (people.txt), also someone on it who only reviewed.</dd>
<dt>Open now</dt><dd>Open pull requests, the age of the oldest, and how many wait on the author (a reviewer marked "needs work"). The team rarely uses that mark, so "on a reviewer" can include pull requests that wait on the author.</dd>
<dt>Merged</dt><dd>How many merged in the period, and the middle value of open-to-merge in days. Time a pull request spent declined is left out once its activity is read.</dd>
<dt>Rounds</dt><dd>The middle number of review rounds a merged pull request needed. A round is a review, then at least one push. A first update that only brought the target branch in can count as a push: the code host does not tell the two apart.</dd>
<dt>Reviewing</dt><dd>Other people's pull requests they approved or marked. A comment counts once that pull request has merged and its activity was read. First look: the middle time from a pull request opening to their first review on it, among those they reviewed.</dd>
<dt>Too little</dt><dd>Fewer than three pull requests: no middle value is shown.</dd>
<dt>Team middle</dt><dd>The range the middle half of the team falls in.</dd></dl>
</main>
<script id="data" type="application/json">${json}</script>
<script>
(function () {
  var D = JSON.parse(document.getElementById('data').textContent), BB = D.linkBase;
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; }
  function day(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.getDate() + ' ' + d.toLocaleString('en-GB', { month:'short' }); }
  function clock(iso) { var d = new Date(iso), p = function (x) { return String(x).padStart(2, '0'); }; return isNaN(d) ? '' : day(iso) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); }
  function dd(v) { return v == null ? '' : (v >= 10 ? Math.round(v) : v) + ' d'; }
  function hh(v) { return v == null ? '' : v < 48 ? (v >= 10 ? Math.round(v) : v) + ' h' : dd(Math.round(v / 2.4) / 10); }
  function rng(r, f) { return r ? f(r.lo) + ' to ' + f(r.hi) : 'too few to say'; }
  function plain(v) { return String(v); }
  var little = 'too little';
  document.getElementById('sub').textContent = 'Last ' + D.days + ' days · refreshed ' + clock(D.at);
  document.getElementById('cover').textContent = (D.short ? 'Merges are counted from ' + day(D.from) + ' only: Bitbucket\\u2019s list gives the newest 50, so the period fills up night by night. ' : '')
    + 'Activity read in full for ' + D.totals.acts.read + ' of ' + D.totals.acts.of + ' merged pull requests; rounds and first look use only those.'
    + (D.hasBefore ? '' : ' No earlier period to compare with yet.');
  var T = D.totals, tot = document.getElementById('tot');
  function tile(big, small) { var d = el('div'); d.appendChild(el('b', null, big)); d.appendChild(el('span', null, small)); tot.appendChild(d); }
  tile(T.people, 'people'); tile((T.open.more ? 'at least ' : '') + T.open.n, 'open now: ' + T.open.reviewer + ' on a reviewer, ' + T.open.author + ' on the author, ' + T.open.ready + ' approved, ' + T.open.draft + ' draft');
  tile(T.merged.n, 'merged' + (T.merged.days ? ', middle ' + dd(T.merged.days.mid) + ' open to merge' : ''));
  tile(T.rounds ? T.rounds.mid : '-', 'rounds per pull request, in the middle' + (T.rounds ? ', from ' + T.rounds.n + ' read' : ''));
  tile(T.first ? hh(T.first.mid) : '-', 'to the first review, in the middle' + (T.noReview ? ' · ' + T.noReview + ' merged with no review' : ''));
  var rows = document.getElementById('rows');
  function cell(main, sub, warn) { var td = el('td'); td.appendChild(document.createTextNode(main)); if (sub) td.appendChild(el('span', 's' + (warn ? ' warn' : ''), sub)); return td; }
  function list(title, items, line) {
    var box = document.createDocumentFragment(); box.appendChild(el('h3', null, title + ' (' + items.length + ')'));
    var ul = el('ul'); items.forEach(function (x) { var li = el('li'), a = el('a', null, 'PR ' + x.pr); a.href = BB + encodeURIComponent(x.pr) + '/overview'; a.target = '_blank'; a.rel = 'noopener';
      li.appendChild(a); li.appendChild(el('span', 't', x.title || '')); li.appendChild(el('span', 'm', line(x))); ul.appendChild(li); });
    box.appendChild(ul); return box;
  }
  var WAIT = { author:'a reviewer marked \\u201cneeds work\\u201d: waits on the author', reviewer:'waits on a reviewer', ready:'approved: ready', draft:'draft' };
  D.people.forEach(function (p, i) {
    var tr = el('tr', 'p'), td = el('td'), b = el('button', null, p.name); b.setAttribute('aria-expanded', 'false'); td.appendChild(b); tr.appendChild(td);
    tr.appendChild(p.openN ? cell(plain(p.openN), 'oldest ' + dd(p.oldest) + (p.onThem ? ' · ' + p.onThem + ' on them' : ''), p.onThem > 0) : cell('0'));
    tr.appendChild(p.mergedN ? cell(plain(p.mergedN), (p.days != null ? dd(p.days) + ' open to merge' : little) + (p.before ? ' · before: ' + p.before.mergedN + (p.before.days != null ? ', ' + dd(p.before.days) : '') : '')) : cell('0', p.before && p.before.mergedN ? 'before: ' + p.before.mergedN : ''));
    tr.appendChild(cell(p.rounds != null ? plain(p.rounds) : '-', p.rounds == null && p.mergedN ? little : ''));
    tr.appendChild(cell(plain(p.reviewN), p.reviewN ? (p.look != null ? 'first look ' + hh(p.look) : little) : ''));
    var det = el('tr', 'd'), dc = el('td'); dc.colSpan = 5; det.hidden = true; det.appendChild(dc);
    if (p.open.length) dc.appendChild(list('Open now', p.open, function (x) { return (x.age != null ? 'open ' + dd(x.age) : '') + (x.idle != null ? ' · last change ' + dd(x.idle) + ' ago' : '') + ' · ' + (WAIT[x.waits] || '') + (x.target ? ' · into ' + x.target : ''); }));
    if (p.merged.length) dc.appendChild(list('Merged in the period', p.merged, function (x) { return 'open to merge ' + dd(x.days) + (x.rounds != null ? ' · ' + x.rounds + (x.rounds === 1 ? ' round' : ' rounds') : '') + ' · ' + x.approvals + (x.approvals === 1 ? ' approval' : ' approvals') + (x.target ? ' · into ' + x.target : ''); }));
    if (!p.open.length && !p.merged.length) dc.appendChild(el('p', 'quiet', 'Nothing to list.'));
    function flip() { det.hidden = !det.hidden; b.setAttribute('aria-expanded', String(!det.hidden)); }
    tr.addEventListener('click', flip); rows.appendChild(tr); rows.appendChild(det);
  });
  var m = el('tr', 'mid'), M = D.mid; m.appendChild(el('td', null, 'Team middle'));
  m.appendChild(el('td', null, rng(M.openN, plain))); m.appendChild(cell(rng(M.mergedN, plain), M.days ? rng(M.days, dd) + ' open to merge' : ''));
  m.appendChild(el('td', null, rng(M.rounds, plain))); m.appendChild(cell(rng(M.reviewN, plain), M.look ? 'first look ' + rng(M.look, hh) : '')); rows.appendChild(m);
})();
</script></body></html>
`;
}

try {
  ({ lists, acts, build }[cmd] || (() => die(64, 'usage: team.mjs lists|acts|build (see the top of this file)')))();
} catch (e) {
  console.error('team.mjs ' + cmd + ' failed: ' + (e && e.message ? String(e.message).split('\n')[0].slice(0, 300) : 'unknown error'));
  process.exit(1);
}
