# Night Shift engine: design (shape A)

Status: a design, written 11 Dec 2026, not built yet. It is written to the owner, so "you" means the owner of the machine the
engine would run on. Nothing in it is installed by this repository.

## 1. Summary
- **What you get:** one small service on your Mac starts the jobs by itself. You press Reload in the Claude app on the Mac and no chat window needs to be open. The page shows "working" in about a minute, and the look lands a few minutes later. Later the night and weekday runs move to this service too, so they stop waiting at permission prompts.
- **What it costs you:** about the same tokens as today for the same work, under a fixed day cap from the first day. A press on a pull request that has not changed uses only the cheapest model, for a few reads. A switch set to Off spends nothing.
- **What you approve:**
  1. Logging in to Claude Code in Terminal once, and one test run that costs pennies.
  2. Installing the service. This is one yes under rule 6.
  3. Installing the quick look, and "go 19".
  4. The day cap figure. The default is $10.
  5. Later: the clock entry, and retiring the two desktop tasks.
- **Read first:** nobody has tested yet whether a run with no window can reach the page's database. Slice 0 tests that before anything is built on it. If it fails, I bring you a choice.

## 2. What it is for, and what it is not
**Goals**
- Your presses get an answer at the press.
- Runs finish on their own.
- One place starts every job.
- Each job uses the right model, under caps you set.
- Later, another builder can install it.

**Not goals**
- Sending, posting, approving or pushing anything. Every job only reads from Bitbucket.
- Reading text you typed.
- Being reachable from the network.
- Taking over decisions that belong to the page.

**It has failed if:**
- A press waits behind a long review.
- A run sits at a prompt.
- A job is left half done and the page does not say so.
- Tokens are spent while a switch says Off.
- Anything is posted under your name.

## 3. The shape
```
faces:    page (Claude app on the Mac, phone) · `ns` in Terminal · later a menu-bar app
             |
triggers: press (log) · clock (launchd) · by hand · follow-up · later: PR changed, phone
             |
queue:    one file per job, merged by (kind, PR)
             |
workers:  quick: one at a time, no lock  |  full: one at a time, holds the sweep lock
             |
runs:     scripts the engine runs itself (free) + one windowless Claude run per job
             |
recipes:  quick.md (new, short) · sweep.md (as today)
             |
page:     since/*, state/*, runs/*, written in checked parts
```
The engine is one Node process, the same language as the existing tools. A login service (a LaunchAgent) keeps it running. It opens no network port. It decides only from local files: the job files, `switches.json` and the `ns off` file.

## 4. Triggers
| Trigger | How it arrives | How fast | Mac asleep / offline / VPN down | Switch |
|---|---|---|---|---|
| Press in the Claude app on the Mac | The engine runs the existing `watch_press.py` and starts it again each time it ends. | Seconds to notice. "Working" on the page: target 60 s, pass mark 120 s. | Asleep: missed. The request waits for the next run. VPN down: the quick look writes "could not be done". | Quick look on press |
| Press on the phone | The page writes `requests/pr-n`. Nothing reaches the Mac. | **Not instant.** | Served by the next clock run. | Later; starts Off, with its own cap |
| Clock | One launchd clock entry: 23:30 daily and 13:31 on weekdays. It calls `ns run sweep`. | On time if the Mac is awake | Asleep: launchd fires a missed slot once on wake (assumed; slice 3 proves it). Before any model starts, the engine checks it can reach Bitbucket, which costs nothing. If it cannot, it checks again every 15 minutes until that slot's end time (night 07:00, weekday 18:00), then records a missed run. | One per slot |
| Follow-up | A job asks for one more. This happens on a press during a running look, on one retry, or when a look says the pull request needs a full review. | Right after | As its parent | Its parent's |
| By hand | `ns run quick 1234`, `ns run sweep` or `ns sync`. Saying "reload" in a chat calls the same command. | Instant | As above | `ns off` still wins |
| Pull request changed | Later: `git ls-remote` every 15 minutes, with no model | Up to 15 min | Skipped while the VPN is down | Later; starts Off |

