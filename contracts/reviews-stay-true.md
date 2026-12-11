# Contract: reviews stay true (page version 15; steps 1 and 2 of the plan of 8 Dec 2026)

Three shapes change. Each has one writer. Both sides' tests load the example files named here, unchanged.
This file is the authority. If the code and this file disagree, the code is wrong; if this file is wrong, report it, do not
change it yourself.

Not part of this contract (step 3 of the plan was not chosen): no new reading of Bitbucket, no change to which pull
requests a run picks, no change to `sweep.md`, no new news kind.

---

## 1. `state/queue.list[].yourState`: the owner's own state on Bitbucket

- **Writer:** the Mac sweep, from the reviewer rows that the list of open pull requests already carries. No new read.
- **Reader:** the page (version 15). Version 14 ignores the field.

### Shape
One optional field on each queue row: `yourState`, one of

| Value | When |
|---|---|
| `"approved"` | The owner has a reviewer row with status `APPROVED` |
| `"unapproved"` | The owner has a reviewer row with status `UNAPPROVED` |
| `"needs_work"` | The owner has a reviewer row with status `NEEDS_WORK` |
| `"not_listed"` | The owner has no reviewer row, or its status is none of the three |

- Field absent means the same as `"not_listed"` (a document written before this contract).
- The owner's row is found by the reviewer row's `slug` or `name`, with the same owner list the sweep already has.
  (`isMine` in `sweep.mjs` reads `author_slug`/`author`, so it cannot be used on a reviewer row as it is.)
- The owner's own pull requests carry no `yourState`.
- The state is "as of" `state/queue.syncedAt`, which is the run's start. There is no time per row.
- It is a fixed word, not text: nothing here goes through the name filter.
- The Mac never writes into `marks/*`. Bitbucket's value is never copied into a marks document by anyone.

### What the page does with it (the one rule)
For a pull request `p`:
- `press` = the newest readable `approvedAt` over **every** `marks` document whose review is of `p` (not only the review on screen).
- `known` = the queue has a row for `p`, its `yourState` is `approved`, `unapproved` or `needs_work`, and `syncedAt` is a readable time.

| Case | Effective state |
|---|---|
| not `known` | the page's own record: approved if `press` exists, else not approved |
| `known`, and `press` is later than `syncedAt` | approved (the press is newer than the last run) |
| `known`, `yourState` `approved` | approved (also when there is no `press`: approved directly on Bitbucket) |
| `known`, `yourState` `unapproved`, a `press` exists | **withdrawn**: "No longer approved on Bitbucket" |
| `known`, `yourState` `unapproved`, no `press` | not approved (as today) |
| `known`, `yourState` `needs_work` | needs work: "You marked: needs work" |

### When an approve button is offered (added 9 Dec, after the build's own check)
An approval goes out under the owner's name, so the page offers it only on a review it does not know to be out of date.
This holds for a first approval as much as for an approval after a withdrawn one or a needs-work mark.

- Never on an earlier round (a newer review of the same pull request exists).
- Never while the queue has a row for the pull request that the page labels "Changed since" (the review was made on an
  older head). The page reuses the condition it already has for that label; it does not invent a second one.
- After `withdrawn` or `needs_work` the stricter rule of the build stays: the queue must have a row and it must be `ready`.
- The same test runs in three places: when the button is drawn, when the press is taken (here or saved for the Mac), and
  when the Mac copy is about to send a saved approval. A saved approval that fails it gets the error code `changed` and
  is not sent.
- Where no button is offered the page says why in one line and gives the link to the pull request on Bitbucket.
- A pull request with no row in the queue (not in the open list any more), or data with no queue at all, behaves as in
  version 14 for a first approval: the page cannot tell, and says nothing it does not know.

### Missing or malformed
Any other value of `yourState` is treated as `not_listed`. A queue with no readable `syncedAt` makes every row not `known`.

