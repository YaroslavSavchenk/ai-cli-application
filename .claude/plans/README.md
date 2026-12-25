# Plans — where they live and how they are written

Decided 2026-09-20 (user's call; rationale in
`memory/decisions/repo-layout.md`). `tests/repo/plans-layout.test.ts` enforces the
checkable half of this file. `.claude/PROJECT-SCOPE.md` stays the current
truth about the app; a plan says what will be built next and in which order.

## Layout

```
.claude/plans/
  README.md                       this file: the convention + the index below
  PLAN-<NAME>.md                  a MASTER plan: one body of work, its parts, their order and status
  RELEASE-NOTES-<version>-draft.md
  <name>/                         the part specs of PLAN-<NAME>.md (lower-case <name>)
    PLAN-<ID>.md                  one part; <ID> spelled exactly as the master plan spells it (A9b, B10a)
```

A part spec is born in `<name>/` and **never moves** — not when it lands, not
when it is dropped. Code comments and tests cite specs by path, so a path that
changed at every landing would mean edits in `server/` and `web/` for a
bookkeeping event. Live or landed is read from the master plan's status table
and from the spec's own `Status:` line, not from the folder.

## The master plan

1. Starts with `# Plan: <title>`, then a line `Status: see the table below
   (updated <date>)`, then **the status table — the ONE place that says where
   the work stands**: one row per part, columns `Part · What · State · Spec ·
   Landed`. States: `todo` · `started` · `landed` · `verified` (landed and
   checked by the user on Windows) · `dropped`. No status prose above the
   table; what happened goes in the vault's work log.
2. Then: the decision that started it, fixed rules for every part, the parts
   (short bullets per part — detail belongs to the part spec), open decisions
   (numbered, struck through with date and outcome when settled, never
   deleted), suggested order.
3. A part is started only on the user's word ("begin aan <id>").

## A part spec

1. `# <ID> — <what it does, in the user's words>`.
2. Line 3 is `Status: <STATE> <YYYY-MM-DD> (…)` with STATE one of `DRAFT` ·
   `DECIDED` · `STARTED` · `LANDED` · `DROPPED`; after a landing it names the
   commit hashes and the user's Windows verdict. Older states stay behind it
   as history (`LANDED … ; earlier: DECIDED …`).
3. It names its parent (`Part B10 of .claude/plans/PLAN-NOCTURNE.md`).
4. Written before the developer starts, with the user's decisions already
   asked (dev-flow lean rule 6). Frozen signatures, file list, phases, the
   test gate, the final gate. Line numbers drift — say so where you use them.
5. Not every part needs one: a part small enough to brief from the master
   plan's bullets has no spec, and its table row says `—`.

## When a part lands — in the landing commit

1. Spec: `Status: LANDED <date> (<hashes>…)`.
2. Master plan: the part's row (`State`, `Landed`), nothing else.
3. Index below: the spec's line, if it is new.
4. Vault: the work-log entry at `memory/log/<YYYY-MM>/<area>/`, its INDEX
   line, decision notes for what the user decided (the `/memory` skill).
5. `.claude/PROJECT-SCOPE.md` when the landed part changed the current truth.

## Citing a plan

Full path from the repo root — `.claude/plans/nocturne/PLAN-B10.md`, with
`§ <n>` for a section. The bare filename is fine inside `.claude/plans/`
itself. Either form must resolve, in every tracked file; only
`memory/log/` is exempt (history keeps the paths of its day — the move map in
`memory/decisions/repo-layout.md` translates them).

## Moving or renaming anything here

Through `/restructure-repo`, like every other move in this repo.

## Index

Master plans:

