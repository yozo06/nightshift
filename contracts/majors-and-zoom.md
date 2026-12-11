# Contract: main tracks, and a zoom into each (page version 18)

Written 10 Dec 2026. The owner chose this on 8 Dec: a few major tracks first, the others one press deeper, in the same look as
today. The island held more than twenty buildings and was too crowded to read.
If code and this contract disagree, the code is wrong.

## 1. Data (the page only reads it)
The `state/tracks` document gains one optional list, and each track one optional field:

```json
{ "majors": [ { "id": "product", "name": "Product work" } ],
  "list":   [ { "id": "one", "name": "Track one", "major": "product", "...": "the fields a track has today" } ] }
```

- `majors`: at most 8 rows, drawn in this order. `id`: 1 to 24 lowercase letters, digits or hyphens. `name`: plain text,
  1 to 40 characters. A row with a bad shape or a repeated id is dropped; the rest stay.
- A track's `major` names a row of `majors`. A track that has a `parent` and no `major` of its own takes its parent's.
- A track whose `major` is missing or names no listed major belongs to **Not sorted**. Not sorted is drawn as one more
  major, last, and only when at least one track is in it.
- **No `majors` list, or an empty one: the page draws exactly what it draws today.** Nothing in this version may
  change that view.
- The frozen example is `tests/mac/fixtures/tracks-majors.json` (five majors, fifteen made-up tracks: three forks of
  one track, one fork with no `major` of its own, one track with no `major`, one naming a major that does not exist).

## 2. The top view
- The island draws **one building for each major** and no building for a single track. Each has its name on a label
  and one bell (section 4), drawn the way a track's label and bell are drawn today.
- The places that are not tracks (Next, Review, Inbox, Plan, Deputy and the centre) stay where and how they are.
- The top bar, the sheets, the Review list and everything else on the page are unchanged.

## 3. The zoom
- Pressing a major redraws the island with **only that major's tracks**, each drawn exactly as a track is drawn today,
  fork lines to a parent included. The major's name is shown as the view's heading.
- A **Back** control (hit area at least 44 by 44 px, `data-k="major-back"`) returns to the top view. Escape does the
  same when no sheet is open. The page's own Back order holds: a sheet closes first, then the zoom.
- Pressing a track in the zoomed view opens its sheet as today.
- Opening a track from anywhere else (Next, a question, the news, a link in a sheet) first enters that track's major,
  so that closing the sheet leaves him inside that major's view.
- Which major is open is kept for this page visit only. It is not saved anywhere and a reload shows the top view.
- The move between the two views may be a short camera move inside the drawing loop the page already has. No new
  timer, no new interval.

## 4. The bell of a major
- One function gives a track's count, for its bell on the island, for its sheet and for its major: its open
  questions; if it has none and the track is marked as waiting on him (`state` is `you`), its items marked his. This
  is today's rule for a track's bell, moved into one place. No count on a track may change in this version.
- A major's bell is the sum of its tracks' counts. Zero shows no bell.
- The top bar's count stays what it is today (questions only). The Review place keeps its own bell.

## 5. Where the island cannot be drawn
In the view the page shows without 3D: the majors as chips first, each with its count; pressing one shows that
major's track chips, as track chips look today, with the same Back control. With no `majors` list: today's chips.

## 6. The look
- At 375 px and at 1100 px wide the top view shows every major's name in full or cut with an ellipsis the way a long
  track name is cut today, with no label or bell covering another label, bell or building.
- The buildings of the top view are spread evenly round the centre. A major is drawn larger than a track is today, so
  that "few and large" reads at a glance against "many and small".
- The zoomed view looks like today's island with fewer tracks: same buildings, labels, lines and bells.
- Only the page's existing colours and drawing parts are used.

## 7. Not in this version
- Moving a track to another major from the page (the grouping is data).
- A count of news per major; the lane graph of 7 Dec.
- Remembering the open major after a reload.
