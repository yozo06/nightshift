# Contract: Reload on each pull request (page version 16), 9 Dec 2026

**Authority.** This file is the agreement between the page and the Mac side. If code and this file disagree, the code is
wrong. The two example files in `tests/mac/fixtures/` are part of it and are frozen: `queue-asked-reload.json` (a
`state/queue` document whose `asked` holds one answer of each kind) and `requests-reload.json` (the `requests` collection
that goes with it; its last document is still waiting). **Both sides' tests load both files unchanged.**

## What the owner asked for
A Reload button on each pull request, in place of a whole sweep. A press re-reads what he did on it, its newest commit
and the replies to his comments. A follow-up review is written only if the code or the replies changed. A press on his
phone waits for his Mac.

## 1. The request: nothing new
A Reload press writes the document that "Review this one" already writes, with the same two fields and nothing else:
```
requests/pr-<n> = { pr: <n>, at: "<time of the press>" }
```
There is no `kind` field and no new collection. **A request means "make this pull request current".** What that takes is
decided on the Mac, by script, from what it finds (section 2). The page offers Reload only on a pull request that has a
review on the page; for one that has none, the existing "Review this one" stays the way to ask.
The cap (six waiting requests), pressing again (a new `at`), Cancel and Clear are unchanged and shared.

## 2. What the Mac does with a request (script decides, never a model)
| It finds | It does | Answer in `state/queue.asked` |
|---|---|---|
| Never reviewed, or the code moved | As today: a review, or a follow-up | `reviewed` (or today's `skipped` / `failed` / `held`) |
| Reviewed at its newest commit (also when only the target branch came in) | **New.** Reads its comments once (`get_pr_comments`, the call picks already use), no review agents, then decides: | |
| ... no reply to one of his threads is newer than the watermark | Nothing more | **`unchanged`** (new word) |
| ... a newer reply on one of his threads, or the comments were cut short (100 or more) | A follow-up at the same commit: the threads are checked again, there is no new code to read | `reviewed`; `held` when the run is already full |
| ... its comments could not be read | Nothing more | `failed` |
| Not open, his own, odd branch, too large | As today | as today |

- **Watermark:** per pull request, the start time of the run that last wrote a review for it (`seenAt`, kept in the Mac's
  state file next to the review's commit; an older entry without it uses the start of that run as its review id holds
  it, to the minute, and its `at` only if the id cannot be read). A reply counts as newer when its time is later than
  the watermark. A reply whose time cannot be read, or a watermark that cannot be read, counts as newer: one extra
  follow-up at most. Only times and counts are read by the script: no words of a reply are used to decide.
- **Known limit, accepted:** a reply that arrived in the few minutes between a run's start and its reading of the
  comments was already seen by that review and will cause one extra follow-up at the next Reload.
- **Lines** (one plain sentence, at most 200 characters, no pull request number):
  `unchanged`: "Nothing changed since its review: the same code, and no new reply to your comments."
  comments unreadable (`failed`): "Its comments could not be read this time. Ask again later."
- `state/queue` is rewritten whole by every run, as today: `syncedAt` is the run's start, and every row's `yourState`
  is fresh. That is the "checked at" time and his fresh approve state. **No field is added to a queue row.**
- `runs/<id>.asked` gains the number `unchanged`.
- **A place is kept.** Each reload keeps one of a run's six places until it is decided, so reviews he did not ask for
  cannot crowd it out. The place stays empty when the reload turns out `unchanged`.
- The line of a `reviewed` answer is free text written by the run. The example file's line is one such text; the page
  does not depend on its wording.
- A reload on a pull request that cannot be laid out (no code change against its target, or no common ancestor) is
  answered when the plan is made, as today (`skipped` or `failed`).
- A request is answered by the same rule as today (same `pr` and `at`, any state but `held`), so `unchanged` answers it.

## 3. A run that serves only requests (kind `session`)
`start --kind session` is a third run kind beside `night` and `sweep`. It reads the open list once, rewrites the queue
(fresh state for every row) and serves the requests waiting on the page, and only those. It picks nothing he did not ask for, whatever the Reviewer
setting is, and it leaves out the team numbers. It is what a session on his Mac runs when he says "reload". It keeps
every other rule of a run: the reach check, the lock, one write, the check of that write.

## 4. Commands: no new script and no new command name
A scheduled run stalls on any permission prompt, so nothing new may need one.
- `plan` (first pass) lists the requests that need the comments read: `reloads: [<pr>, ...]` in `plan.json` and in what
  it prints.
- Step 4 reads comments for picks **and** reloads, then `said --run <id> --pr <n>` for each (it accepts a reload).
- `plan --run <id> --settle` (the same `plan` command, second pass, only when there were reloads) decides each reload,
  lays out any same-commit follow-up, rewrites `plan.json` and prints the final arguments for the review step.
- If the settle pass was not run, `build` must not lose or invent anything: an unsettled reload whose comments were read
  and show nothing newer is `unchanged`; any other unsettled reload is `held`.

## 5. What the page shows (wording is the page side's, within these meanings)
For a pull request with a request document, next to that pull request:
| State | Meaning |
|---|---|
| waiting (no answer with the same `pr` and `at`) | Asked at a time; it waits for a run on his Mac; he can say "reload" in a session there |
| `unchanged` | Nothing changed. Checked at `state/queue.syncedAt` |
| `reviewed` | A follow-up was written; the row leads to it |
| `failed` | Could not be read; he can press Reload again |
| `held` | The run was full; the next run takes it |
| `not-open` | It is no longer open |
A page that does not know `unchanged` (version 15) drops that answer and shows the request as not answered. So the Mac
side is installed and version 16 published in one sitting.

## 6. The line that says a run was missed (page only)
The page already reads `state/now`. When it says the last run stopped (`step: "stopped"`), that run started after
`state/queue.syncedAt` and it did not write its reviews, the page says so next to the age of the reviews: when, the reason as its fixed word, and the
time of the last good run. Nothing new is written by the Mac for this in version 16; the document itself is written
once "count my day" is switched on. Until then the line does not appear, and that is correct.

## 7. Not in version 16
- "At once" with no session open on his Mac.
- The page reading the code host by itself.
- Telling him about replies he did not ask about (step 3 of "reviews stay true", which he left out).
