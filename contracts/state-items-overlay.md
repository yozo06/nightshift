# Contract: board overlay on `state/items`, `state/tracks`, `state/plan` (R2, not built in R1)

The Mac board writes facts beside the lists a session owns; it never edits `list`.

- **Writer:** the Mac board script (overlay: `autoAt`, `byId`, `week`, `shipped`, `unlinked`). A session owns `list` and goals, and folds the overlay.
- **Reader:** the page.

## Shape
- `state/items` adds `autoAt` (ISO) and `byId`: id (okKey) -> `{group?:"shipped", ball?:"Waits on review"|"Waits on you", timeline?:<=5 [YYYY-MM-DD, text <=160]}`.
- `state/tracks` adds `autoAt` and `byId`: id -> `{day?: int 0-366}`.
- `state/plan` merge adds `autoAt`, `week` int 1-8, `shipped` int 0-1000, `unlinked` int 0-200.

## Caps
- An id not in `list` is ignored. A bad field is dropped.
- Per night: at most 40 entries and 12 KB, otherwise nothing is written.
- A fold (by a session) past 60 entries or 20 KB removes the folded keys in the same batch.

## Missing or malformed
No `byId`: `list` only. A missing or non-integer plan field: that line is hidden. v13 ignores `byId` without harm.

## Example (valid)
```json
{"items":{"autoAt":"2026-12-08T01:00:00.000Z","byId":{"item-a":{"group":"shipped","timeline":[["2026-12-07","Merged to the release branch."]]},"item-b":{"ball":"Waits on review"}}},"tracks":{"autoAt":"2026-12-08T01:00:00.000Z","byId":{"track-a":{"day":12}}},"plan":{"autoAt":"2026-12-08T01:00:00.000Z","week":2,"shipped":14,"unlinked":3}}
```

## Fixtures
`tests/mac/fixtures/items-overlay.json` (R2)