- `PLAN-NOCTURNE.md` — the Nocturne redesign, Track A (UI), Track B (function), Track C (mascot); ships as v0.4.0
- `PLAN-RESTRUCTURE.md` — the repo's own restructure and optimisation, in batches; the user starts it with "begin aan de optimalisatie" (never an app part — see its `## Resume here`)
- `PLAN-QUALITY.md` — code quality first (Q0 `CONTRIBUTING.md` + guards, duplicates, test waits, the watcher race, split leftovers), then the app's speed (P0 measures, the user picks); the user starts it with "begin aan de kwaliteit"
- v0.4.0 to v0.4.4 — the release notes are the GitHub releases (the drafts were removed 2026-11-22)
- v0.4.5 to v0.4.10 — their notes are the GitHub releases (drafts removed 2026-11-24)
- `RELEASE-NOTES-v0.4.11-draft.md` — Claude Code always current, a faster start, errors logged everywhere

Part specs, `nocturne/`:

- `PLAN-A9.md` — drop files and folders from Windows Explorer (visual half)
- `PLAN-A9b.md` — select a folder, paste files into it, the row context menu
- `PLAN-A10.md` — the editor as panes in the tab strip
- `PLAN-A10b.md` — the editor pane with file tabs
- `PLAN-B1.md` — the pane status bar on Claude Code's own data
- `PLAN-B2.md` — the Files panel on the real file system, plus New file / New folder (A9c)
- `PLAN-B3.md` — Commits live: the real history, the real diff, Open on GitHub
- `PLAN-B4.md` — Editor live: read a file, edit it, save it to disk, follow it, survive a reload
- `PLAN-B5.md` — the New session dialog live for every tool
- `PLAN-B6.md` — Settings live: tool visibility, the Defaults rows, the Keyboard page from one source, Check for updates
- `PLAN-B7.md` — Background agents table live: the subagents Claude Code runs for a session, read from its transcripts
- `PLAN-B9.md` — Terminal colours live: the Settings page paints every terminal, the choice persists as a hex pair
- `PLAN-B10.md` — real file copy into WSL, Copy to the Windows clipboard
- `PLAN-B10a.md` — select several files and folders, and delete them
- `PLAN-B8.md` — cleanup, memory, an End session button in every session pane's header, release v0.4.0
- `PLAN-B11.md` — session state Working vs. Waiting for you, the agents table behind a switch, at most 4 running agents
- `PLAN-B12.md` — icons everywhere: a real icon per file type, the real tool logos in one style
- `PLAN-C1.md` — the peek mascot: a small Claude at the monitor edge when a session is done or asks you something
- `PLAN-B13.md` — rename files and folders in the Files panel (F2 + row menu; anchors and data dir protected by identity)
- `PLAN-C2.md` — the mascot waits until Claude is really done (background subagents / workflows), and comes when Claude asks you something
- `PLAN-D1.md` — project preferences that work and can be edited, the full Claude model pool (newest first, Older models below)
- `PLAN-D6.md` — the Claude Code compatibility guard: the version in Settings, a notice outside the tested range, a launch that dies at once flagged
- `PLAN-D7.md` — the media viewer: images, video and PDF as a viewer tab in the editor pane, SVG with Edit as text, an image that follows the file on disk
- `PLAN-D8.md` — the mascot steps back (slides behind the screen edge) while the app is the active window, peeks out again when you leave
- `PLAN-D9.md` — sessions survive an update: a pty-host process keeps the terminals and the restarted backend re-attaches (P1–P5)
- `PLAN-D10.md` — Remote Control (`/rc`) on by itself: a switch in Settings, a choice per session in New session

Part specs, `quality/`:

- `PLAN-Q6.md` — the Windows host cut into four `partial` files of at most 1 000 lines; the size guard measures `launcher/`
- `PLAN-Q17.md` — when WSL goes down: a notice with the cause, one `Restart` button (host `relaunch`), the running sessions resumed in their panes
- `PLAN-Q18.md` — Claude Code always on the latest version: checked at every start, installed by itself, a button when one comes out while the app is open
- `PLAN-Q22.md` — nothing disappears from a terminal when the page reloads after a resize