**Only one route is instant: a press in the Claude app on the Mac, while the Mac is awake.** No route I found makes a phone press instant. A later exact route, where the page calls a local tool through `host:`, works in the Claude app only and is untested. On the phone it fails with `server_not_connected`.

**False presses:** in the log, any read of a reviewed pull request through the connector looks like a press. Reads from other sessions look the same. So the first step of `quick.md` is the look-first rule: list `requests`, and carry on only if a request for that pull request is about 2 minutes old or less. A false press costs one read on the cheapest model. Presses on the same pull request within 10 minutes merge into one job.

## 5. Queue and jobs
- **Job record:** one file per job, `engine/jobs/<id>.json`. It is written to a temporary file and then renamed, so it is never half saved. It holds:
  - `kind`: quick or sweep
  - `flag`: night, sweep, session or heal
  - `pr`, `key`, `trigger`, `presses`, `parent`, `createdAt`
  - `state`: queued, running, done or failed
  - `cap`, `spent`, `exit`, `line`

  There is no database. The queue is simply the job files that are not finished.
- **Merging presses:** a press whose key matches a queued job only adds to `presses`. Ten presses make one pass. If that job is already running, the press sets one follow-up. The follow-up costs no review model when nothing moved, because `quick.mjs` answers SAME or ALREADY first.
- **Order and workers:**
  - First in, first out.
  - At most one quick job and one full job run at a time.
  - Quick jobs never take the lock, as the contract requires. Full jobs take it through `sweep.mjs start`.
  - So a look never waits behind a 7-minute review.
  - Before each job the engine checks for 10 GB of free disk. Without it, the job is skipped and the miss is recorded.
- **Retry:**
  - A run that ends with no result gets one follow-up after 2 minutes. After that it is failed, and the next clock run picks the work up.
  - A network failure in a look writes its own "failed" document.
  - Nothing is retried after a write that was not exact, as `sweep.md` already says.
- **Timeouts:** 20 minutes for a quick job and 2 hours for a sweep. The engine first sends a clean stop that ends the turn. A hard stop follows 60 seconds later.
- **Stuck pages:** after a timeout or a crash, the page would keep showing "working". The engine then queues a heal job: a short quick run that writes the "failed" document from a script-built file. It does the same when `quick.mjs` says ALREADY while `since/pr-n` still says working. *Assumption: `quick.mjs` can build a "failed" document when asked. If it cannot, slice 1 adds that option.*
- **Crash recovery:**
  - When the engine starts, any job still marked running is treated as cut off.
  - A cut-off look younger than 30 minutes runs again. Running it twice does no harm, because each run overwrites its document. Older ones get a heal job.
  - Sweeps recover as today, through `pendingRun` and the 3-hour lock takeover.
  - The engine deletes the code tree whenever a job ends.
- **Shared clone:** quick looks fetch into the same clone the sweeps use, and they read `sweep-state.json`.
  - A fetch that fails while a sweep is running gets one retry after 30 seconds.
  - I have not checked whether `sweep.mjs` writes that file in one go. If it does not, a small change comes first. Otherwise a half-written file could read as "never reviewed".
- **Change-over:**
  1. In slices 1 and 2 the engine runs quick looks only, and the desktop tasks keep the sweeps. They cannot clash: looks take no lock, and a second sweep stops cleanly with exit code 3.
  2. In slice 3 one desktop task is turned off for one night (your yes), and the engine's clock runs that slot.
  3. After 3 clean nights and 3 clean weekdays, both desktop tasks are deleted (your yes).
  4. The desktop tasks and the engine never both run the same slot.

