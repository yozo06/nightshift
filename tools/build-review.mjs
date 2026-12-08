#!/usr/bin/env node
// Builds one review document for the Night Shift page from a checked walk, by hand (the sweep does the same through
// sweep.mjs). It reads git only: no network, no writes outside --out. Names, addresses, links, long numbers and anything
// shaped like a secret are replaced by the privacy filter in lib.mjs; the count of what was replaced is printed.
//
//   node build-review.mjs --repo <clone> --pr <n> --base <sha> --head refs/remotes/review/pr-<n> \
//        --walk walk.json --meta meta.json --names names.json --out review.json
//
// walk.json: the checker's answer { verdict, verdictLine, summary, others[], spots[], notChecked[] }
// meta.json: { title, target, updatedAt, reviewedAt, approvals?, openTasks?, round?, changeLine? }
// names.json: [ "Display Name", "user.slug", ... ] of the people on the pull request, and the owner
import { buildReview, makeGate, loadNames, readJson, writeJson, die, reviewTexts } from './lib.mjs';

const arg = k => { const i = process.argv.indexOf('--' + k); return i > 1 ? process.argv[i + 1] : null; };
const need = k => arg(k) || die(64, 'missing --' + k);
const repo = need('repo'), pr = Number(need('pr')), base = need('base'), head = need('head'), out = need('out');
if (!Number.isInteger(pr) || pr < 1) die(64, '--pr must be a whole number');
if (!/^[0-9a-f]{7,40}$/.test(base)) die(64, '--base must be a commit id');
if (head !== 'refs/remotes/review/pr-' + pr) die(64, '--head must be refs/remotes/review/pr-' + pr);
const gate = makeGate(loadNames(need('names')));
let b;
try { b = buildReview({ repo, pr, base, head, walk:readJson(need('walk')), meta:readJson(need('meta')), gate }); }
catch (e) { die(64, 'not built: ' + String(e && e.message || e).split('\n')[0]); }
const left = [...new Set(reviewTexts(b.doc).flatMap(t => gate.dirty(t)))];
if (left.length) die(2, 'NOT WRITTEN. The privacy filter still finds: ' + left.join(', '));
writeJson(out, b.doc);
const lv = l => b.doc.spots.filter(s => s.level === l).length;
console.log(JSON.stringify({ ok:true, out, head:b.doc.head, files:b.doc.files, added:b.doc.added, removed:b.doc.removed, spots:b.doc.spots.length,
  eyes:lv('eyes'), check:lv('check'), general:b.general, replaced:Object.fromEntries(b.hits) }));
