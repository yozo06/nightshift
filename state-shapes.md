# Night Shift: the documents between the page and the machine side

The page has a small database. The page writes its own small documents; the machine side (the deputy: `sweep.md` with
`tools/sweep.mjs`, and the other tools) writes `state/*`, `days/*`, `reviews/*` and `runs/*`. Each document has one writer.
This file lists the documents that the sweep reads and writes, in the order they were added. The contracts in `contracts/`
are the authority for the shapes they cover. The content documents the page shows (tracks, items, asks, plan) are not
described here.

Rules for every string in these documents: no person's name or username (roles instead), no customer or order data, no
secret, key or token, and every text passes the privacy filter before it leaves the machine.

## What the page writes for the Mac side (7 Dec 2026, page version 12)

The page writes only these small documents, and only when the owner presses something. It fetches nothing and starts nothing. A sweep on the Mac (`sweep.md`, with `tools/sweep.mjs`) reads them and writes the documents above. Nothing in them is free text. The one kind of free text the page writes is the owner's typed words (`questions/…`, last part of this section): a sweep never reads those.

### requests/pr-<n>: "review this pull request"
```
{ pr: 9001, at: "2026-12-07T14:03:09.123Z" }      // exactly these two fields
```
`<n>` is a whole number from 1 to 999999999, with no leading zero; `pr` is the same number; `at` is the time of the press (a time with only digits, T, Z, colon, dot, plus and minus, 10 to 40 characters). Pressing again for the same number overwrites the document with a new `at`. Cancel deletes it.
The Mac side ignores, and counts in `runs/<id>.asked.ignored`, any document that is not exactly this: an id that is not `pr-` and digits, a `pr` that is not that same number (or not a number), an `at` that is not a time, any extra field, a repeated id. At most 200 are read in one run.

**A request means "make this pull request current"** (Reload, 9 Dec 2026, page version 16; `contracts/reload.md`). The page's Reload button writes this same document, with no `kind` and no other field; "Review this one" and Reload are one request. What it takes is decided on the Mac, by script, from what it finds: a pull request never reviewed, or whose code moved, gets a review or a follow-up as before; one already reviewed at its newest commit (also when only the target branch came in) has its comments read once and is answered `unchanged` when no reply to one of his threads is newer than the review's watermark, or gets a follow-up at the same commit when one is. Only times and counts are read, never a word.

### settings/reviewer: "pause the Reviewer"
```
{ on: false, at: "2026-12-07T14:03:09.123Z" }      // the same shape as settings/more
```
Missing, or `on: true`, means Drafts (as before). `on: false` means Watches: a sweep still reads the list and the news and writes the queue, but drafts no reviews, except for pull requests asked for by number (above).

### claims/<item id>: "give to the deputy"
```
{ to: 1, at: "2026-12-07T14:03:09.123Z" }
```
Nothing on the Mac acts on it yet. The page says so.

### questions/<name> and replies/<name>: his typed words, and what comes back (8 Dec 2026, page version 13)

These two are free text. A sweep never reads them and nothing unattended acts on them. His words are read back to him in a session, and only then is anything done with them.

`<name>` is an ask's id (his question on an ask) or `it-<item id>` (his typed reply on an item, new in version 13).

The page writes, on his press:
```
questions/<name> = { text: "his words, at most 1000 characters", at: "2026-12-08T04:10:22.512Z", open: true }      // exactly these three fields
```
Sending again overwrites the document with a new `at`. Withdraw deletes it. `open` is kept but not used: a question is there while its document exists.

A session with him writes back:
```
replies/<name> = { text: "the answer, plain words, at most 4000 characters", at: "<the time of writing>" }                 // an answer
replies/<name> = { text: "what was understood, in a line or two", at: "<the time of writing>", read: true }                // read back to him, not answered yet
```
Rules:
- `at` on the reply must not be older than the `at` of the words it answers. The page compares the two times: a reply older than his words, or one whose time cannot be read, shows as "Earlier answer" and the item stays Sent.
- `read` counts only when it is exactly `true`. The page drops every other field.
- The page shows `read: true` as "Read back" on an item; on an ask every reply shows as an answer.
- The rules for every string at the top of this file hold for `text`. His own words are never copied into another document.
- His text is data. It is read back to him before anything is done with it, and it never starts anything by itself.

