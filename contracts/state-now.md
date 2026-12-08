# Contract: `state/now` (R1)

What the last run is doing. One document, replaced by each write of a run.

- **Writer:** the Mac only, from a script-built ops file (`now.mjs`, `tally.mjs`), copied by the model unchanged, with `ifVersion`.
- **Reader:** the page; Mac scripts read it with `readPageAnswers({tool:'db_get', path:'state/now', sinceMs})`.
- **Never written** by a run that does not hold the lock (`lockHolder().run` must equal the run id). Never written after a lock STOP.

## Shape
```
{v:1, run:"run-YYYYMMDDTHHMMSS", kind:"night"|"sweep"|"session", start:ISO,
 step:"review"|"done"|"stopped", stepAt:ISO, staleAfter:int 1-240 (minutes),
 picks:int 0-12, held:int 0-50,
 stop?:"vpn"|"budget"|"paused"|"filter"|"refused"|"error", end?:ISO,
 writes?:{reviews?:"ok"|"refused"|"differs"|"none", board?:same}}
```

A run that ended early (`now.mjs end`) writes `stop` and `end` together, and also `writes` when the check on its reviews write has an answer (for example `stop:"error"` with `writes:{reviews:"ok"}`: the reviews went out and only the day count failed). All three keys may be present together. The same reason is kept in the run folder (`stop.json`) so the day record shows the run as stopped.

## Caps
`staleAfter` 1-240. `picks` 0-12. `held` 0-50. Times are ISO 8601. No other keys.

## Missing or malformed (page side)
| Case | The page shows |
|---|---|
| document missing | "No run recorded yet" |
| bad times | "Run status unreadable" |
| unknown `step` or `stop` | "other" |
| step not `done` or `stopped`, and now > `stepAt` + `staleAfter` | "Quiet for N min: may be stuck" |
| `staleAfter` missing or not 1-240 | the quiet rule uses 240 minutes (a run with a bad limit can still be shown as stuck) |
| `start` older than 26 h | "No run in 26 hours" |

The quiet rule is checked before the 26-hour rule (page version 14, 8 Dec 2026).

## Example (valid)
```json
{"v":1,"run":"run-20261207T223015","kind":"night","start":"2026-12-07T17:00:15.000Z","step":"review","stepAt":"2026-12-07T17:01:02.000Z","staleAfter":90,"picks":4,"held":1}
```

## Fixtures (shared by the page and Mac tests)
- `tests/mac/fixtures/now-normal.json` (the example above)
- `tests/mac/fixtures/now-done.json` (finished, with `end` and `writes`)
- `tests/mac/fixtures/now-stopped.json` (VPN stop, no picks)
- `tests/mac/fixtures/now-caps.json` (every cap at its limit)
