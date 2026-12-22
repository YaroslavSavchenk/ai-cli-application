# Q18 — Claude Code always on the latest version: checked at every start, installed by itself, a button when one comes out while the app is open

Status: LANDED 2026-12-22 (P1 server, P2 browser, P3 documents, in one commit; the real installer proven in a scratch HOME; the user's check in DEV still open); earlier: DECIDED 2026-12-22 (the user's answers the same day, below).

Part Q18 of `.claude/plans/PLAN-QUALITY.md`. Conventions: `.claude/plans/README.md`.
Builds on D6 (`.claude/plans/nocturne/PLAN-D6.md`), whose decision 18 it replaces in part.

## Why

D6 tells the user that Claude Code is newer than tested, and its one button,
`Check for updates`, checks the APP. On 2026-12-22 the user pressed it twice
(`server.log` 20:03) and got "up to date" about something else. What the user
wants: Claude Code itself always on the latest version.

## Decided (user, 2026-12-22) — do not re-ask

1. **Automatic, with the window open.** The app opens at once, checks, and runs
   `claude install latest` itself with a visible message. New Claude sessions
   wait until it is done, with a button to start right away anyway.
2. **A version that comes out while the app is open gets a button**, it is not
   installed by itself.
3. **The "newer than tested" notice goes.** The version stays in Settings and in
   the log. The "too old" notice and the early-exit banner stay.

## Facts (checked 2026-12-22)

- `https://downloads.claude.ai/claude-code-releases/latest` answers the bare
  version as text (`2.1.356`) in ~0.15 s, no redirect.
- A build is ~326 MB. `claude install [target]` takes `stable`, `latest` or a
  version. A native install keeps each version as a file under
  `~/.local/share/claude/versions/` and moves the symlink `~/.local/bin/claude`,
  so a running session keeps the binary it started with.
- Claude Code honours `DISABLE_AUTOUPDATER` and `DISABLE_UPDATES`.

## Defaults (orchestrator, within the decisions)

- **Check**: once after listen, then hourly. Fixed https URL, no redirect
  followed, 5 s timeout, body at most 64 bytes, believed only when it matches
  `CLAUDE_VERSION_SHAPE`. No identifying header. Offline or garbage = one
  `info` line, no message in the UI. Never gates listen or the page.
- **Install**: `claude install latest`, argv only, `shell: false`, the absolute
  path the PATH lookup found, `ptyEnv()`, single flight, 10 min timeout. The
  version from the network is only COMPARED, never put in argv. stdout and
  stderr are untrusted: at most one stripped line of ≤ 200 characters reaches
  the log and the UI. After it ends the version probe runs again, and only
  that answer decides whether it worked.
- **Only a native install** (the binary's real path is under
  `~/.local/share/claude/versions/`). Anything else (npm, a package manager) is
  never touched: the button is not offered, Settings says which version is out.
- **Automatic runs once per backend start**, from the first check only, and not
  when `DISABLE_AUTOUPDATER` or `DISABLE_UPDATES` is set.
  A restart or update handoff counts as a start. A failure is not retried by
  itself; the message offers `Try again`.
- **Waiting is the browser's job**: while the state is `checking` (at most the
  5 s above) or `installing`, a launch or resume of a Claude session shows
  "Claude Code <v> is being installed" with `Start now`. The server never
  refuses or delays a launch. Other tools and terminals never wait. The
  automatic resume after a WSL stop (Q17) waits the same way.
- **Dev**: the feature works in a dev backend only when
  `AI_SM_CLAUDE_UPDATE=1`, so tests and dev runs never install anything on
  the machine. The check URL has a loopback-only test seam.

## Frozen contract

```ts
// shared/protocol-runtime.ts — ClaudeStatus gains
update: {
  state: 'off' | 'checking' | 'current' | 'available' | 'installing' | 'failed';
  latest: string | null;     // X.Y.Z, or null when not known
  error: string | null;      // one stripped line, only with 'failed'
};
// POST /api/claude/update   202 {} started · 409 already running · 503 state 'off'
```

## Phases

1. Server: `server/claude-update.ts` (check, install, state), wiring in
   `server/index-claude.ts`, the route, the contract.
2. Browser (`/frontend-designer` first): the message and button in the toast
   stack, the wait with `Start now`, the Settings fact, the "newer" notice out.
3. Documents: `docs/features.md`, `.claude/PROJECT-SCOPE.md`, a decision note
   that says what of D6 decision 18 is replaced.

## Test gate

- A `claude` double on PATH; no test reaches the network or the real binary.
- Check: same, newer, older, garbage, too long, redirect, timeout, offline.
- Install: argv pinned byte-exact, single flight (409), non-zero exit, a hang
  killed at the timeout, exit 0 with an unchanged version = `failed`.
- Never automatic: non-native binary, either `DISABLE_*` variable, a second
  check in the same run, dev without the switch.
- Browser: a Claude launch waits, `Start now` starts it once, it starts by
  itself when the install ends or fails, a terminal or Codex never waits.

## Final gate

- Scope and security review (a new spawn site, a new outbound host).
- Live, never on the user's own Claude Code: a scratch `HOME` holding an older
  native version, updated by a dev backend.
- The user's check in DEV.
