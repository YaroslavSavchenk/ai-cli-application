# Plan: code quality first, then the app's speed

Status: see the table below (updated 2026-12-22, Q18–Q21 added). Conventions: `.claude/plans/README.md`.

| Part | What | State | Spec | Landed |
| --- | --- | --- | --- | --- |
| Q0 | `CONTRIBUTING.md`: how code is written here, plus guards that enforce what can be measured | landed | — | 2026-09-23 |
| Q1 | Duplicates that differ in behaviour: one home each, the correct variant, a test per edge | landed | — | 2026-09-23 |
| Q2 | Test sleeps that stand in for a condition become condition waits | landed | — | 2026-09-23 |
| Q3 | The agents watcher re-reads a meta file it caught half-written | landed | — | 2026-09-23 |
| Q4 | Leftovers of the O8 split: the Files panel's `ctx` getters, repeated test setup | landed | — | 2026-09-23 |
| P0 | Measure: bundle, boot, idle CPU, scrollback replay, memory per session — a report to the user | landed — report in `memory/log/2026-09/project/2026-09-23-quality-p0-measurements.md` | — | 2026-09-23 |
| P1 | Replay only what the terminal keeps: the last 5000 lines of the ring | landed | — | 2026-09-23 |
| P2 | Split and close keep the panes that did not move (no replay for them) | landed | — | 2026-09-23 |
| P3 | One resize per pane at boot; cache headers for the hashed `/assets/*` | landed | — | 2026-09-23 |
| P4 | Successful polls: one summary line a minute instead of one line each (the idle log −97 %) | landed | — | 2026-09-23 |
| P5 | Tab switch without a replay: inactive tabs stay alive, at most 12 live terminals, least recently seen tab falls back | landed | — | 2026-09-23 |
| Q5 | `server/index.ts` (994 of 1 000 lines) split: the construction and wiring block into its own `server/index-<topic>.ts` | landed | — | 2026-10-13 |
| Q6 | The Windows host in files of at most 1 000 lines, and the size guard measures everything under `launcher/` | landed | `.claude/plans/quality/PLAN-Q6.md` | 2026-10-13 |
| Q7 | The suite always returns: a failing test cannot leave a listening stub that keeps `npm test` alive | landed | — | 2026-10-13 |
| Q8 | Every data-dir reader opens its file the FIFO-safe way (`readSmallRegularFile`) | landed | — | 2026-10-13 |
| Q9 | Real bugs from the 2026-11-22 audit: a `null` WS frame crashes the backend, no WS `maxPayload`, no backpressure to a stalled browser, the End-session arm lost on every poll, git polled while the window is hidden | landed | — | 2026-11-22 |
| Q10 | The suite's idle tails: ref'd race timers keep 66 files alive 5–15 s; one `withDeadline` helper; the pty-host CI leg runs only the server tests | landed | — | 2026-11-22 |
| Q11 | Dead code, needless exports, duplicates that differ, stale comments — `server/`, `shared/`, `web/` | landed | — | 2026-11-22 |
| Q12 | The app's speed: the output path (encode/copy once, ring without `shift()`, stringify once per broadcast), the logger's open/close per line, renders skipped when nothing changed, xterm in its own chunk | landed | — | 2026-11-23 |
| Q13 | Files at 950+ of 1 000 lines cut at their natural seams | landed | — | 2026-11-22 |
| Q14 | Documents: `.claude/PROJECT-SCOPE.md` § Open decisions to history, `memory/BACKLOG.md` done items out, released notes drafts gone, agent definitions current | landed | — | 2026-11-22 |
| Q15 | Dependencies: the open bumps (vite, source-map-js, `@types/*`), `.github/dependabot.yml` for npm and the pinned GitHub Actions | landed | — | 2026-11-23 |
| Q16 | Out of memory inside WSL: every session process is the kernel's first choice (`oom_score_adj` 500), the backend and the pty-host the last | landed | — | 2026-11-24 |
| Q17 | When WSL goes down: a notice that says what happened, one button that starts everything again, the sessions resumed in their panes | landed | `.claude/plans/quality/PLAN-Q17.md` | 2026-11-24 |
| Q18 | Claude Code always on the latest version: checked at every start, installed by itself, a button when one comes out while the app is open | landed | `.claude/plans/quality/PLAN-Q18.md` | 2026-12-22 |
| Q19 | Unneeded data goes: old app versions (current + 1 previous stay), leftovers of removed features | landed | — | 2026-12-22 |
| Q20 | Every error is logged, in every part of the app, and found at once: the gaps closed, `problems.log`, byte counts per minute, timings of launcher and window | landed | — | 2026-12-22 |
| Q21 | The app opens faster: the launcher's 1 s waits out (P1: 2.8 → 1.9 s in DEV) | landed | — | 2026-12-22 |
| Q22 | Nothing disappears from a terminal when the page reloads after a resize | todo | `.claude/plans/quality/PLAN-Q22.md` | — |

