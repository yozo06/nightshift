# Contract: `days/<YYYY-MM-DD>` (R1)

One document per IST day: the counts of what was done and spent. Raw counts only; scores and streaks are page functions.

- **Writer:** the Mac only, `tally.mjs` (`set` with `ifVersion`). A number is never replaced by null. `final` only when the day is over in IST, `missing` is empty and no run's usage may still grow (see below).
- **Reader:** the page (newest 14 days); Mac scripts read it with `readPageAnswers`.
- **Id:** the IST date, equal to `day`. An id that is not a date is ignored.

## Shape
```
{v:1, day:"YYYY-MM-DD", at:ISO, final:bool,
 missing:<=10 of "merged"|"marks"|"answers"|"claims"|"flags"|"requests"|"settings"|"runs"|"usage",
 work:{merged, sent, decided, used, shipped},
 deputy:{drafted, redo, failed, facts},
 you:{walked, presses},
 spend:{runs, stopped, minutes, mainOut,
        agents:{opus,sonnet,haiku,other}, in:{...}, out:{...}, cacheRead:{...}, cacheWrite:{...}},
 runs:<=8 [{id, kind, start, end?, ok:bool, picks, reviewed, stop?}],
 shipped:<=20 okKey ids, unlinked:int|null}
```

## Caps
- Every count of things (work, deputy, you, spend.runs, spend.stopped) is an integer 0-1,000,000 or null (a string, a negative number or a fraction is bad, not a count). Every other `spend` number (minutes, mainOut, agents, in, out, cacheRead, cacheWrite) is an integer 0-10,000,000,000 or null: a real day's cache reads pass a million and are shown as they are. A sum over that cap is written as null with `usage` in `missing`, never as a clamped number.
- `missing` at most 10, `runs` at most 8, `shipped` at most 20. The whole document is at most 4 KB.
- In R1 these are always null: `work.shipped`, `deputy.facts`, `unlinked`; and `shipped` is `[]`.

## Sources
| Field | Source |
|---|---|
| merged | merged list, author = configured author id, closed that IST day |
| sent | marks with `approvedAt` that day, plus spots posted with `at` that day |
| decided | answers with a whole-number option of -1 or more and `at` that day. Option 0, 1, ... is a listed choice; -1 is "Something else" (the owner's own words). An undone answer is a deleted document, so it is not there to count. An option below -1, a fraction or text counts nothing |
| used | marks with `finishedAt` that day and at least one spot posted or queued |
| drafted | reviews written by runs that started that day and were written |
| redo | those reviews that were follow-ups (round > 1) |
| failed | failed entries of those runs |
| walked | marks with `finishedAt` that day |
| presses | documents in answers, claims, flags, requests and settings with `at` that day (an answer only if it counts as above) |
| spend | `run.json.usage` of runs started that day. `stopped` counts runs with a stop: a `stop.json` in the run folder (written by `now.mjs end`), a VPN stop, or a run marked not ok |

`final` needs three things: the day is over in IST, `missing` is empty, and the usage of every run of the day is complete. Usage is not complete while one of its runs is the run being built (counted only up to now), and not while a run has an `end` later than its `usage.to` (counted before it finished). In that case the numbers are written as read, `usage` is NOT in `missing`, and `final` stays false; a later run counts the day again. A run with no `end` that is not the one being built counts as over (a crashed run is not waited for).

The words in `missing` mean "could not be read": the page shows each as "Could not be read: ...". `usage` is there only when a usage number could not be given: a run with no usage at all, a total over its cap (written as null), or run folders that could not be read. A source that was read is never named, even if it may still grow.

An earlier day's `work.decided` and `you.presses` never go down. Each page document keeps only its latest press, so a later change (an answer changed, a claim cleared) would otherwise take a count away from a day that is over. When a day is computed again after its IST day has ended, each of these two numbers is the larger of the new count and the stored count (the stored one only if it is a valid count). Today's own count is just recomputed, so an undo today lowers today, but only if a count runs after the undo. Known limit: an undo or clear made after a day's last count but before midnight is not taken off that day, because the next count sees a lower number and keeps the stored one. Only a record of each press would make that exact, and none is kept. Every other number takes the new count.

## Missing or malformed (page side)
Missing day: "No count for today yet." (no day at all: "No day has been counted yet."). A null or bad counter: "—" (never 0). An id that is not a date: ignored. Arrays are cut to their caps.

Settled with page version 14 (8 Dec 2026):
- The id must be exactly a date, or exactly `days/<date>`. An id that only ends in a date is ignored.
- A number over its cap, negative, not whole or not a number is shown as "—". It is never cut to the cap.
- `final` counts only when it is exactly `true`. Anything else reads "Still counting."
- The usual value is the middle value (median) of the last 7 recorded days before today. It needs 3 days that have a number; with fewer it shows "—".
- Yield is used ÷ drafted over the newest 7 recorded days up to and including today. A day dated after today is left out.

## Example (valid)
```json
{"v":1,"day":"2026-12-07","at":"2026-12-07T18:30:00.000Z","final":false,"missing":[],"work":{"merged":3,"sent":5,"decided":2,"used":4,"shipped":null},"deputy":{"drafted":6,"redo":2,"failed":0,"facts":null},"you":{"walked":5,"presses":11},"spend":{"runs":2,"stopped":0,"minutes":84,"mainOut":78000,"agents":{"opus":0,"sonnet":6,"haiku":0,"other":0},"in":{"opus":1200,"sonnet":3400,"haiku":0,"other":0},"out":{"opus":199000,"sonnet":251000,"haiku":0,"other":0},"cacheRead":{"opus":900000,"sonnet":640000,"haiku":0,"other":0},"cacheWrite":{"opus":50000,"sonnet":80000,"haiku":0,"other":0}},"runs":[{"id":"run-20261207T223015","kind":"night","start":"2026-12-07T17:00:15.000Z","end":"2026-12-07T18:12:40.000Z","ok":true,"picks":4,"reviewed":4},{"id":"run-20261207T223016","kind":"sweep","start":"2026-12-07T10:00:00.000Z","end":"2026-12-07T10:20:00.000Z","ok":true,"picks":1,"reviewed":1}],"shipped":[],"unlinked":null}
```

## Fixtures
- `tests/mac/fixtures/days-normal.json` (a normal day)
- `tests/mac/fixtures/days-nulls.json` (nulls in counts, `missing` set, a stopped run)
- `tests/mac/fixtures/days-caps.json` (every spend number at 10,000,000,000, every other count at 1,000,000, 8 runs, all 9 `missing` words, under 4 KB)
