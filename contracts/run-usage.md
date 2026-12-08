# Contract: `run.json.usage` (R1)

What a run used, read from the session records by a script. Mac only: it never goes to the page by itself; the tally adds up the day's runs into `days/*.spend`.

- **Writer:** the Mac, `usage.mjs`, into the run's own `run.json`.
- **Reader:** the Mac (`tally.mjs`, `plan`).

## Shape
```
{main:{model, in, out, cacheRead, cacheWrite},
 subs:{opus|sonnet|haiku|other: {n, in, out, cacheRead, cacheWrite}},
 minutes, from:ISO, to:ISO}
```
`model` is the main thread's model name. `n` is the number of real sub-agent calls in that family.

## The window
`from` is the run's start. `to` is the run's `end`. A run with no `end` (a crash or an early stop) that has a later run folder stops at the earlier of two times: where the next run folder starts, and the last line in its own session record that names the run id, plus 120 seconds. So tokens the owner uses in the same session after the run stopped are not counted as the run's, and its minutes stay short. If no line names the run id, the window keeps the old rule (it stops where the next run folder starts); in practice no session record is found then either, so no usage is written and the next run tries again. A run with no `end` and no later run folder is counted up to now. Usage computed before a run ended is recomputed by the next night's `--prev`.

## Caps
Every count and `minutes` is a whole number, 0 or more; the brief states no upper cap here (the day document holds spend sums up to 10,000,000,000 and writes null above that, see `days.md`). `from` and `to` are ISO times. Only the four family keys in `subs`.

## Missing or malformed
Missing `usage`: the day's spend is null for that run and the next run fills it. A bad number is null, never 0. Your own Claude sessions outside deputy runs are not counted. There is no money figure.

## Example (valid)
```json
{"main":{"model":"sonnet","in":3400,"out":78000,"cacheRead":1500000,"cacheWrite":80000},"subs":{"opus":{"n":3,"in":1200,"out":199000,"cacheRead":900000,"cacheWrite":50000},"sonnet":{"n":6,"in":3400,"out":251000,"cacheRead":1500000,"cacheWrite":80000},"haiku":{"n":0,"in":0,"out":0,"cacheRead":0,"cacheWrite":0},"other":{"n":0,"in":0,"out":0,"cacheRead":0,"cacheWrite":0}},"minutes":72,"from":"2026-12-07T17:00:15.000Z","to":"2026-12-07T18:12:40.000Z"}
```

## Fixtures
`tests/mac/fixtures/run-usage.json`