## Resume here

**The user's phrase for this plan is "begin aan de kwaliteit"** (also:
"code-kwaliteit", "ga door met de kwaliteit"). It is a third track beside
"begin aan <id>" (an app part of `.claude/plans/PLAN-NOCTURNE.md`) and
"begin aan de optimalisatie" (the repo's layout, `.claude/plans/PLAN-RESTRUCTURE.md`).
Unlike the restructure track, this one MAY change behaviour — each part says
where, and every change is proven by a test.

When the user says it: read this file, `CONTRIBUTING.md` and `tests/README.md`,
`ListAgents` for a peer in the checkout, take the first `todo` row, run it
through `/dev-flow`, land it (table row + vault log in the same commit),
push, watch CI to green.

## The decision that started it (2026-09-23)

After the restructure day the user asked whether everything was now well
optimised and object-oriented. The honest answer: structurally mostly, not
object-oriented (and not meant to be — functions by default, classes for
things with a lifetime), and the app itself was not made faster. The user:
code quality first, then optimisation — and "richtlijnen … dat vanaf
volgende keer dit wel op zo'n manier gedaan wordt". Answers the same day:

1. **Relative times read "5 minutes ago" everywhere** (the commit list's
   form); the sessions list and status lines follow.
2. **Duplicates that differ: the orchestrator picks the most correct
   variant** per case, with a test per edge case, and names every choice in
   the landing report; it stops and asks when a choice changes visible UI
   text beyond decision 1.
3. **A new master plan with its own phrase** (this file).
4. **Speed: measure first, then the user picks** (P0 is a report, P1+ waits
   for the user's word).

5. **P0's picks (2026-09-23): P1–P4 are built** (the four the report
   ranked first). **Logging decision amended:** the user chose "poll lines
   quieter" (log −94 %). The default log level is `debug`, so demoting alone
   would change nothing; what shipped (the orchestrator's refinement, put to
   the user at the landing): a SUCCESSFUL (2xx, under `SLOW_POLL_MS` =
   1 000 ms) `GET /api/sessions`, `/api/runtime`, `/api/prefs`,
   `/api/update/status` or `POST /api/client-log` writes no line of its
   own; the server writes one `debug` summary per minute with the counts per
   route and status (and at shutdown). A failed or slow poll is written at
   once, as before. The browser ships no line for a quiet success. Every
   other request logs as before; the 2026-09-06 "log everything" rule
   otherwise holds.
   **Tab switch (P5)**: after P1–P4 a switch to a 4-pane tab still took
   ~220 ms (xterm parsing the replay). The user: "doe het, p5" — inactive
   tabs stay alive. The orchestrator set the bounds: at most 12 live
   terminals (Chromium allows ~16 WebGL contexts), the least recently seen
   tab's terminals are disposed first and replay on return as before; a
   hidden pane never marks its session as seen.

## Q16 + Q17 (2026-11-24)

WSL ran out of memory (another project's 16 agents, ~14.4 GB of python)
and powered off; the backend and pty-host went with it and the window only
said `Offline`. The user, the same day: `.wslconfig` to 24 GB and `earlyoom`
outside the app (done), and "doe 1, 2, 3, 4" — Q16 is point 3, Q17 point 4:
"als de wsl crasht krijg je een melding met wat er gebeurd is en … restart
de wsl met een knop", the button also resuming every session that was
running. Decisions and defaults: `.claude/plans/quality/PLAN-Q17.md`.

## Q18–Q21 (2026-12-22)

The user, before v0.4.11 may go out: faster startup, unneeded data removed,
better logging ("dat je meteen naar logs gaat kijken"), Claude Code always on
the latest version. Measured the same day on the installed app (14 boots,
`server.log`): the backend listens within 20 ms, the page is connected 0.75 to
2.7 s after the backend started, and the health check that lets the launcher
go on came at 0.28 to 1.22 s because it polls once a second. 748 of the 772 MB
in the data dir is four app versions. 81 % of the log is the per-second byte
count. The user's answers: Q18 as in its spec; keep the current version and
one previous; byte counts once a minute, everything else stays logged, plus a
small file with only warnings and errors and the launcher's and window's times.

## Fixed rules for every part

- `/dev-flow`: developer → reviewers (scope always; security when a seam of
  `.claude/PROJECT-SCOPE.md` § Hard technical constraints is touched) →
  one fix round → final gate. Suite green, CI green.
- Code follows `CONTRIBUTING.md`, tests follow `tests/README.md`.
- No test is deleted or weakened without the user's word; a behaviour
  change comes with the test that pins the new behaviour.

## Parts

- **Q0** — `CONTRIBUTING.md` at the repo root: module shapes (`*-model.ts`
  pure, `*-store.ts` state, view modules), functions by default and classes
  for things with a lifetime, one home per helper (`server/config.ts`,
  `web/src/ui/util.ts`, `shared/`), no dead code or needless export, file
  size, headers and comments, error sentences and logging, the hard
  constraints. Guards in `tests/repo/`: the existing size guard plus a
  duplicate-function guard (identical function bodies in two source files
  fail the suite). Cited from `CLAUDE.md`, the developer agents and
  `/dev-flow`.
- **Q1** — from the O7 survey (log `memory/log/2026-09/project/2026-09-23-repo-optimisation.md`):
  `baseName`/`fileName` ×4 and `joinPath` ×3 (trailing slash), `fmtAgo` vs
  `relativeTime` (decision 1), `numberOrNull` (strictness), `statusOf`
  (`null` vs `0`), `isClaudeCommand` (`\` in a path), `UPDATE_CHECK_CACHE_MS`,
  the `clean`/`plainObject` twins in `agents-fold.ts` and `telemetry.ts`,
  `isPort`/`VERSION_SHAPE`/`FULL_HASH` shared by server and web, `ensureHome`
  ×2, `${home}/projects` vs `projectsPath`, the ghost transform in `dnd.ts`
  and `filedrop.ts`; and the four pairs the Q0 guard found
  (`tests/repo/no-duplicate-code.test.ts` `KNOWN`: `plainObject`, `isPort`,
  `closeDialog`/`closeFolderPicker`, `clampBehaviour`/`clampStatusLine`) —
  Q1 empties that list. `server/statusline.mjs` keeps its twins (it imports
  nothing from `server/` by design).
- **Q2** — the sleeps listed in `memory/BACKLOG.md` § From the repo
  optimisation; a `dnd.ts` clock seam for the 80 ms click swallow.
- **Q3** — `server/agents.ts`: re-read a meta file when its size changes or
  its last parse failed, not only when its mtime changes; a test that
  reproduces the half-written file.
- **Q4** — `web/src/ui/files*.ts` shares state through `ctx` getters and
  setters since O8: evaluate one `files-state.ts` owner instead; the
  `ui-filedrop-*` pieces repeat ~80 lines of setup because tests assign
  those variables — a fixture with setters.
- **P0** — measure on the author's machine and in the WebView2 host where
  it matters: bundle size per chunk, time to first terminal, idle CPU of
  backend and page (pollers), bytes replayed on a split/close, RSS with
  0/4/12 idle sessions. Report with a proposal per item (the backlog §
  Optimisation round has the candidates); the user picks.

Added 2026-10-13 (the user's picks from `memory/BACKLOG.md`; the user's
answer the same day: the size guard covers `launcher/` with the same
1 000-line limit):

- **Q5** — `server/index.ts` is at 994 lines (backlog § From Nocturne A8,
  found at 999). Move the construction/wiring block into
  `server/index-<topic>.ts`, the way `server/index-restart.ts` was cut. No
  behaviour change; the suite and a boot smoke are the gate.
- **Q6** — `launcher/host/AiSessionManagerHost.cs` (2 550 lines) is cut by
  topic into `partial` files; `launcher/build-host.ps1` and the workflows
  compile all of them; `tests/repo/file-size.test.ts` measures every
  tracked file under `launcher/` at 1 000. Spec
  `.claude/plans/quality/PLAN-Q6.md`. The host is rebuilt on Windows by
  the user afterwards (the CI `installer` job compiles it first).
- **Q7** — backlog § CI/CD leftovers "Suite can hang forever". Since
  2026-09-16 the `test` script carries `--test-timeout=120000` and
  `tests/server/github-token.test.ts` stops its shared stub in `after()`.
  First PROVE whether a failing test with a listening `StubApi` still keeps
  its file's process (and so `npm test`) alive — a test-timeout ends the
  test, not the handles it left. If it does: every `StubApi`/temp server in
  `tests/server/github-token*.test.ts` stopped in a `finally` or `after`,
  plus a guard that fails a test file whose process outlives its tests. If
  it does not: tick the backlog line with the proof.
- **Q8** — the house rule ([[fifo-open-blocks-main-thread]]): a data-dir
  file another process can create is opened `O_NOFOLLOW|O_NONBLOCK`,
  `fstat().isFile()`, size-capped — `readSmallRegularFile` in
  `server/config.ts`. Still on plain `readFileSync`: `server/prefs.ts`,
  `server/projects.ts`, `server/history.ts`, `server/keys.ts`,
  `server/github.ts`, `server/update-release.ts` (`update-check.json`) and
  the `readRuntime` seam in `server/index-restart.ts`. One pass, a cap per
  file, a `mkfifo` test each (the reader returns, the file counts as
  absent/invalid, a WARN line). A symlink is refused the same way.

Added 2026-11-22 — the user: "een grote opruiming en code optimalisatie …
jij moet dat uitvoeren". Three read-only audits (server/shared, web,
tests/docs) produced the candidates; the user picked all six batches, git
polling paused while the window is hidden (the session poll stays: it is
the health probe), the design leftovers removed (PLAN-RESTRUCTURE O9),
merged branches removed, Dependabot bumps and a `dependabot.yml`. Kept
OUT unless the user asks: one duration format for the four formatters
(visible UI copy), deleting the 16 unused handoff tokens, dropping the
v1 storage / Legacy theme migrations, `?demo` out of the prod bundle.

- **Q9** — `server/ws.ts`: a parsed frame that is not a plain object is
  refused, never dereferenced; a `maxPayload` that still fits the largest
  paste the client sends; a browser client whose `bufferedAmount` passes a
  cap is closed (it reattaches and gets the replay). `web/`: the exited
  note re-renders only when its signature changes; the Files panel's git
  poll pauses while `document.visibilityState` is hidden. A test per fix.
- **Q10** — test-only: `tests/helpers/test-server.ts` and the race sites
  in the restart/discovery/lifecycle/update/runtime tests use one unref'd,
  cleared deadline helper; the `test-pty-host` CI leg runs
  `npm run test:server`; one `drainMicrotasks`; one `sessionInfo()`
  factory; the dead `t.skip` branches for `design/` become failures.
- **Q11** — behaviour-preserving: unused exports dropped (web ≈60,
  server ≈40), test-only dead helpers (`isKeyShaped`,
  `RingBuffer.toString`), bounded reads into `readSmallRegularFile`,
  inline plain-object checks onto `plainObject`, one child-process runner
  core, `HASH_RE`→`FULL_HASH`, the UUID twins, stale
  comments fixed, `dnd.ts` top-level listener into an init.
- **Q12** — the output path and its hot spots, measured before and after;
  every change pinned by the existing suite plus a test where the shape
  changes.
- **Q13** — `server/config.ts` (logging), `server/update-install.ts`
  (interop), `server/github.ts`, `server/sessions.ts` (adopt/detach),
  `server/agents.ts`, `web/src/ui/launch.ts` (tools), `panes.ts` (split),
  `github.ts` (new repo / token), `styles/app-panels.css` (files).
- **Q14** — text only; history moved verbatim, never lost.
- **Q15** — on a branch, suite + CI green, then merged.
- **Q16** — the pty-host (and the in-process fallback) writes `500` to
  `/proc/<pid>/oom_score_adj` of every PTY child right after spawn (raising
  needs no privilege; children inherit it); the backend and the pty-host
  stay at 0. A failed write is one `warn` line, the spawn goes on. Test:
  a spawned session's `/proc/<pid>/oom_score_adj` reads 500, the backend's
  own reads 0.
- **Q17** — spec `.claude/plans/quality/PLAN-Q17.md`: P1 backend (exit
  record, verdict at boot incl. the journal's OOM line, `/api/previous-exit`
  routes), P2 host `relaunch` message, P3 the offline panel, the notice and
  the auto-resume into the same panes.
- **Q18** — spec `.claude/plans/quality/PLAN-Q18.md`: P1 server, P2 browser,
  P3 documents.
- **Q19** — installed app only, once per run, 60 s after the first window
  connected, never during an update or a restart handoff. A version dir is
  removed only when it is a real directory (no symlink) directly under
  `app/`, its name has the version shape and it holds a valid `bundle.json`.
  Kept: the running one, what `current` names, the pty-host's `appDir`, any dir
  a live process still runs from, and the newest previous one. Also removed: `journal.json` and
  `previous.json` in the data dir (a feature gone since 2026-09-06). One `info`
  line per removal with the size. Every doubt keeps the files.
- **Q20** — `problems.log` (0600, 1 MiB, one older generation) gets every
  `warn` and `error` line besides `server.log`, the browser's included. The
  byte counts of a session are one line per minute, and one at its end. A log
  whose last line was cut off by a power-off (NUL bytes, no newline) starts on
  a fresh line. The launcher writes its steps with durations to
  `launcher.log` beside `host.log`, the host its window, WebView2 and
  first-page times to `host.log`; no URL, token or path in either.
  **Error gaps to close** (the user, 2026-12-22: errors must be logged
  everywhere; found by reading the code the same day): (a) a backend that dies
  before its logger or its `uncaughtException` handler exists, or in native
  code, leaves nothing, because `launcher/start-backend.sh` sends stderr to
  `/dev/null`: stderr goes to a small 0600 file, and the next start copies its
  tail into `problems.log`; the handlers move to right after the logger.
  (b) `Fail` in `launcher/launch.ps1` only shows a box: it is written to
  `launcher.log` too. (c) The host logs `ProcessFailed` for the mascot overlay
  but not for the APP window, drops a failed navigation silently
  (`WebView_NavigationCompleted`), and has no handler for an unhandled UI
  exception: all three get a line. (d) A page whose script never loads cannot
  report anything: the page's own first inline check does. (e) The catch
  blocks that hold only a comment (115 in `server/` and `web/src/`, plus the
  `.catch(() => {})` calls) are read one by one: a failure the user would
  notice, or that loses data, gets a line; an expected one stays quiet with
  its reason. Each of (a) to (d) is proven by causing the failure, and nothing
  secret reaches any of these files.
- **Q21** — P1: `Wait-ForHealthy` polls about every 100 ms instead of every
  second, the host-ready wait likewise; before and after from Q20's times, ten
  dev launches each. Measured
  in DEV, warm, median of process start to window ready: 2819 ms before (10
  launches), 1883 and 1958 ms after (2 × 10). P2 (the window opens while the
  backend still starts) is not built: it would save at most ~300 ms to a
  usable page. Decide it on the installed app's `launcher.log`, with a spec.
- **Q22** — spec `.claude/plans/quality/PLAN-Q22.md`: the replay carries the sizes its bytes
  were written at. A protocol change, so not in the release that found it.
