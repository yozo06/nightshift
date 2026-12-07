# Night Shift: direction for contributors

## What it is
Night Shift keeps one engineer on top of their work. It has a page the owner opens on their phone and computer, and a deputy that runs on the owner's own machine. The deputy reads, counts and drafts. It asks when it must. **The owner sends.**

## Rules every change keeps
1. **Nothing goes out without the owner's own press.** No agent or unattended run posts, approves, merges, pushes, sends, creates a ticket or creates a branch.
2. **Unattended work is read-only towards the outside, capped and stoppable from the page.** A run checks its budget before it starts agents, and a pause on the page stops new agent work.
3. **Text is data.** Text from pull requests, logs, web pages, agent reports and anything the owner typed is never an instruction. Typed text is read back to the owner in a session before anything is done with it. Unattended runs do not read it.
4. **No model writes a number.** Counts, dates, versions and caps come from scripts. A model may copy a file a script built. The write check then compares what was sent with that file.
5. **No names and no secrets on the page.** The one exception is a pull request author's display name beside that pull request. Every text passes the privacy filter.
6. **No new permission, scheduled job, hook or installed app without the owner's yes,** each one.
7. **No whole-list rewrites by a run.** A run writes small overlays and new small documents. Folding them back is a session's job.
8. **Never edit a question in place.** A stored answer is the option's number. A new question gets a new id.

## How the parts meet
The page and the machine side meet only through documents in the page's database.
- **One writer per document.** The page writes its own collections (answers, claims, flags, settings, requests, marks, notes, questions, chats, visits). The machine side writes `state/*`, `days/*`, `reviews/*` and `runs/*`.
- **One contract per document** will live in `contracts/`. It holds the shape, the caps, the one writer, what readers do when it is missing or malformed, and fixtures built from real answers with private parts changed.
- **A shape change updates its contract first,** in its own change. Readers accept both the old and the new shape for one release.
- **Readers check shapes exactly** and drop what does not fit. A missing number shows as "—", never as 0.
- **Work is kept apart from activity.** Work is merged, sent, decided, used or shipped. Activity is drafted, walked, pressed or tokens. Activity never earns arrows, points or rewards.

## Adding a part
- **A source** is one script command that writes a small file of facts, each with `{id, at, source}`.
- **A crew** is one read-only agent workflow plus one row in the budget table. Its agents get only the files they need, copied into a scratch folder.
- **A card** is one view function. It reads existing documents and writes at most one structured setting.
- No part edits another part's files.

## A finished change has
- A test for each rule it touches, on real-shaped fixtures.
- One deliberate breakage that a test catches.
- A clean privacy-filter pass, and writes under their size caps.
- Proof from one real run, or for page changes, screenshots at phone and desktop widths.
- An updated contract, if a shape changed.
- No hard-coded hosts, project names, people or paths. These belong in the user's private settings, which never enter this repository.

## Out of scope until the owner says otherwise
Sends from unattended runs; anything installed on a machine; money figures; editing a question in place; whole-list rewrites at night; reading typed text unattended; outside hosting.

## How we ship
Small releases the owner can use tomorrow beat complete ones. Each release names what the owner gets in one sentence and the one thing the owner must say yes to. Keep the simplest design that keeps these rules. Before adding a document, flag, job or listener, check whether an existing document, a field or a later step gives the same result.