## 6. Workers
- **How a run starts:** `claude -p` with a fixed prompt, such as "Follow quick.md for pull request N", and these settings:
  - `--permission-mode dontAsk`: anything not on the list is refused, with no prompt.
  - `--allowedTools <the recipe's list>` and `--disallowedTools <the deny list>`.
  - `--settings <an engine-owned file>` holding the same deny list. Your user settings are not loaded, so your global allows cannot widen the list. Slice 0 tests this.
  - `--strict-mcp-config`, if slice 0 shows the connectors still load with it.
  - `--add-dir` for the run folders.
  - `--model`, `--effort` and `--max-budget-usd`.
  - `--output-format stream-json --verbose`. Its first event lists the tools that loaded.

  The rest of the setup:
  - Runs start in the engine's own folder.
  - `HOME` and the Claude config folder are left alone, and session records are kept, because the scripts and the review journal are found there.
  - The service file sets `PATH` and `HOME`.
  - Before each job the engine loads the ssh key from the keychain if `ssh-add -l` shows none.
  - The option that skips every permission is never used, and your global settings are not changed.
- **One courier per press:** every press is one run on the cheapest model. It follows `quick.md` from start to end and runs the scripts itself. Reviewer and checker agents start only when the look says READY.
- **Writes stay as they are today:**
  - The courier copies each script-built part to the page.
  - `check-write` compares what landed with the file.
  - No model writes a number (rule 4).
- **Untrusted text:**
  - The courier is given file paths only, never pull request text.
  - Reviewer and checker agents cannot write to the page.
  - `check-write` also fails the run if the run made any page write that is not in the ops file. This is a small change in slice 1.
- **Deny list:** every Bitbucket write tool, and the write tools of every other connector.

| Job | Courier | Agents | Allowed | Cap per run (placeholder) |
|---|---|---|---|---|
| quick, heal | Haiku | Sonnet medium reviewer and Opus medium checker, only on READY | `db_get`, `db_list`, `db_write`; read `<LOG>/quick/**` and its own run folder; `node` for `quick.mjs`, `check-write.mjs` and the switch-copy script; Workflow `quick-look.js` | $1.50 |
| sweep (night, sweep, session) | Sonnet, low | As in `sweep-review.js` | The "What you may do" list in `sweep.md`, plus read and write in the run folder (`walked.json`, `asked-answer.json`), one fixed scratch folder, and `ToolSearch` | $15 |

- **Team numbers:** step 9 runs inside the night sweep, only when the fixed night prompt allows it. It is not a separate job.
- **Day cap:**
  - A fixed figure in `engine-settings.json` from the first day. The default is $10 until slice 1 has measured real spend.
  - The engine adds up each run's `total_cost_usd`.
  - A run with no figure (killed or crashed) counts at its full cap. Retries count too.
  - If the day's spend plus the next job's cap would pass the day cap, nothing starts, and the next run puts that on the page.
  - These figures are the run's own estimates. On your subscription they measure usage, not a bill.
- **Limits:** the allow-list limits tools, not documents. Which documents get written is held by the recipe and by `check-write`.
- **Never sent:** no job can post, approve or send anything under your name.

## 7. Switches and cost
Each switch is built together with its feature.

| Switch | Built in | Off means |
|---|---|---|
| Quick look on press | Slice 1 | No run at a press. The request waits for the next run, and the page itself says why. |
| Lite | Slice 1 | No reviewer or checker agents anywhere. Looks run with `--instant off`. Clock runs keep the lists current, using only the cheapest courier. |
| Engine Off (`ns off` on the Mac) | Slice 1 | Nothing at all: no runs and no polling. Triggers are only logged. Takes effect at once. |
| Night run, weekday run | Slice 3 | That slot does not run. |
| Team numbers | Slice 3 | No activity reads. |
| Quick look on change, phone presses | Later | No polling. Each gets its own cap. |

**How page switches reach the engine:**
- Each run copies the switches it read into `engine/switches.json`. A small script does the copying from the run's record; the model does not type it.
- The engine decides from that file, so an Off switch never starts a model.
- The copy can be one run out of date. Turning something back On from the page takes effect at the next run that reads the page. Until slice 3, that is `ns sync`, which costs one cheap read.

**Where settings live:**
- Your switches: `settings/*` on the page.
- Engine settings: `engine-settings.json`, which holds no secrets.
- The local copy: `switches.json`.
- The local kill: the `ns off` file.

