---
type: log
created: 2026-12-25
updated: 2026-12-25
tags: [nocturne, d10, remote-control, claude-code, history]
---
# 2026-12-25 — D10: Remote Control turns itself on

Asked by the user: an option to have `/rc` on automatically. Decision:
[[d10-remote-control]]. Spec `.claude/plans/nocturne/PLAN-D10.md`.

## Done

- Settings > Preferences > Defaults has `Remote Control` (default off); the New
  session dialog has the same switch for Claude Code, per session.
- The server injects the flag at create and resume; an entry keeps only a
  choice made against the setting. A typed command is left as typed.

## Review

One fix round. Both reviewers found the same defect: the flag sat in the saved
args, so switching the setting off did not reach sessions started before that.
The rules were rewritten so that the flag is never saved.

## Verified

- Suite 5 078 / 0, typecheck and build clean; 22 mutants on the rules, 22 killed.
- Real Claude Code 2.1.358 through a scratch backend: on, resume on, setting off
  then resume off, off by hand while the setting is on.
- Open: the user's look in DEV (WebView2 window).
