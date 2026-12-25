# D10 — Remote Control (/rc) turns itself on

Status: LANDED 2026-12-25 on branch `d10-remote-control` (the user's check in DEV open); earlier: STARTED 2026-12-25; DECIDED 2026-12-25 (the user's ask the same day; decision 28 of `.claude/plans/PLAN-NOCTURNE.md`).

Part D10 of `.claude/plans/PLAN-NOCTURNE.md`. Conventions: `.claude/plans/README.md`.

## What the user gets

- **Settings > Preferences > Defaults** has a switch `Remote Control`, off by default. On: every new and every resumed Claude Code session starts with Remote Control on, without typing `/rc`.
- **New session** has the same choice for Claude Code. It opens on what the setting says and can be changed for that one session. The other tools do not show it.
- Running sessions do not change; `/rc` keeps working inside them.

## Found 2026-12-25 (Claude Code 2.1.358, a live probe in a scratch folder)

- `--remote-control` starts together with `--settings <file> --session-id <uuid>` and with `--resume <uuid>`; no question was asked (on an account that had used Remote Control before). A resume came back on the same claude.ai link.
- Its name is OPTIONAL (`--remote-control [name]`): a word right after it would be read as the name.
- Per the docs, a login that cannot use it starts a normal session with Remote Control off. With an API key saved for Claude Code it cannot be used.
- With it on, the conversation is also stored on Anthropic's servers (docs, "Connection and security").

## Rules (rewritten 2026-12-25 after the review: a flag kept in the args outlived the setting)

1. The browser never puts the flag in the args. For Claude Code the create request carries `remoteControl: true | false`: what the switch in the dialog showed. The server starts the session exactly so.
2. The server injects `REMOTE_CONTROL_FLAG` into the PTY argv only, as the last token (its optional name can then never be read from another word); never into `info.args` or the history entry's args. Claude only, and never when the args already carry the flag in any spelling (a typed command).
3. The history entry keeps the choice (`remoteControl`) only when it is the user's own: it differs from the setting at that launch, or it repeats the choice the resumed conversation's entry already held. Otherwise the field is absent.
4. A resume (`resumeEntry`, both routes) uses the entry's choice, else `prefs.behaviour.remoteControl === true`; anything else in the bag is off. It leaves the entry's choice as it was. So switching the setting off reaches every session the user made no own choice for.
5. A typed command (`Other`) sends no `remoteControl`: its first start is as typed, and a typed resume leaves the entry's choice alone.
6. The dialog's switch opens on the setting; picking one conversation in Start from shows that entry's own choice, else the setting; a change by hand wins until the dialog closes.
7. `Start it again` without a history entry (the user forgot it) starts with Remote Control off: the safe side.

## Files

Contract (orchestrator): `shared/protocol.ts`, `shared/protocol-settings.ts`. Server: `conversation.ts`, `api-sessions.ts`, `sessions.ts`, `history.ts`. Browser: `prefs-model.ts`, `settings.ts`, `launch-args.ts`, `launch.ts`, styles.

## Gate

Argv pinned byte-exact in `tests/ui` and `tests/server`; full mutation probe on the argv and resume rules (spawning is a hard constraint); suite, typecheck, build; the dialog and the Settings page seen in dev; one real session started and resumed in dev.