## 8. Safety
- **Secrets:** the engine never reads or stores a token.
  - Claude Code keeps its own keychain login.
  - The connector keeps its own credential.
  - git uses your ssh agent.
- **What is on disk:**
  - Job files.
  - `engine.log`, holding only time, job id, kind, pull request number, state, cost and exit code. It never holds prompts, model output or comment text.
  - Run folders, as today.

  Job folders are deleted after 14 days.
- **Session records:** they hold diffs and comments, and they cannot be turned off because the scripts read them. Runs start in the engine's folder, so these records sit in one folder of their own inside the app's session-records folder. Claude Code's own cleanup applies to them; I have not checked how long it keeps them.
- **Listening:**
  - No open port.
  - Triggers are files in a folder only you can read and write.
  - Job kinds come from a fixed list. A pull request number must be 1 to 7 digits.
  - No trigger text ever reaches a prompt.
- **A stranger on the same network:** has nothing to connect to. They cannot start a job or read anything.
- **A program running as you:** can queue a fixed job kind under your caps. Such a program already has as much power through your own shell.
- **Uninstall:** `ns uninstall` removes everything the engine added:
  - It stops and deletes the login service and the clock entry.
  - It deletes the engine folder, its logs and its settings file.
  - It releases any keep-awake.
  - It lists the engine's session-record folder and deletes it on your yes.

  The recipes are not touched. Page documents stay unless you say otherwise.

## 9. Install for another builder (after slice 3)
1. Install Node and Claude Code, and log in once in Terminal. **The builder does this himself.**
2. Copy the folder and fill in `engine-settings.json`: repo path, project and repo keys, page database slug, clock times, caps, models.
3. Add the Bitbucket connector to Claude Code. **His own credential, his step.**
4. Run `ns install`. This is his yes.
5. Run `ns probe`, which repeats slice 0.

**Configurable:** everything in step 2. **Fixed:** the recipes, the rules, the allow-lists and the deny list.

## 10. What you see
- **No new document and no hourly heartbeat.**
- **On the page:** each real look adds three things to `state/listener`, which remains its only writer:
  - "last seen" time
  - the last job
  - how many jobs are waiting
- **Missed runs:** they use the existing missed-run line. Reasons the engine records (asleep, VPN, cap) ride along with the next run.
- **Display:** shown in a page version you approve, with pictures first.
- **Honest freshness:** "last seen" is the time of the last job. While the engine is idle, the page makes no "alive" claim.
- **A later Mac app adds:**
  - a menu-bar dot, read locally, so it is instant
  - a notification when a look lands
  - pause and Off buttons
  - possibly the exact press route

## 11. Build order
| Slice | What is built | How it is proved | Needs your yes |
|---|---|---|---|
| 0a Skeleton | The engine with a stand-in run that uses no model: job files, merging, two workers, watcher restart, timeouts, crash recovery, `ns`. Run by hand in Terminal, not installed. | Scripted presses: ten make one job. A look runs while a fake sweep runs. Killing the engine mid-job recovers. Off starts nothing. | None |
| 0b Probe | One windowless Haiku run that reads only `settings/instant`, plus a tiny workflow | (1) The database tools appear in the opening event. (2) The Workflow tool runs. (3) The record and `journal.jsonl` appear in the app's session-records folder, and `check-write` finds them. (4) A tool you allow globally but not on the list is refused with no prompt, and a Bitbucket write tool is denied. (5) A subagent can read outside the working folder. (6) The cap is honoured. (7) The login works. Also checked: `--effort` on Haiku and `--strict-mcp-config`. If (1) fails, I stop and bring you route C. | Your login; one paid run, pennies |
| 1 Press to quick look | The real worker; `quick.md` with the look-first rule; install of `quick.mjs` and `quick-look.js`; switch copy; heal job; the extra check in `check-write`; the login service | With no chat open, you press Reload on a changed pull request. Log times: "working" target 60 s, pass mark 120 s, real time recorded. The look lands and every part is exact. An unchanged pull request uses no review model. Off starts nothing. A false press costs one read. Ten presses make one job. A press after a reboot works. | Install the engine; install the quick look; "go 19" with pictures; the day cap |
| 2 Status | Listener fields and missed-run reasons, shown on the page | The page shows last seen, last job and waiting jobs. A deliberate sleep shows as missed. | "go" with pictures |
| 3 Clock takes the sweeps | The full worker, the clock entry, and fixed night and weekday prompts | 3 nights and 3 weekdays exact, with no prompt. A missed slot fires once on wake. | Connector in Claude Code; clock entry; turn off, then delete, the desktop tasks |
| Later | Change trigger, phone presses, install for others, Mac app | Each one on its own | Each its own yes |