### Example
`tests/mac/fixtures/queue-your-state.json` (8 rows: approved, unapproved, needs_work, not_listed, absent, approved, unapproved on a row marked `redo`, unapproved).

---

## 2. `reviews/<id>.yours[]`: one entry per comment thread of the owner

- **Writer:** the Mac sweep. A script lists the owner's threads from the comments answer. The reviewer and the checker fill
  in a result, a reason and a draft for each listed thread. `buildReview` cleans and caps every text.
- **Reader:** the page (version 15 reads all fields; version 14 reads `point`, `state`, `where`, `note` only).

### Entry
| Field | Type and cap | Who sets it | Meaning |
|---|---|---|---|
| `point` | text, 400 | script | The start of the owner's own first comment in the thread |
| `where` | text, 200 | script | `path:line` of the thread's first comment, or `general` |
| `state` | `open` \| `answered` \| `fixed` | script, from `result` | For version 14: `fixed`→`fixed`, `holds`→`answered`, everything else→`open` |
| `result` | `no_reply` \| `fixed` \| `holds` \| `not_settled` | script (`no_reply`) or reviewer then checker (the other three) | What became of the thread |
| `reason` | text, 300 | reviewer then checker | One sentence: why. Not present for `no_reply` |
| `draft` | text, 600 | reviewer then checker | Only with `not_settled`: a question back, a proposal or advice, in the owner's voice |
| `sure` | `checked` \| `likely` \| `question` | checker | How sure the result is. With `question` the draft is a question |
| `thread` | positive whole number | script only | The id of the thread's first comment. Present **only** when a reply may be sent to it |
| `link` | URL, 300 | script only | The review's `url` + `?commentId=` + the first comment's id. Present whenever that id is known |

`note` is no longer written (version 14 then shows no note under a point).

### When the script sets `thread`
All of these hold, otherwise `thread` is left out (the page then offers "Copy reply" and the link, never "Post reply"):
- the thread was grouped by parent ids, not by order;
- its first comment is a top-level comment written by the owner;
- the comments answer was not cut short (fewer than 100 comments came back);
- the thread is not resolved.

The reply goes to the thread's first comment (`thread`), never to a later reply.

### `no_reply`
Set by the script alone, when no comment by someone else follows the owner's last comment in the thread. No model
decides it. When the comments answer was cut short, the script does not say `no_reply`: it leaves `result` out.

### Review-level fields
| Field | Type | Meaning |
|---|---|---|
| `yoursPartial` | `true`, or absent | The comments answer was cut short: "Could not see all threads on this pull request" |
| `yoursMore` | whole number ≥ 1, or absent | How many of the owner's threads are not listed |
| `yoursUnchecked` | `true`, or absent | The reviewers' answer did not match the script's list; entries carry the script's fields only |

### Order and cap
At most 8 entries. First the threads with a reply after the owner's last comment (newest reply first), then the rest
(newest first). The rest is counted in `yoursMore`.