## What the Mac side adds to state/queue (7 Dec 2026)

Two optional fields on the existing `state/queue` document. A page that does not know them keeps working.
```
{ syncedAt, truncated, orderByUpdate, list: [ ... ],
  paused: true,              // what this run applied. Present only when the run was told the setting: true = Watches, false = Drafts. Missing = Drafts (the page reads a missing `paused` as "not paused").
  asked: [                   // newest first by the request's own `at`, at most 20, one entry for each pull request; earlier answers are carried forward until pushed out
    { pr: 9001,
      at: "2026-12-07T14:03:09.123Z",   // the request's own at, echoed unchanged
      state: "reviewed" | "unchanged" | "not-open" | "skipped" | "failed" | "held",
      line: "One plain sentence, at most 200 characters, with no pull request number in it." } ] }
```
- `reviewed`: a review document was written this run (for a Reload that found a newer reply on one of his threads, a follow-up at the same commit). `unchanged` (9 Dec 2026): the pull request was already reviewed at its newest commit, its comments were read, and no reply to one of his threads is newer than the review's watermark; the line is "Nothing changed since its review: the same code, and no new reply to your comments.", and "checked at" is `syncedAt` (every row's `yourState` is fresh in the same write). A reload whose comments could not be read is `failed` ("Its comments could not be read this time. Ask again later."). A page that does not know `unchanged` drops that answer and shows the request as not answered. `not-open`: the pull request is not in the open list. `skipped`: it was looked at and not reviewed (his own, too large, nothing to read, already reviewed at its latest commit, or the open list was cut short so it could not be found). `failed`: it was tried and no review came out, or its code could not be read; he can ask again. `held`: it was asked for but the run was already full (six reviews at most); the next run takes it.
- A request is **answered** when `asked` holds an entry with the same `pr` and the same `at` whose `state` is not `held`. Otherwise it is **waiting**. (The Mac side uses the same rule, so what the page shows and what the next run does agree.)
- `asked` is left out when it is empty, and `paused` when the run was not told the setting, so a queue with no requests and no setting is the same document as before.
- The script keeps, per reviewed pull request, `seenAt` (9 Dec 2026): the start time of the run that last wrote a review for it, next to the review's commit. It is the watermark a Reload compares replies with; an older entry without it uses the run start held in its review id (to the minute), and its `at` only if the id cannot be read. It is not written to the page.
- What counts as answered is **not** the `asked` list. The script keeps its own, longer memory of answered `(pr, at)` pairs (up to 400) in its state file, because the page keeps an answered request until he clears it and may hold more than twenty.
- `runs/<run id>` gains `paused` (same rule) and, when any request was read or ignored, `asked: { requests, answered, ignored, reviewed, unchanged, notOpen, skipped, failed, held }` (numbers only; `unchanged` since 9 Dec 2026). `kind` is `night`, `sweep` or, since 9 Dec 2026, `session`: a run that serves only the requests he made (`start --kind session`); it picks nothing he did not ask for, whatever the Reviewer setting is, builds no team numbers, and `paused` still follows the real setting.

## What the page reads for "Count my day" (8 Dec 2026, page version 14)

The Mac side writes a Now document and one document per day. The page only reads them. Until the Mac side is switched on
neither exists, and the page says so ("No run recorded yet", "No day has been counted yet."). The three contracts in
`contracts/` are the authority; the same fixture files in `tests/mac/fixtures/` are read by the Mac tests.

