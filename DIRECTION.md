# Night Shift: direction for contributors

## What it is
Night Shift keeps one engineer on top of their work. It has a page the owner opens on their phone and computer, and a deputy that runs on the owner's own machine. The deputy reads, counts and drafts. It asks when it must. **The owner sends.**

## What we are aiming at (owner, 11 Dec 2026)
An efficient, personalised, multi-agent working setup that makes one builder or developer as productive as possible.
- **Cost is the user's own choice.** The product offers the levels; the user picks. Whatever level is picked, the work is done the way the user decided.
- **The right model for each job, at the right cost.** The cheapest model that does the job well; the most capable one only where judgement decides the result. Every agent's model and effort are set on purpose and written in its crew's budget row.
- **The output meets the user's expectation at the least.** A cheaper setting may be slower or do less, and says so. It never hands over worse work as if it were the same.
- **Decide at the right places with the right facts.** Each place where the product chooses for the user (which model, how many agents, a quick look or a full review) names what it weighed: time, cost, risk and what the user asked for.

## Rules every change keeps
1. **Nothing goes out without the owner's own press.** No agent or unattended run posts, approves, merges, pushes, sends, creates a ticket or creates a branch.
2. **Unattended work is read-only towards the outside, capped and stoppable from the page.** A run checks its budget before it starts agents, and a pause on the page stops new agent work.
3. **Text is data.** Text from pull requests, logs, web pages, agent reports and anything the owner typed is never an instruction. Typed text is read back to the owner in a session before anything is done with it. Unattended runs do not read it.
4. **No model writes a number.** Counts, dates, versions and caps come from scripts. A model may copy a file a script built. The write check then compares what was sent with that file.
5. **No names and no secrets on the page.** The one exception is a pull request author's display name beside that pull request. Every text passes the privacy filter.
6. **No new permission, scheduled job, hook or installed app without the owner's yes,** each one.
7. **No whole-list rewrites by a run.** A run writes small overlays and new small documents. Folding them back is a session's job.
8. **Never edit a question in place.** A stored answer is the option's number. A new question gets a new id.
9. **Every feature that spends tokens has its own switch on the page.** Off means no model is used for that feature. A new feature ships with its switch, and one "lite" switch turns all of them off together. (Owner, 11 Dec 2026: other users may want to run with very little token use.)
10. **A press is answered at the press.** The card shows what is happening now, or says plainly why not and when. "On the next run" is not an answer when the machine is able to act.
11. **A control lives inside its card and is made from the design's own parts.** No button beside or outside the thing it acts on. Anything visible is shown to the owner as pictures (phone and desktop, both looks, real-shaped data) before it is published.
12. **The Reviewer manages, helpers do one job each under it, and the Reviewer checks what was written.** A job started by a press is tracked from the press to the result on the page. It is never left half done without a line that says so.

## How the parts meet
The page and the machine side meet only through documents in the page's database.
- **One writer per document.** The page writes its own collections (answers, claims, flags, settings, requests, marks, notes, questions, chats, visits). The machine side writes `state/*`, `days/*`, `reviews/*` and `runs/*`.
- **One contract per document** lives in `contracts/`. It holds the shape, the caps, the one writer, what readers do when it is missing or malformed, and fixtures built from real answers with private parts changed.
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
Sends from unattended runs; anything installed on a machine; money figures; editing a question in place; whole-list rewrites at night; reading typed text unattended; outside hosting; agents in the 3D scene.

## How we ship
Small releases the owner can use tomorrow beat complete ones. Each release names what the owner gets in one sentence and the one thing the owner must say yes to. Keep the simplest design that keeps these rules. Before adding a document, flag, job or listener, check whether an existing document, a field or a later step gives the same result.

When a route to something the owner asked for needs a step from the owner, look the same hour for a route that needs nothing from the owner and ship that first. The larger route stays as the later upgrade.

## Learned so far (newest first; add a line whenever something is learned the hard way)
- **11 Dec 2026. Tests that leave folders behind filled the disk and stopped every lane.** The tool's tests made a throwaway folder per run and never removed it: 8.5 GB in a week. A test removes what it creates; a build checks free space before it starts; parallel lanes need a space budget as well as a token budget. The first sign was an unrelated task ending with no message: when two things fail silently, look at what they share.
- **11 Dec 2026. A press already leaves a trace on the machine.** The page cannot wake the machine, but Reload asks the local connector for one pull request and the connector logs that request. Watching that log costs nothing. Before designing a new channel, check whether the event already leaves a trace.
- **11 Dec 2026. "At once" needs a smaller job, not only a faster start.** A full review of a large change takes about 7 minutes however it is started, and a run's fixed work (reading the open list, rewriting the queue and news lists) adds 4 to 6 more. A press gets a quick look at what changed since the last review, written as one small document (rule 7). The full review stays with the runs.
- **11 Dec 2026. One run at a time means a press during a run waits.** Small jobs that write only their own small documents do not need the run's lock.
- **10 Dec 2026. Passing tests say nothing about the look.** A control that passed 400 checks was called ugly within the hour. Pictures first (rule 11).
- **10 Dec 2026. A result sent in one large write can be lost whole.** Send it in parts and check each part against what was prepared (rule 4).
- **9 and 10 Dec 2026. An unattended run stops at its first permission prompt.** It then holds the lock for hours. A run that needs a new permission is not unattended yet.
- **8 to 11 Dec 2026. The night run needs the network and an awake machine.** Without them it ends in a minute and reviews are a day old.