### The script's list is the authority
The reviewers get the list as numbered threads, each marked as having a reply after the owner's last comment or not.
They must answer one entry per numbered thread that has such a reply, in order (wording corrected 9 Dec: a thread with
no reply is the script's alone, see `no_reply`). The script refuses the whole answer (and sets `yoursUnchecked`) when
the count differs, or a number is missing, repeated, out of range or belongs to a thread with no reply. A model's
output never supplies `thread`, `link`, `where`, `point` or `state`.

### Privacy
`point`, `where`, `reason` and `draft` go through the name filter with their caps and are listed in `reviewTexts`, so the
last check before anything leaves the Mac covers them. `link` is built by the script and is not a text. A draft never
quotes the author's words and carries no name. Reply drafts never go into `spots[]`.

### Missing or malformed (page)
- An entry with no `result`, or an unknown one, is shown by its `state` as before ("Still open", "Answered", "Fixed").
- A `draft` on an entry whose `result` is not `not_settled` is ignored.
- A `thread` that is not a positive whole number is ignored (no reply is offered).
- A `thread` that an earlier entry of the same review already carries is ignored on the later entry (added 9 Dec: one
  thread never gets two reply boxes). The Mac side never writes one thread twice; this is the page's own guard.
- A `link` that fails the page's link check is ignored.

### Examples
- `tests/mac/fixtures/review-threads.json`: the new shape (two not settled with a reply offered, one answer holds, one fixed, one no reply, one not settled without `thread`; `yoursMore` 2).
- `tests/mac/fixtures/review-threads-flags.json`: `yoursPartial` and `yoursUnchecked`, an entry with no `result`.
- `tests/mac/fixtures/review-threads-old.json`: the shape written before this contract. The page must show it as version 14 does.

---

## 3. `marks/<reviewId>.spots["re-<thread>"]`: the owner's reply to one thread

- **Writer:** the page (version 15). One record per thread.
- **Readers:** the page's Mac copy (the relay), and the Mac tally, which counts a `posted` entry with a readable `at`
  exactly like any other posted spot (see `marks-spot-at.md`; this section replaces its line "No other new key").

### Shape
The key is `re-` followed by the thread id in digits. The record:

| Field | Type and cap | Meaning |
|---|---|---|
| `mark` | `posted` \| `queued` \| `copied` \| `dropped` | As for comment spots |
| `at` | ISO time, 40 | As in `marks-spot-at.md` |
| `parent` | positive whole number | The thread id. It must equal the number in the key |
| `text` | text, 4000 | The reply exactly as pressed. Kept while queued and after posting |
| `head` | text, 40 | The review's `head` at the press |
| `edited`, `via`, `error {code, message, at}`, `commentId` | as for comment spots | optional |

### Rules
- A reply is sent only with the connector tool `reply_to_comment` (`project_key`, `repo_slug`, `pr_id`,
  `parent_comment_id`, `reply_text`). It is never sent with `add_pr_comment`.
- A queued reply is sent only from the saved `text` and `parent`, at most once per `at`, and expires like a queued comment.
- "Post reply" is offered only where the reply can really be sent (rewritten 9 Dec; the first wording left the phone open):
  - A view whose connector lists `reply_to_comment`: "Post reply" sends it.
  - A view whose connector does not list it: "Copy reply" and the link only. A queued reply it meets gets the error code
    `not_listed` and is not sent.
  - A view with no connector at all (a phone): it cannot see the Mac's connector, so it goes by one constant in the page,
    `REPLY_DECLARED`. The constant says whether this page version was published with `reply_to_comment` in its connector
    declaration. It is `false` until a version is published that way, and it is changed only together with the
    declaration. `false`: "Copy reply" and the link only. `true`: "Post reply" saves the reply for the Mac.
- "Post reply" (sending, or saving for the Mac) is offered only on the newest review of the pull request. An earlier
  round keeps "Copy reply" and the link.
- A saved reply is sent by the Mac copy only while the review it was pressed on is still the newest of its pull request
  and still lists that thread as `not_settled`. Otherwise it gets the error code `changed` and is not sent.
- "Saved for your Mac" is shown only for a queued reply that says `via: "relay"`. A queued reply without it (the example
  file has one) is shown as queued, with no promise that anything sends it.
- Replies are never part of "Post all remaining" or "Post queued comments". Each is its own press.
- A record whose `parent` does not match its key, or whose `text` is empty, is never sent.

### Example
`tests/mac/fixtures/marks-reply.json` (one posted reply, one queued reply, one posted comment, one dropped comment).

---

## Known and accepted
- Approve on one day, approve again on a later day: the day count can move that one approval to the later day.
- The state on the page updates at the next run, not at once. The page shows "Bitbucket state as of <time of `syncedAt`>".
- Un-approving from the page is not possible (the connector has no tool for it).
- A comment the owner posts directly on Bitbucket is not matched to its draft on the page.

## Known and open
Open points of this contract are kept in the project's own tracker, not in this file.
