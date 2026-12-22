---
type: log
created: 2026-12-22
updated: 2026-12-22
tags: [quality, q19, q20, q21, logging, errors, cleanup, startup, dependencies, models]
---
# 2026-12-22 — Q19–Q21: every error logged, old versions pruned, a faster start

Asked by the user before v0.4.11: faster startup, unneeded data gone, better
logging, errors logged everywhere, Claude Code always current (Q18, next).
Decisions: [[log-everything]] (amended). Plan `.claude/plans/PLAN-QUALITY.md`.

## Done

- **Model pools and dependencies** (`8cd3f1e`, `2847a9f`): Opus 5.6 and Sonnet
  5.6, Codex 0.179's models and levels per model; the four Dependabot bumps.
- **Q19** `server/app-prune.ts`: current + one previous version, 60 s after the
  first window; `journal.json` and `previous.json` of the feature removed in
  September.
- **Q20** `problems.log`, byte counts per minute, stderr files for processes
  that die before they can log, `launcher.log`, the app window's own failures
  in `host.log`, an inline boot check in both pages, browser lines kept through
  a backend crash, comment-only catch blocks read one by one.
- **Q21 P1** 2.8 → 1.9 s in DEV: health polled every 100 ms, not every second.

## Learned

- vite 8.4 refuses a second build of one project (`node_modules/.vite/lock`):
  a red restart test that looked like load was real. `--bypass-lock` in
  `server/webbuild.ts`.
- "Every doubt keeps the files" made the prune inert: `systemd --user`,
  `(sd-pam)` and any ssh-agent hide `/proc/<pid>/exe` from their own user.
  `/proc/<pid>/cmdline` stays readable and settles it.
- A file that only holds problems is a target: one web page without a token
  could fill it. Lines of requests without the token never reach it.
- Windows takes about 2 s to refuse a closed local port; probe with a short
  connect before the health request.
- The Windows and WSL clocks differ by up to 2 s: allow for that when laying
  `launcher.log` beside `server.log`.

## Open

- User, after the next install: `launcher.log` should end in `launch done in …
  ms`; its times decide whether the window opens before the backend is up.
- A stale `runtime.json` after a power-off costs 2 s in the first health check.
