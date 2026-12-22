---
type: log
created: 2026-12-22
updated: 2026-12-22
tags: [quality, q18, claude-code, updates, verify-terminal, telemetry]
---
# 2026-12-22 — Q18: Claude Code always current; 2.1.356 verified

Decision: [[q18-claude-code-always-latest]]. Spec
`.claude/plans/quality/PLAN-Q18.md`, landed as `7200dbf`.

## Done

- Server `claude-update.ts` + `claude-install.ts`, browser `session-start.ts`
  (the one door for every launch and resume) and `runtime-poll.ts`.
- `/verify-terminal` 1–10 and 12 pass on a dev backend; `testedUpTo` 2.1.356
  after real sessions with Opus 5.6 and Sonnet 5.6: flags, all four modes,
  permission prompt, resume, status line, turn state, agents table.

## Found by the check

- **An idle Claude session lost its turn state and status bar after every
  restart, update or crash** (since D9 P4): the telemetry watcher reported only
  changes, and an idle session changes nothing. `TelemetryWatcher.start` now
  reads what is on disk. The restart tests missed it because their sessions
  never had a snapshot.
- Three small ones, not new: [[BACKLOG]] § From the terminal check of
  2026-12-22.

## Learned

- `claude install` with `TERM=dumb` prints plain lines; killed halfway it leaves
  a 0-byte version file and a working old version.
- Two reds that looked like load were real or test bugs. Causing the timing on
  purpose settles it faster than rerunning.

- The first CI run on `main` was red: GitHub's runner hands its own pipes down
  to every process, so a test for leaked pipes must first list what it already
  holds itself. Rehearse with `exec 142< <(sleep 50)` around the test.
- Switching branches gives `package-lock.json` a new mtime, and the restart
  check then says "Dependencies changed": run `npm install` once.
- This machine's WSL clock stepped back 2.5 s every 30 s that evening
  (`journalctl`: "Clock change detected"): reds about timestamps here, none in
  CI. Measure wall clock against monotonic before blaming the code.

## The known issues, before the release (same evening)

- Keyboard back on a click on the active tab; page timeouts and the End-session
  confirmation on the monotonic clock; `holdDir` in `server/agents-path.ts`
  opens a folder before it judges where it lies; update reasons compare with
  what the process started from; a newer `package-lock.json` with the same
  content no longer refuses a restart.
- Not in it: the replay after a resize (Q22) and the trust dialog's `Working`.

## Open

- User: check in DEV, then on Windows after the release: an update with an idle
  Claude session open (check 11).