## 12. Approaches considered
- **A, picked:** one local engine, started at login. It outlives the app and lid cycles, and it owns every trigger.
- **B:** more desktop tasks, plus a listener in a chat. That is today. It is tied to a session, stops at prompts and is not instant.
- **C:** the installed page as the engine. It dies with the app window, asks again on every new version, and gets full access only on pages nobody outside your organization has written in. It is kept as the fallback if slice 0 shows windowless runs cannot reach the database.
- **CLI or SDK:** the CLI first: one process per job, with an exit code and a JSON result. Move to the SDK only when a job needs live approval or interruption.
- **LaunchAgent or app:** a LaunchAgent. An app is a face added later.
- **Engine clock or launchd clock:** launchd. It already catches up a missed slot, so there is less code.
- **Polling or push:** follow the press log, which is near-instant and free. Poll `ls-remote` for free. Poll the page only as a paid option you turn on.
- **Workflow inside the run, or the engine starting the agents:** the workflow inside the run, because it is tested. If slice 0 shows it does not run headless, the engine starts the reviewer and the checker as two runs. That needs a small `--result` option in `quick.mjs build`.

## 13. Decisions
**Yours:**
1. Install the engine as a login service. Default: yes.
2. The day cap. Default: a fixed $10, checked again after slice 1 with measured spend.
3. Retire the desktop tasks. Default: after 3 clean nights and 3 clean weekdays.
4. Keeping the Mac awake at night. Default: hold it awake only while a job runs. A closed lid means a missed night run, and the page says so.

**Our calls (reversible):**
- Haiku as the look courier and Sonnet low as the sweep courier.
- One quick and one full job at a time.
- Timeouts of 20 minutes and 2 hours; 14-day retention.
- Presses merge within 10 minutes.
- Page switches reach the engine at the next reading run, or with `ns sync`.
- The command is named `ns`.

## 14. Open risks and what was not verified
- **The decisive unknown:** whether a windowless run gets the page-database tools. This is unsure and probably not. Slice 0b tests it first.
- Whether the scripts find a windowless run's record and journal.
- The Workflow tool headless. Whether `--max-turns` exists on 2.1.199. How `--strict-mcp-config` treats connectors. `--effort` on Haiku.
- Whether leaving out user settings keeps your global allows out of the run.
- Login: "Not logged in" was seen from a helper shell. The cause is unknown.
- Whether the Bitbucket connector is set up in Claude Code. Slice 3 needs it.
- In slice 3, whether the engine's own sweep reads land in the press log. If they do, each would cost one false-press read.
- Timing: the fetch can take up to 120 s, so "working" may take 1 to 3 minutes. Slice 1 measures it. If it is slow, the first fix is to start the fetch the moment the press is seen.
- **Assumptions:**
  - launchd fires a missed slot once on wake.
  - launchd stops the worker processes if the engine dies.
  - `quick.mjs` can build a "failed" document.
  - The page database is reachable without the VPN.
  - Pull request refs are visible to `ls-remote`.
- Not checked: whether `sweep.mjs` saves `sweep-state.json` in one go, and how long Claude Code keeps session records.
- Cost figures are estimates the runs report themselves. I found nothing on subscription limits for automated or parallel runs.
