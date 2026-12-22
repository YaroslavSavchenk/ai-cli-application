---
type: decision
created: 2026-12-22
updated: 2026-12-22
tags: [quality, q18, claude-code, updates]
---
# Q18 — Claude Code always on the latest version

**Status:** decided 2026-12-22 (user). Spec `.claude/plans/quality/PLAN-Q18.md`.

User: "ik wil dat hij altijd controleert of die op de latest is en mocht de
nieuwe versie uitkomen dat je een knop krijgt … of helemaal bij het begin doe
je dat automatisch".

## Decided by the user

1. **Automatic at the start, with the window open.** New Claude sessions wait,
   with `Start now`. Rejected: installing before the window opens; a button only.
2. **A version that comes out while the app is open gets a button.**
3. **The "newer than tested" notice goes**: with Claude Code always current it
   would nearly always show. The version stays in Settings and the log.

## Settled while building (orchestrator)

- A failed first check is retried for ~3.5 minutes and may still install by
  itself: after a Windows boot WSL often has no network yet.
- `DISABLE_UPDATES` = off without a button, because Claude Code refuses then.
- A native install only. An installer that is already running outlives the
  backend and is adopted by the next one.
- A resume of several sessions after a WSL stop waits as a whole when a Claude
  session is among them; an install takes ~4 s, so splitting it was not worth a
  protocol change.

**Why the app's own check misled:** the old notice offered `Check for updates`,
which checks the APP. The user pressed it twice on 2026-12-22 and got "up to
date" about something else.

## Measured with the real installer (scratch HOME)

2.1.352 → 2.1.356 in 4.1 s from the start of the backend. Offline: exit 1 after
2 s with a usable reason. Killed halfway: the old version keeps working and the
next run succeeds.

Related: [[d6-claude-code-compat-guard]], [[in-app-update]].