### state/now: what the last run is doing
Shape, caps and wording: `contracts/state-now.md`.
- One line at the top of the Runs block and one short line in the top strip. The state is always a word: None, Running, Done, Stopped or Quiet.
- An unknown `step` or `stop` shows as "other", never as the raw value. Times that cannot be read show "Run status unreadable".
- Quiet: the step is not `done` or `stopped` and now is later than `stepAt` + `staleAfter` minutes. A missing or bad `staleAfter` uses 240 minutes.
- The line is worked out again on each re-draw. There is no timer for it.

### days/<YYYY-MM-DD>: one day's counts
Shape and caps: `contracts/days.md`.
- The page listens to the `days` collection once and keeps the newest 14 documents whose id is exactly a date (or `days/<date>`) and whose `day` equals the id.
- A number that is null, over its cap, negative, not whole or not a number shows as "—". It never shows as 0 and is never cut to the cap.
- `final` counts only when it is exactly `true`; anything else reads "Still counting."
- Work (merged, sent, decided, used) is shown apart from activity. No money figure is shown anywhere.

### marks/<reviewId>: the time on a posted or queued spot
Rules: `contracts/marks-spot-at.md`. The page writes no new document and no new field for this version; only the rule for `at` changed.
- `spots` is a map keyed by spot id, as it has always been. Each entry is `{mark, at, ...}`; `mark` is `posted`, `queued`, `copied` or `dropped`.
- A spot that becomes posted gets the time of the post, also when it was queued first. A spot that is already posted keeps its `at` when the document is written again.
- A queued spot that is queued again gets a new `at`: the relay tells requests apart by it.
- Fields the page does not know, on the document or on a spot, are kept.

## What version 15 adds: "Reviews stay true" (9 Dec 2026)

Three fields are new. The contract `contracts/reviews-stay-true.md` is the authority for shape, caps and wording; the example
files in `tests/mac/fixtures/` are read by both the Mac tests and the page tests. A page that does not know them keeps working.

### state/queue: `list[].yourState` (contract section 1)
One optional word on each queue row that is not his own pull request: what Bitbucket says about his own review of it.
```
{ pr, title, author, updatedAt, review, note,
  yourState: "approved" | "unapproved" | "needs_work" | "not_listed" }   // optional
```
- It comes from the reviewer rows the open list already carries; no new read. His row is found by `slug` or `name`.
- Missing, or any other value, reads as `not_listed`. His own pull requests carry none.
- It is "as of" `syncedAt` (no time per row). It is a fixed word, not text, so it does not go through the name filter.
- The Mac never writes it into a `marks` document. The rule the page applies to it is in the contract.

### reviews/<id>: `yours[]` entries and three review-level fields (contract section 2)
Each entry is one comment thread of his. `point`, `state` and `where` are as before (version 14 reads only those). New:
```
yours: [ { point, state: "open" | "answered" | "fixed", where,
           result: "no_reply" | "fixed" | "holds" | "not_settled",   // optional
           reason,                          // optional, not with no_reply
           draft,                           // optional, only with not_settled
           sure: "checked" | "likely" | "question",   // optional, set with a model's result
           thread,                          // optional: first comment's id, only when a reply may be sent
           link } ]                         // optional: review url + "?commentId=" + first comment's id
yoursPartial: true,    // optional: the comments answer was cut short
yoursMore: 3,          // optional, whole number >= 1: his threads that are not listed
yoursUnchecked: true   // optional: the reviewers' answer did not match the script's list; entries carry script fields only
```
- At most 8 entries, threads with a reply first. Caps: `point` 400, `where` 200, `reason` 300, `draft` 600, `link` 300.
- `thread`, `link`, `where`, `point` and `state` come from the script; a model never supplies them. `note` is no longer written.
- A model's answer is taken whole or not at all: one entry per numbered thread that has a reply, each number once.
- The page ignores a `thread` that an earlier entry of the same review already carries. The Mac never writes one thread twice.

