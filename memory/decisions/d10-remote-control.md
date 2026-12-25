---
type: decision
created: 2026-12-25
updated: 2026-12-25
tags: [nocturne, d10, remote-control, claude-code, history]
---
# D10 — Remote Control (`/rc`) turns itself on

**Status:** decided 2026-12-25 (user). Spec `.claude/plans/nocturne/PLAN-D10.md`.

User: "ik wil dat jij toevoegd aan de app dat /rc dat je een optie krijgt om
hem automatisch aan te zetten".

## Decided by the user

A switch in Settings (off by default) AND a choice per session in the New
session dialog. Rejected: only one of the two.

## Settled while building (orchestrator)

- **The flag is never saved.** The first version put `--remote-control` in the
  client args; both reviewers found that a session started while the setting was
  on then kept it after the setting went off, and with it kept sending the
  conversation to Anthropic. Now the server injects it, and the history entry
  holds only a choice made AGAINST the setting.
- The flag, not `remoteControlAtStartup` in the injected settings file: the docs
  document the flag for one session, and it beats a `false` in the user's file.
- `Start it again` on a session whose history entry was forgotten starts off.
- A `claude` typed under Other starts as typed; its resume follows the setting.

## Verified against Claude Code 2.1.358

`--remote-control` works with `--settings`, `--session-id` and `--resume`; a
resume came back on the same claude.ai link; no question asked on an account
that had used it before. Its name is optional, so the flag goes last. The CLI's
own `/config` option is separate: with that on, `Off` in the app only means
"no flag".
