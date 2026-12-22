# Q22 — Nothing disappears from a terminal when the page reloads after a resize

Status: DRAFT 2026-12-22 (found by the terminal check for v0.4.11; the user has not started it).

Part Q22 of `.claude/plans/PLAN-QUALITY.md`. Conventions: `.claude/plans/README.md`.

## What goes wrong

The replay is the raw byte stream. It holds redraw codes ("up two lines, clear")
written for the width of that moment. Replayed into a terminal of another width
they clear lines that were real output. Reproduced in Chromium: 1400 → 620 →
1400 px and a reload loses 2 to 3 lines of a bash pane and 14 lines of Claude
Code's first screen. A tab switch loses nothing (a parked tab keeps its
terminal). A reconnect, and a tab past the live-terminal cap, replay too and
should be hit the same way (read from the code, not run).

## Rejected

Replaying at the size the PTY has at attach: the PTY is back at the wide size by
then, so the reported case stays, and a wide history in a narrow pane gets worse
(6 lines lost against 2 today).

## Design (a prototype of 63 lines worked: 0 lines lost in every reload compared)

- The server notes `{ offset, cols, rows }` at spawn and at every resize.
- The `replay` message gets an optional `sizes` field.
- The browser writes each part at its own size, then returns to the pane's size.
  426k characters: 54 → 107 ms.

Files: `server/sessions.ts`, `server/sessions-state.ts`, `shared/protocol.ts`,
`web/src/ws.ts`, `web/src/ui/terminal.ts`.

## Must be solved in the part itself

1. A restarted backend has no notes: keep them with the pty-host, or leave
   `sizes` out for adopted sessions.
2. A hidden tab that reconnects: resizing while xterm's renderer is paused is
   the known scroll-position bug (`show()` in `web/src/ui/terminal.ts`).
3. Fit and reconcile wait during a replay, or the PTY gets an old size.
4. Long replays kept 3917 lines where today's keeps 5034 (live also has 3917).
5. A bound on the notes, and what happens to the part older than the oldest.

## Final gate

Security and scope review (protocol change), `/verify-terminal` in full, and a
real Claude conversation compared before and after a reload.