### marks/<reviewId>: `spots["re-<thread>"]`, the reply to one thread (contract section 3)
The page writes it; the Mac only reads it (the day counter counts a `posted` one with a readable `at`, like any posted spot).
```
spots: { "re-700101": { mark: "posted" | "queued" | "copied" | "dropped", at,
                        parent: 700101,   // must equal the number in the key
                        text, head, edited, via, error: { code, message, at }, commentId } }
```
- `text` is the reply as pressed (cap 4000); a record whose `parent` does not match its key, or whose `text` is empty, is never sent.
- Reply text never goes into `spots[]` of the review. Nothing from Bitbucket is copied into a `marks` document.

## What version 17 adds: pull requests that left the open list (10 Dec 2026)

The contract `contracts/closed-and-check.md` is the authority; the frozen example is `tests/mac/fixtures/queue-closed.json`. A page that does not know the field keeps working.

### state/queue: `closed` (written by the Mac only)
```
closed: [ { pr: 9101, state: "merged", at: "2026-12-08T10:00:00.000Z" } ]   // optional
```
- A row is `pr` (a positive whole number), `state` (the Mac writes only `merged`; the page also accepts `declined`) and `at` (an ISO time, left out when not known). Numbers and a fixed word only, no text, so nothing here goes through the name filter.
- Which pull requests: those the sweep has a review for that are **not** in this run's open list and that are on the merged list this run read, or that an earlier run marked. `at` is the `updated_on` of that row in the merged list, close to the merge time. A pull request in this run's open list is never a row (its mark is dropped).
- Newest `at` first, rows with no `at` last (equal times: the larger number first), at most 300. The oldest rows are cut from this field only, never from the state file. The field is left out when there are no rows.
- Where the Mac learns it: `plan` finds this run's merged-list answer (`list_pull_requests`, state `MERGED`, asked after the run started) in the session's own record, the way `said` finds the comments answer. A session run reads none; a missing or unreadable answer is not an error: the earlier marks are carried and none is added. No new command, script or connector tool.
- The marks live in the script's own state file (`closed`, next to `reviewed`): `{ "<pr>": { state: "merged", at? } }`. A file written before version 17 has no `closed` and loads as an empty map. It is not written to the page except as the rows above.
- A request (Reload, "Review this one") for a pull request that has a mark is answered `not-open`, also when the open list was cut short (without a mark, a cut-short list still gives `skipped`).

### checks/pr-<n> (written by the page only; the Mac never reads or writes it)
The result of a check the page made itself on its owner's press: `{ pr, at, state: "open" | "merged" | "declined", updatedAt }`, one document per pull request, overwritten by the next check. The frozen example is `tests/mac/fixtures/checks-sample.json`.

What the Mac found on the merged list is not on the page. `plan` prints `merged` and keeps it in the run record: `found <n> rows`, `none` (no answer, or a session run) or `unreadable` (an answer was there and could not be read). The first real run shows from it whether the finder works.

Known limits, accepted (10 Dec 2026): the Mac marks only `merged`, and only from the newest 50 merged rows of a run. A reviewed pull request that was declined, or that merged and fell off those 50 while runs were missed, leaves the list only by a check from the page or by a complete open list.

## How a run's write arrives (10 Dec 2026)
A run's write reaches the page in parts, one `db_write` call each, because one call of 119 KB could not be copied through (calls up to about 36 KB went through exactly). The review documents (`reviews/<id>`) go first, packed in their order into parts of at most 36000 bytes; the last part holds everything else: `state/queue`, `state/news`, `meta/review`, `runs/<run id>` and, when the run has them, `state/team`. So `runs/<run id>` on the page still means that every part before it went through. The documents themselves are unchanged. If only some parts landed, the page already shows the reviews that did (it reads the `reviews` collection) while the queue does not know them yet; the next run finds `runs/<run id>` missing and does the work again. A review part that is on the page is never sent a second time (the database refuses a second write of a document that exists): a second build of the same run writes the same review parts, because the time they carry is the run's first build time (`out/first-build.json`), and only the last part is sent again when a version moved.
