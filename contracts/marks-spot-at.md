# Contract: `at` on posted spots in `marks/<reviewId>` (R1)

Each spot of a review that is posted or queued carries `at`, so the tally can count `sent` by day.

- **Writer:** the page (v14), `saveMarks`, at the moment a spot becomes posted or queued. Unknown fields are kept.
- **Reader:** the Mac tally, through `readPageAnswers({tool:'db_list', collection:'marks', sinceMs})`.

## Shape
`spots` is an object keyed by spot id, as the page has always written it (version 13 and before). Each posted or queued entry is
`{mark, at: ISO, ...}`, where `mark` is `"posted"`, `"queued"`, `"copied"` or `"dropped"`. The tally counts the entries with
`mark === "posted"` and a readable `at`. `spots` is never a list.

`at` is the time of the press that put the spot into its present state:
- a spot that becomes posted gets the time of the post (a spot that was queued first gets the time of the post, not of the request);
- a spot that is already posted keeps its `at` when the document is written again;
- a queued spot that is queued again (a retry) gets a new `at` (the relay tells requests apart by it);
- a spot that was only copied or dropped gets the time of the press that posts or queues it.

## Caps
`at` is one ISO string of at most 40 characters. No other new key.

## Missing or malformed
A spot with no `at`, or an `at` that is not a time, is not counted in `sent`. The tally never invents one. Posted spots count from the day v14 went live.

## Example (valid)
```json
{"finishedAt":"2026-12-07T11:00:00.000Z","spots":{"s1":{"mark":"posted","at":"2026-12-07T11:05:00.000Z"},"s2":{"mark":"queued","at":"2026-12-07T11:06:00.000Z"},"s3":{"mark":"posted"}}}
```
(`s1` counts for 7 Dec; `s2` is queued, not posted: not counted; `s3` has no `at`: not counted.)

## Fixtures
`tests/mac/fixtures/marks-spot-at.json`
