# Contract: pull requests that left the open list, and a check from the page (page version 17)

Written 10 Dec 2026. It adds to `contracts/reload.md`; nothing in that contract changes unless this one says so.
Two sides build from this file at the same time: the Mac side (the sweep tools and the recipe) and the page side.
If code and this contract disagree, the code is wrong.

## 1. The two faults this fixes
1. **Merged pull requests stay in "Reviewed for you".** Bitbucket's list tool returns only the first 50 open pull
   requests (newest update first) and has no way to ask for more. The sweep then writes `truncated: true`, and the page
   rule for "No longer open" only works on a complete list. So a reviewed pull request that was merged stays listed as
   if it still waited. On 10 Dec eight reviewed pull requests were stuck this way; all eight were in Bitbucket's merged
   list.
2. **Reload is not instant.** In version 16 a press only leaves a request, and the Mac answers at its next run. The
   owner wants the answer at the press.

## 2. `state/queue.closed` (written by the Mac only)
A new optional field of the `state/queue` document, next to `list` and `asked`:

```json
"closed": [ { "pr": 9101, "state": "merged", "at": "2026-12-08T10:00:00.000Z" } ]
```

- A row: `pr` (positive whole number), `state` (the Mac writes only `merged` in this version; the page also accepts
  `declined`), `at` (ISO time: the `updated_on` of that row in the merged list, which is close to the merge time;
  left out when not known).
- **Which pull requests:** only those the tool has a review for (its own record of reviewed pull requests), that are
  **not** in this run's open list, and that are in the merged list this run read **or** were marked closed by an
  earlier run (the mark is kept in the tool's own state file, next to the reviewed record).
- A pull request that is in this run's open list is never in `closed`; an earlier mark for it is dropped.
- Newest `at` first; rows with no `at` last; at most 300 rows (the oldest are dropped from the page field, not from
  the state file).
- The field is left out when there are no rows. A page older than version 17 ignores it.
- The frozen example is `tests/mac/fixtures/queue-closed.json`.

### Where the Mac learns it (no new permission prompt)
- From the **merged list answer of the same run**. The counting recipe already reads it in step 2; the plain recipe
  gains the same line in step 2. `plan` finds that saved answer in this session's own record, the way `said` finds the
  comments answer. Example of the answer's inner shape: `tests/mac/fixtures/merged-list-sample.json`.
- **No new script, no new command name, no new connector tool.** Everything fits into `prs`, `plan`, `said`, `build`,
  `done` and the calls a run already makes.
- A run that reads no merged list (kind `session`) carries the earlier marks and adds none.
- If the merged answer is missing or cannot be read, the run goes on with the earlier marks. It never stops for this.
- **Known limits, accepted (10 Dec):** the Mac marks only `merged`, and only from the newest 50 merged rows of a run. A
  reviewed pull request that was declined, or that merged and fell off those 50 while runs were missed, leaves the
  list only by a check from the page (section 4, rules 1 and 3) or by a complete open list (rule 4). `plan` prints
  what the finder found (`merged: found <n> rows | none | unreadable`); read that line on the first real run.

### Request answers
A request (a Reload or "Review this one") for a pull request that is in `closed` is answered `not-open`, also when the
open list was cut off (today a cut-off list gives `skipped`).

## 3. `checks/pr-<n>` (written by the page only)
The result of a check the page made itself, one document per pull request, overwritten by the next check:

```json
{ "pr": 9001, "at": "2026-12-10T07:35:00.000Z", "state": "open", "updatedAt": "2026-12-10T05:10:00.000Z" }
```

- `state`: `open`, `merged` or `declined`. `updatedAt`: Bitbucket's `updated_on` as an ISO time. `at`: when the page asked.
- Nothing else is stored. The Mac never reads or writes this collection.
- The frozen example of the collection is `tests/mac/fixtures/checks-sample.json`.

## 4. When the page treats a pull request as closed
In this order, for a pull request number `p`:
1. `state/queue.list` holds `p`: it is **open**, and nothing below applies (the open list wins). One exception
   (10 Dec, after the second check): `checks/pr-<p>` says `merged` or `declined` **and** its `at` is not earlier than
   the list's `syncedAt`. Both times must be readable: a list with no `syncedAt`, or a check whose `at` is missing or
   cannot be read, changes nothing (the list wins). The list is older than what Bitbucket just told the page, so the check's word counts and the
   review leaves the list at the press. A later run writes a newer list, which wins again (a pull request that was
   reopened comes back that way). `syncedAt` is the run's start time, so a run that was already under way when he
   pressed cannot bring a merged pull request back.
2. `state/queue.closed` has a row for `p`: closed, with the word **Merged** or **Declined**.
3. `checks/pr-<p>` has `state` `merged` or `declined`: closed, with that word.
4. Otherwise the version 16 rule: a complete list (`truncated` false, at least one row) that does not hold `p` means
   **No longer open**.

A closed pull request's newest review leaves "Reviewed for you" and waits in the fold of earlier reviews, with its
word, exactly as "No longer open" does today. It no longer counts as waiting anywhere on the page. Nothing is deleted.

## 5. The check from the page
**When it runs:** only on the owner's own press of Reload, never on load, never on a timer, never twice at once for one
pull request, never retried by itself. The app allows a page to call a connector tool only right after he acts.

**When it can run:** the view has the Bitbucket connector (`PO.can === 'on'`) **and** the connector's tool list holds
`get_pull_request` (set `PO.canRead` where `PO.canApprove` is set today). In every other view (a phone, a browser tab,
a page whose declaration does not list the tool) Reload does what version 16 does: it leaves a request for the Mac.
So one page works before and after the declaration gains the tool.

**The call:** `PO.mcp.callTool('host:bitbucket', 'get_pull_request', { project_key, repo_slug, pr_id })`, the input
built by the helper the approve press already uses.

**Reading the answer:** `tests/mac/fixtures/pr-answer-sample.json` holds the two shapes to accept: the fields directly,
or one field `result` holding the same fields as JSON text. The page looks for the answer in `payload` first and in the
value itself second. It takes exactly two things: `state` (`OPEN`, `MERGED`, `DECLINED`, any letter case) and
`updated_on` (a number of milliseconds). **Everything else in the answer is other people's names and text: it is never
drawn, stored, logged or kept in a variable that outlives the function.** An answer with no usable `state` counts as a
failed check.

**What follows:**

| Answer | The page does | Words under the pull request |
|---|---|---|
| `merged` / `declined` | writes `checks/pr-<n>`; the review leaves the list (section 4) | "Merged on Bitbucket." / "Declined on Bitbucket." (as a short message; the row is gone) |
| `open`, `updated_on` not after the review's `prUpdatedAt` | writes `checks/pr-<n>` | "Checked HH:MM. Nothing changed on Bitbucket since this review." |
| `open`, `updated_on` after the review's `prUpdatedAt`, or the review has no `prUpdatedAt` | writes `checks/pr-<n>`, then leaves the version 16 request (`requests/pr-<n> = { pr, at }`) | "Checked HH:MM. It changed on Bitbucket after this review. Your Mac writes the follow-up on its next run." |
| the call fails, or the answer cannot be read | leaves the version 16 request | "Bitbucket could not be read from here. Your Mac takes it on its next run." |
| the view cannot check (phone, browser, tool not listed) | leaves the version 16 request | "Asked at HH:MM. This view cannot reach Bitbucket, so your Mac takes it on its next run." |

- While the call is out the control reads "Checking…" and does not take a second press.
- When six requests already wait, the request is not left and the page says so (the version 16 message); the check
  itself and its `checks` document still happen.
- Once the Mac has answered the request (`state/queue.asked`, same `pr` and `at`), the version 16 words for that answer
  replace the line above ("Nothing changed.", "Follow-up written." and so on).
- The words "say “reload” in a session there" are removed everywhere.

## 6. Not in this version
- A fresh review at the moment of the press. Writing a review takes minutes of work on the Mac in any design; version 17
  asks for it without the owner typing anything, and the next run writes it.
- The owner's own approval read from the check (the page keeps its version 15 rules for that).
- A news line for a merge.
