/**
 * Launch-dialog argv vocabulary and composition — DOM-free, xterm-free, so
 * plain `node:test` can import it (same pattern as `modelFromArgs` /
 * `permFromArgs` in `./format-model.ts`). `launch.ts` renders these; nothing here
 * touches the document.
 *
 * This file is also the single source of the PLAIN-LANGUAGE copy for the
 * permission vocabulary (PROJECT-SCOPE "No commands, flags, or code in the
 * UI", 2026-07-25). Two layers, deliberately separate:
 *   - VALUES (`Perm`, `Effort`, `composeArgs`) are the stored contract and
 *     never change: `claude --permission-mode acceptEdits --effort high
 *     --continue` is still exactly what gets spawned. `Perm` is the app's own
 *     value (what projects, prefs and the dialog store); the CLI value it
 *     reaches argv as comes from `CLAUDE_PERMISSION_FLAG` in
 *     `shared/protocol.ts` (Always ask `default` → `manual` since D5).
 *   - LABELS (`PERM_SHORT`) are what the user reads. Changing a label must
 *     never change an emitted arg.
 *
 * 2026-09-06 (user's call): the dialog was cut back to short plain words —
 * preset chips, the readable launch summary and every explanatory clause are
 * gone, and an effort level joined the form. What survived is exactly what a
 * control needs to render or emit.
 *
 * 2026-09-10 (Nocturne A4): the dialog took the v3 layout — card grids for the
 * tool, the shell and the permission mode, a `Start from` select in place of
 * the continue checkbox. The card tables below are DISPLAY over the same
 * values; `composeSpawn` and every argv it emits are unchanged.
 *
 * 2026-09-18 (Nocturne B5): three more agents (Codex, Gemini CLI, Grok) and two
 * more shells (Zsh, Command Prompt). THIS FILE IS THE ONLY PLACE THE PER-TOOL
 * CLI MAPPING MAY LIVE (`.claude/plans/nocturne/PLAN-B5.md`, "Verified CLI contracts"): every
 * flag, subcommand and CLI value each tool takes is written once, here (the one
 * exception: Claude Code's permission values, `CLAUDE_PERMISSION_FLAG` in
 * `shared/protocol.ts`, because the server reads them back too), and the
 * UI above it only ever handles ids and labels. Each tool's argv order is FIXED
 * — model, permission, effort, then the start-from tail — and pinned byte-exact
 * by `tests/ui/ui-launch-args.test.ts`.
 */
import {
  CLAUDE_PERMISSION_FLAG,
  CLAUDE_PERMISSION_MODES,
  PROJECT_EFFORTS,
  commandBase,
  isClaudePermissionMode,
  type ClaudePermissionMode,
  type PermissionMode,
  type ProjectEffort,
} from '../../../shared/protocol.ts';

/** What the known agent is CALLED in the UI — a product name, not a command. */
export const AGENT_LABEL = 'Claude Code';

/**
 * Claude Code's model pool (D1, `.claude/plans/nocturne/PLAN-D1.md`, user
 * 2026-10-13): pinned full ids, so `Opus 5.6` always launches
 * `claude-opus-5-6` and never whatever the alias points at next month. The
 * newest of each family first, in this order, as plain options; every older
 * model the installed Claude Code knows (2.1.356 since 2026-12-22; 2.1.287 at
 * D1) after them, newest version first, under the "Older models" group
 * (`older`). Ids and names are the CLI's own alias map and model table. A new
 * model = this list is updated (and `MODEL_ALIASES`).
 */
export const CLAUDE_MODELS: readonly Choice[] = [
  { id: 'claude-fable-5-2', label: 'Fable 5.2' },
  { id: 'claude-opus-5-6', label: 'Opus 5.6' },
  { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', older: true },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', older: true },
  { id: 'claude-fable-5-1', label: 'Fable 5.1', older: true },
  { id: 'claude-opus-5', label: 'Opus 5', older: true },
  { id: 'claude-sonnet-5', label: 'Sonnet 5', older: true },
  { id: 'claude-fable-5', label: 'Fable 5', older: true },
  { id: 'claude-opus-4-8', label: 'Opus 4.8', older: true },
  { id: 'claude-opus-4-7', label: 'Opus 4.7', older: true },
  { id: 'claude-opus-4-6', label: 'Opus 4.6', older: true },
  { id: 'claude-opus-4-5', label: 'Opus 4.5', older: true },
  { id: 'claude-opus-4-1', label: 'Opus 4.1', older: true },
  { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', older: true },
  { id: 'claude-sonnet-4-5', label: 'Sonnet 4.5', older: true },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5', older: true },
];

/**
 * The model a Claude Code launch starts on when its project names none —
 * NAMED, not "the first entry" (Fable 5.2 heads the list): the newest Opus,
 * which is also what the bare `opus` alias resolves to below.
 */
export const MODEL_FALLBACK = 'claude-opus-5-6';

/**
 * The bare aliases every pre-D1 `projects.json` holds, read as today's newest
 * of that family (user decision 2026-10-13), and the word an old history row
 * with `--model opus` still reads as (`modelLabel`).
 */
const MODEL_ALIASES: ReadonlyMap<string, { id: string; label: string }> = new Map([
  ['fable', { id: 'claude-fable-5-2', label: 'Fable' }],
  ['opus', { id: 'claude-opus-5-6', label: 'Opus' }],
  ['sonnet', { id: 'claude-sonnet-5-6', label: 'Sonnet' }],
  ['haiku', { id: 'claude-haiku-5-5', label: 'Haiku' }],
]);

/** The group label the older models sit under, in every Claude model select. */
export const OLDER_MODELS_LABEL = 'Older models';

/** The dialog's permission vocabulary IS the shared contract type (the app's four modes). */
export type Perm = ClaudePermissionMode;

/**
 * The permission cards, in grid order: `mode` is the app's value, which
 * reaches argv mapped through `CLAUDE_PERMISSION_FLAG`, `danger` decides the red treatment (which the card keeps selected or
 * not — the warning never disappears). The user-visible words come from
 * `PERM_SHORT`; there is no second label table anymore. The modes and their
 * order are the shared `CLAUDE_PERMISSION_MODES`.
 */
export const PERMS: { mode: Perm; danger: boolean }[] = CLAUDE_PERMISSION_MODES.map((mode) => ({
  mode,
  danger: mode === 'bypassPermissions',
}));

/**
 * The ONE label table for permission modes: the launch dialog's permission
 * cards, its info popover AND the pane status bar's Mode value (`permFromArgs`
 * in ./util.ts). Total over the vocabulary so the map can't drift from `Perm`.
 * `default` renders no pane Mode at all (see `permFromArgs`) — launched as
 * `manual` since D5, or `default` / no flag in an older argv alike — but it IS
 * a card in the dialog.
 *
 * Sentence case since Nocturne A4 (2026-09-10), the v3 handoff's own words —
 * the pane status bar follows because it reads this same table.
 */
export const PERM_SHORT: Record<Perm, string> = {
  default: 'Always ask',
  acceptEdits: 'Auto edits',
  plan: 'Read only',
  bypassPermissions: 'No prompts',
};

/**
 * What each permission mode DOES, one short plain line per mode — the ONE
 * sanctioned piece of explanatory copy in the launch dialog (user decision
 * 2026-09-10, Nocturne A4), shown only when the user asks for it through the
 * info button beside the Permissions label. Never a flag, never a CLI value.
 */
export const PERM_HELP: Record<Perm, string> = {
  default: 'Asks before every edit or command.',
  acceptEdits: 'Edits files without asking. Still asks before commands.',
  plan: 'Reads and plans. Changes nothing.',
  bypassPermissions: 'Does everything without asking. Use with care.',
};

/**
 * Claude Code's own effort levels (`claude --help`, 2.1.263: low, medium,
 * high, xhigh, max) plus the app-only sentinel `default`, which emits NOTHING
 * — picking it leaves the CLI on whatever it does by itself, which is not the
 * same as naming a level.
 */
export const EFFORTS = ['default', ...PROJECT_EFFORTS] as const;
export type Effort = (typeof EFFORTS)[number];

/**
 * A model id as the UI says it anywhere a session is named (the pane status
 * bar, the sessions drawer, the history rows): a known id reads as the word
 * the dialog showed for it — Claude Code's pool (and, since D1, its bare
 * aliases: `--model opus` reads `Opus`) and, since B5, every other tool's
 * model (`-m gpt-6-astra` reads `GPT-6 Astra`). Anything
 * else (a custom command's own `--model` value) is echoed verbatim — never
 * relabelled. The table is `MODEL_LABELS` below, built from `TOOLS`.
 */
export function modelLabel(id: string): string {
  return MODEL_LABELS.get(id) ?? id;
}

export const EFFORT_LABEL: Record<Effort, string> = {
  default: 'Default',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

/** One spawn spec — what the server will exec (argv array, never a shell string). */
export interface SpawnSpec {
  command: string;
  args: string[];
}

/**
 * THE claude argv composer — single source of truth. `currentSpawn()` in
 * launch.ts is the only caller, and its output IS the POST /api/sessions body.
 *
 * Order is fixed: model, then permission mode, then effort (omitted when
 * `default` — the sentinel names no level), then `--continue` last.
 *
 * The permission mode is ALWAYS passed, Always ask included (D5, user decision
 * 17, 2026-10-13): with no flag Claude Code picks its own mode — 2.1.283 opened
 * in `auto mode` with no `defaultMode` in `~/.claude/settings.json` — and
 * Always ask would not keep its promise. The CLI value comes from
 * `CLAUDE_PERMISSION_FLAG` (Always ask → `manual`, the name 2.1.287 documents;
 * `default` is hidden there).
 */
export function composeArgs(
  model: string,
  perm: Perm,
  continueLast: boolean,
  effort: Effort,
  resumeId?: string,
): string[] {
  const args = ['--model', model];
  args.push('--permission-mode', CLAUDE_PERMISSION_FLAG[perm]);
  if (effort !== 'default') args.push('--effort', effort);
  // ONE conversation named by id beats "whatever the folder's latest is": the
  // Start from select offers both, and a chosen entry is the more specific ask
  // (B5). Never both — `--resume <id>` already says which conversation.
  if (resumeId !== undefined && resumeId !== '') args.push('--resume', resumeId);
  else if (continueLast) args.push('--continue');
  return args;
}

/**
 * Custom-mode line → spawn spec: plain whitespace split by design — no
 * quoting, no escaping, no shell parsing (the backend spawns argv directly).
 * First token is the command, the rest are args. Empty/blank input → null
 * (nothing to spawn).
 */
export function parseCustomCommand(line: string): SpawnSpec | null {
  const parts = line.trim().split(/\s+/).filter((p) => p !== '');
  const command = parts[0];
  if (command === undefined) return null;
  return { command, args: parts.slice(1) };
}

// ---------------------------------------------------------------------------
// Session kind (2026-09-08, user's request: "alles moet mogelijk")
// ---------------------------------------------------------------------------

/**
 * What the launch dialog is launching. Six kinds, one composition path:
 *   - `claude`   the known agent, composed by `composeArgs` (unchanged);
 *   - `codex`, `gemini`, `grok`  the other three agents (B5), each with its own
 *                vocabulary in `TOOLS` below and its own composer;
 *   - `terminal` a plain shell in the project folder — the app stops being
 *                claude-only without becoming a command prompt;
 *   - `other`    the 2026-07-20 escape hatch: whatever the user types.
 */
export const KINDS = ['claude', 'codex', 'gemini', 'grok', 'terminal', 'other'] as const;
export type LaunchKind = (typeof KINDS)[number];

/** True when `v` is one of the six kinds. */
export function isKind(v: unknown): v is LaunchKind {
  return typeof v === 'string' && (KINDS as readonly string[]).includes(v);
}

/**
 * The kinds that are an AGENT — the ones whose form is Model / Permissions /
 * Effort / Start from. `terminal` and `other` have none of that.
 */
export const AGENT_KINDS = ['claude', 'codex', 'gemini', 'grok'] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

/** True when `v` names one of the four agents. */
export function isAgentKind(v: unknown): v is AgentKind {
  return typeof v === 'string' && (AGENT_KINDS as readonly string[]).includes(v);
}

/**
 * The shells a Terminal session can be. Two Linux ones the backend already
 * lives beside, and two Windows ones it reaches through WSL interop (they run
 * inside the SAME PTY — a Windows console program on a Linux pty; see the
 * report/verify notes for what they do and do not do there).
 *
 * `command`/`args` are the CLI contract (they reach argv verbatim); `label` is
 * what the user reads. Same two-layer rule as the permission vocabulary above:
 * changing a label must never change a spawn.
 *
 * Command Prompt sends NO args on purpose (B5): `cmd.exe` refuses a UNC working
 * directory, so the SERVER appends the tail that walks it into the project
 * folder. The client never composes a Windows path.
 */
interface ShellDef {
  readonly id: string;
  readonly label: string;
  readonly command: string;
  readonly args: readonly string[];
}

export const SHELLS = [
  { id: 'wsl', label: 'Bash', command: '/bin/bash', args: ['-l'] },
  { id: 'zsh', label: 'Zsh', command: 'zsh', args: ['-l'] },
  { id: 'powershell', label: 'PowerShell', command: 'powershell.exe', args: ['-NoLogo'] },
  { id: 'cmd', label: 'Command Prompt', command: 'cmd.exe', args: [] },
] as const satisfies readonly ShellDef[];

export type ShellId = (typeof SHELLS)[number]['id'];

/** True when `v` names one of the shells. */
export function isShellId(v: unknown): v is ShellId {
  return typeof v === 'string' && SHELLS.some((s) => s.id === v);
}

/** One shell -> its spawn spec. An unknown id falls back to the first shell. */
export function shellSpawn(id: ShellId): SpawnSpec {
  const def = SHELLS.find((s) => s.id === id) ?? SHELLS[0];
  return { command: def.command, args: [...def.args] };
}

/**
 * A spawned command -> the shell's product name, or null when it is not one of
 * ours. Exact-match on the command the app itself composes: a user-typed custom
 * command is echoed verbatim (the one display exemption) and must never be
 * relabelled by guesswork — `/usr/bin/bash` is NOT this app's Bash card, and
 * saying so would be an invention about what is running.
 */
export function shellLabel(command: string): string | null {
  return SHELLS.find((s) => s.command === command)?.label ?? null;
}

// ---------------------------------------------------------------------------
// The dialog's card grids (Nocturne A4, 2026-09-10)
// ---------------------------------------------------------------------------
//
// DISPLAY tables over the vocabularies above. Since B5 every card maps to a
// real value — what a card cannot do is decided at RUNTIME by what the backend
// finds on its PATH (`GET /api/tools`), not by a hole in a table. An absent
// executable makes the card INERT: shown, never selectable, sub-line
// `NOT_INSTALLED`.

/** The hint an unavailable card carries instead of its sub-line. Plain words. */
export const NOT_INSTALLED = 'Not installed';

/**
 * The marks a tool can wear (part B12): the four agents' own logos, Phosphor's
 * terminal for a shell, and Phosphor's command key for anything else.
 * `ui/icons-tools.ts` holds one path per id.
 */
export type ToolIconId = 'claude' | 'codex' | 'gemini' | 'grok' | 'terminal' | 'command';

interface ToolCard {
  readonly id: string;
  readonly label: string;
  /** Vendor or kind, one plain word or two. */
  readonly sub: string;
  /**
   * The tool's mark in its tile (part B12: the real logo, one style for all;
   * `ui/icons-tools.ts`), decoration only (aria-hidden in the DOM).
   */
  readonly icon: ToolIconId;
  /** The kind this card launches. */
  readonly kind: LaunchKind;
}

/**
 * The Tool grid, two per row, three rows: the four agents, the plain terminal,
 * and the custom-command escape hatch (which used to be the `Other` segment of
 * the kind switch).
 */
export const TOOL_CARDS = [
  { id: 'claude', label: AGENT_LABEL, sub: 'Anthropic', icon: 'claude', kind: 'claude' },
  { id: 'codex', label: 'Codex', sub: 'OpenAI', icon: 'codex', kind: 'codex' },
  { id: 'gemini', label: 'Gemini CLI', sub: 'Google', icon: 'gemini', kind: 'gemini' },
  { id: 'grok', label: 'Grok', sub: 'xAI', icon: 'grok', kind: 'grok' },
  { id: 'terminal', label: 'Terminal', sub: 'Plain shell', icon: 'terminal', kind: 'terminal' },
  { id: 'other', label: 'Other', sub: 'Any command', icon: 'command', kind: 'other' },
] as const satisfies readonly ToolCard[];

interface ShellCard {
  readonly id: string;
  readonly label: string;
  /** Where the shell lives: `WSL` or `Windows`. */
  readonly sub: string;
  /** The SHELLS entry this card spawns. */
  readonly shell: ShellId;
}

/**
 * The Shell cards, one row of four — the SHELLS argv, byte for byte (the v3
 * handoff's `pwsh.exe` is not adopted). Their labels ARE the SHELLS labels, so
 * the card, the no-project tab title, the drawer and the history rows all say
 * the same name.
 */
export const SHELL_CARDS = [
  { id: 'bash', label: SHELLS[0].label, sub: 'WSL', shell: 'wsl' },
  { id: 'zsh', label: SHELLS[1].label, sub: 'WSL', shell: 'zsh' },
  { id: 'powershell', label: SHELLS[2].label, sub: 'Windows', shell: 'powershell' },
  { id: 'cmd', label: SHELLS[3].label, sub: 'Windows', shell: 'cmd' },
] as const satisfies readonly ShellCard[];

/**
 * Claude Code's fixed `Start from` options. `continue` is exactly the former
 * "Continue last conversation" checkbox (`--continue`); since B5 the select
 * also lists the project's own ended conversations AFTER these two, each
 * valued by its conversation id (`composeArgs`' `resumeId`).
 */
export const START_FROM = [
  { value: 'fresh', label: 'A fresh conversation' },
  { value: 'continue', label: 'The last conversation in this project' },
] as const;
export type StartFrom = (typeof START_FROM)[number]['value'];

/** True when `v` is one of the Start from values. */
export function isStartFrom(v: unknown): v is StartFrom {
  return typeof v === 'string' && START_FROM.some((s) => s.value === v);
}

/** Start from -> the `continueLast` bit `composeSpawn` reads. Unknown = fresh. */
export function continueFromStart(v: string): boolean {
  return v === 'continue';
}

// ---------------------------------------------------------------------------
// The other three agents (Nocturne B5, 2026-09-18)
// ---------------------------------------------------------------------------
//
// THE ONLY PLACE the per-tool CLI mapping lives. Everything above the dialog
// handles the ids and labels below; nothing else in `web/src` may spell a flag,
// a subcommand or a CLI value for these tools.
//
// Sources, all checked 2026-09-18 (`.claude/plans/nocturne/PLAN-B5.md`): `codex --help`
// (0.116.0 — the current 0.155 retired `untrusted`/`on-failure`, so only the
// two approval values valid in BOTH are used), `gemini --help` (0.60.0),
// docs.x.ai/build for Grok Build (NOT installed locally — its argv is from the
// docs and unverified on this machine).

/**
 * One option of a per-tool select: the id that reaches argv, the word shown,
 * and (Claude Code's pool only, D1) whether it sits under "Older models".
 */
export interface Choice {
  readonly id: string;
  readonly label: string;
  readonly older?: true;
}

/** One start-from option: the select's value, the words shown. */
interface StartChoice {
  readonly value: string;
  readonly label: string;
}

/** Everything one agent's controls offer, and what it cannot be told from here. */
interface ToolVocab {
  /** The executable the dialog spawns. */
  readonly command: string;
  readonly models: readonly Choice[];
  /** The model id that emits NOTHING (the CLI keeps its own default). */
  readonly modelNone: string;
  /** The model the select shows before anything is chosen (D1: Claude's is named). */
  readonly modelStart: string;
  /** Empty = this tool has no effort levels and the control is hidden. */
  readonly efforts: readonly Choice[];
  /** The effort id that emits NOTHING. */
  readonly effortNone: string;
  /**
   * Permission modes this tool cannot be told from here: the card stays shown
   * and inert, with `hint` as its sub-line (the A4 inert-card idiom).
   */
  readonly inertPerms: readonly { readonly mode: Perm; readonly hint: string }[];
  readonly starts: readonly StartChoice[];
}

/**
 * Codex model ids offered: the visible entries of Codex's own model catalog
 * (`codex-rs/models-manager/models.json` at rust-v0.179.0, 2026-12-22), newest
 * first. A model that leaves the catalog leaves this list and gets its name
 * into `RETIRED_CODEX_LABELS`.
 */
const CODEX_MODELS: readonly Choice[] = [
  { id: 'default', label: 'Default' },
  { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
  { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
  { id: 'gpt-6-astra', label: 'GPT-6 Astra' },
  { id: 'gpt-6-sol', label: 'GPT-6 Sol' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
  { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
  { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra' },
  { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' },
  { id: 'gpt-5.5', label: 'GPT-5.5' },
];

/**
 * Names for Codex models no longer offered. A history row or a running session
 * keeps the argv it was launched with, and must not start reading a raw id.
 */
const RETIRED_CODEX_LABELS: readonly [string, string][] = [
  ['gpt-5.4', 'GPT-5.4'],
  ['gpt-5.4-mini', 'GPT-5.4 Mini'],
];

/**
 * Codex reasoning levels, lowest first (`fitEffort` reads the order). No
 * `minimal`: no listed model has it. `persistent` (GPT-6.3 Astra only) is left
 * out on purpose.
 */
const CODEX_EFFORTS: readonly Choice[] = [
  { id: 'default', label: 'Default' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra high' },
  { id: 'max', label: 'Max' },
  { id: 'ultra', label: 'Ultra' },
];

/**
 * The levels a Codex model does NOT take, from the same catalog as
 * `CODEX_MODELS`; a model not named here (and `Default`) takes them all. Such
 * a pair is never offered or sent: by its source, Codex does not refuse it but
 * silently runs another level (Ultra on GPT-6 Luna becomes Medium) or passes it
 * on to the API as it is.
 */
const CODEX_MISSING_EFFORTS: ReadonlyMap<string, readonly string[]> = new Map([
  ['gpt-6-luna', ['ultra']],
  ['gpt-5.6-luna', ['ultra']],
  ['gpt-5.5', ['max', 'ultra']],
]);

const GEMINI_MODELS: readonly Choice[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'pro', label: 'Pro' },
  { id: 'flash', label: 'Flash' },
  { id: 'flash-lite', label: 'Flash Lite' },
];

const GROK_MODELS: readonly Choice[] = [
  { id: 'default', label: 'Default' },
  { id: 'grok-4.6', label: 'Grok 4.6' },
];

const GROK_EFFORTS: readonly Choice[] = [
  { id: 'default', label: 'Default' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
];

/** What a Grok card that cannot be set from here says instead of a sub-line. */
export const GROK_PERM_HINT = 'Grok switches this inside the session';

/** The four agents' whole control vocabulary, in ONE table. */
export const TOOLS: Record<AgentKind, ToolVocab> = {
  claude: {
    command: 'claude',
    models: CLAUDE_MODELS,
    modelNone: '',
    modelStart: MODEL_FALLBACK,
    efforts: EFFORTS.map((e) => ({ id: e, label: EFFORT_LABEL[e] })),
    effortNone: 'default',
    inertPerms: [],
    starts: [...START_FROM],
  },
  codex: {
    command: 'codex',
    models: CODEX_MODELS,
    modelNone: 'default',
    modelStart: 'default',
    efforts: CODEX_EFFORTS,
    effortNone: 'default',
    inertPerms: [],
    starts: [
      { value: 'fresh', label: 'A fresh session' },
      { value: 'last', label: 'The last session' },
      { value: 'pick', label: 'Pick an earlier session' },
    ],
  },
  gemini: {
    command: 'gemini',
    models: GEMINI_MODELS,
    modelNone: 'auto',
    modelStart: 'auto',
    efforts: [],
    effortNone: '',
    inertPerms: [],
    starts: [
      { value: 'fresh', label: 'A fresh session' },
      { value: 'last', label: 'The last session' },
    ],
  },
  grok: {
    command: 'grok',
    models: GROK_MODELS,
    modelNone: 'default',
    modelStart: 'default',
    efforts: GROK_EFFORTS,
    effortNone: 'default',
    inertPerms: [
      { mode: 'acceptEdits', hint: GROK_PERM_HINT },
      { mode: 'plan', hint: GROK_PERM_HINT },
    ],
    starts: [
      { value: 'fresh', label: 'A fresh session' },
      { value: 'last', label: 'The last session' },
    ],
  },
};

/**
 * EVERY model id any tool offers -> the word the dialog showed for it, built
 * from `TOOLS` so a table edit cannot leave the pane status bar or the sessions
 * drawer reading a raw CLI id (`gpt-6-astra`, `pro`, `grok-4.6`), plus Claude
 * Code's bare aliases (D1) and the Codex models no longer offered. Read through
 * `modelLabel` only. An id two tables share (`default`) carries the same label
 * in both, and the sentinel ids never reach argv anyway — both pinned by
 * `tests/ui/ui-launch-args.test.ts`.
 */
const MODEL_LABELS: ReadonlyMap<string, string> = new Map([
  ...Object.values(TOOLS).flatMap((v) => v.models.map((m): [string, string] => [m.id, m.label])),
  ...RETIRED_CODEX_LABELS,
  ...[...MODEL_ALIASES].map(([alias, a]): [string, string] => [alias, a.label]),
]);

/** True when `v` is one of the tool's model ids (the select's own vocabulary). */
export function isToolModel(kind: AgentKind, v: unknown): boolean {
  return typeof v === 'string' && TOOLS[kind].models.some((m) => m.id === v);
}

/** True when `v` is one of the tool's effort ids. */
export function isToolEffort(kind: AgentKind, v: unknown): boolean {
  return typeof v === 'string' && TOOLS[kind].efforts.some((e) => e.id === v);
}

/** The effort levels ONE model of a tool takes: the tool's list, minus what a Codex model lacks. */
export function effortsFor(kind: AgentKind, model: string): readonly Choice[] {
  const missing = kind === 'codex' ? CODEX_MISSING_EFFORTS.get(model) : undefined;
  const all = TOOLS[kind].efforts;
  return missing === undefined ? all : all.filter((e) => !missing.includes(e.id));
}

/**
 * The level that goes with a model: the wanted one when the model takes it,
 * else the highest it does take (Ultra on GPT-6 Luna -> Max). A value that is
 * no level of this tool at all is its `Default`. The effort select and the
 * Codex argv both read this, so they cannot disagree.
 */
export function fitEffort(kind: AgentKind, model: string, wanted: string): string {
  if (!isToolEffort(kind, wanted)) return TOOLS[kind].effortNone;
  const offered = effortsFor(kind, model);
  if (offered.some((e) => e.id === wanted)) return wanted;
  return offered.at(-1)?.id ?? TOOLS[kind].effortNone;
}

/** True when `v` is one of the tool's fixed start-from values. */
export function isToolStart(kind: AgentKind, v: unknown): boolean {
  return typeof v === 'string' && TOOLS[kind].starts.some((s) => s.value === v);
}

/**
 * Codex's approval + sandbox pair per permission mode. Two arguments, always
 * together: `codex --help` treats approval policy and sandbox as one decision,
 * and a half-set pair is a different mode than the card promises.
 */
const CODEX_PERM_ARGS: Record<Perm, readonly string[]> = {
  default: ['-a', 'on-request', '-s', 'read-only'],
  acceptEdits: ['-a', 'on-request', '-s', 'workspace-write'],
  plan: ['-a', 'never', '-s', 'read-only'],
  bypassPermissions: ['--dangerously-bypass-approvals-and-sandbox'],
};

/** Gemini's approval mode. Always ask IS its default and emits nothing. */
const GEMINI_PERM_ARGS: Record<Perm, readonly string[]> = {
  default: [],
  acceptEdits: ['--approval-mode', 'auto_edit'],
  plan: ['--approval-mode', 'plan'],
  bypassPermissions: ['--approval-mode', 'yolo'],
};

/**
 * Grok takes one approval flag and nothing else: the two middle modes are INERT
 * cards (they are switched inside the session), so they emit nothing even if a
 * value were smuggled past the dialog.
 */
const GROK_PERM_ARGS: Record<Perm, readonly string[]> = {
  default: [],
  acceptEdits: [],
  plan: [],
  bypassPermissions: ['--always-approve'],
};

/**
 * Codex argv, fixed order: model, approval+sandbox, reasoning effort, then the
 * start-from tail. The tail is a SUBCOMMAND, so every option has to precede it
 * (`codex -m x -a … resume --last`).
 */
export function composeCodexArgs(
  model: string,
  perm: Perm,
  effort: string,
  start: string,
): string[] {
  const args: string[] = [];
  if (model !== TOOLS.codex.modelNone && isToolModel('codex', model)) args.push('-m', model);
  args.push(...CODEX_PERM_ARGS[perm]);
  const level = fitEffort('codex', model, effort);
  if (level !== TOOLS.codex.effortNone) args.push('-c', `model_reasoning_effort=${level}`);
  if (start === 'last') args.push('resume', '--last');
  else if (start === 'pick') args.push('resume');
  return args;
}

/** Gemini CLI argv, fixed order: model, approval mode, then the start-from tail. */
export function composeGeminiArgs(model: string, perm: Perm, start: string): string[] {
  const args: string[] = [];
  if (model !== TOOLS.gemini.modelNone && isToolModel('gemini', model)) args.push('-m', model);
  args.push(...GEMINI_PERM_ARGS[perm]);
  if (start === 'last') args.push('-r', 'latest');
  return args;
}

/** Grok argv, fixed order: model, approval flag, effort, then the start-from tail. */
export function composeGrokArgs(
  model: string,
  perm: Perm,
  effort: string,
  start: string,
): string[] {
  const args: string[] = [];
  if (model !== TOOLS.grok.modelNone && isToolModel('grok', model)) args.push('-m', model);
  args.push(...GROK_PERM_ARGS[perm]);
  if (effort !== TOOLS.grok.effortNone && isToolEffort('grok', effort)) {
    args.push('--effort', effort);
  }
  if (start === 'last') args.push('--continue');
  return args;
}

/** Everything the dialog's controls hold, in one bag — the input to `composeSpawn`. */
export interface LaunchForm {
  kind: LaunchKind;
  /** claude only */
  model: string;
  perm: Perm;
  continueLast: boolean;
  effort: Effort;
  /** terminal only */
  shell: ShellId;
  /** other only — the raw line the user typed */
  customLine: string;
  /**
   * claude only — ONE conversation of this project, chosen in Start from.
   * Emits `--resume <id>` in place of `--continue` (B5).
   */
  resumeId?: string;
  /** codex / gemini / grok — the model id each one's select holds. */
  codexModel?: string;
  geminiModel?: string;
  grokModel?: string;
  /** codex / grok — the effort id each one's select holds (Gemini has none). */
  codexEffort?: string;
  grokEffort?: string;
  /** codex / gemini / grok — the Start from value (claude uses the two above). */
  start?: string;
}

/**
 * THE composition path for every kind — `currentSpawn()` in launch.ts reads
 * only this, and its output IS the POST /api/sessions body. `composeArgs`
 * stays the claude argv composer underneath, and each B5 agent has exactly one
 * composer beside it; no kind grows a second vocabulary. null = nothing to
 * spawn (a blank custom line).
 */
export function composeSpawn(f: LaunchForm): SpawnSpec | null {
  if (f.kind === 'terminal') return shellSpawn(f.shell);
  if (f.kind === 'other') return parseCustomCommand(f.customLine);
  if (f.kind === 'codex') {
    return {
      command: TOOLS.codex.command,
      args: composeCodexArgs(
        f.codexModel ?? TOOLS.codex.modelNone,
        f.perm,
        f.codexEffort ?? TOOLS.codex.effortNone,
        f.start ?? 'fresh',
      ),
    };
  }
  if (f.kind === 'gemini') {
    return {
      command: TOOLS.gemini.command,
      args: composeGeminiArgs(f.geminiModel ?? TOOLS.gemini.modelNone, f.perm, f.start ?? 'fresh'),
    };
  }
  if (f.kind === 'grok') {
    return {
      command: TOOLS.grok.command,
      args: composeGrokArgs(
        f.grokModel ?? TOOLS.grok.modelNone,
        f.perm,
        f.grokEffort ?? TOOLS.grok.effortNone,
        f.start ?? 'fresh',
      ),
    };
  }
  return {
    command: TOOLS.claude.command,
    args: composeArgs(f.model, f.perm, f.continueLast, f.effort, f.resumeId),
  };
}

/**
 * Was this session launched to continue the last conversation (the New session
 * dialog's Start from "The last conversation in this project")? Reads the argv
 * the server recorded (both spellings the CLI accepts). Used by the restart
 * confirmation, which owes the user a footnote for exactly these sessions:
 * they were never pinned to one conversation id, so resuming them lands on
 * whatever their project's latest conversation is by then.
 *
 * Lives HERE and not in the confirmation because this file is the one place
 * that is allowed to know argv spellings (see the copy rule above).
 */
export function hasContinueFlag(args: readonly string[]): boolean {
  return args.includes('--continue') || args.includes('-c');
}

/**
 * The other three agents by BASENAME, the same rule `isClaudeCommand` applies —
 * a session launched as `/usr/local/bin/codex` is Codex, and printing its path
 * would put a command in UI chrome. A Map, not an object: a command named
 * `toString` must not find a label on Object.prototype.
 */
const TOOL_LABELS: ReadonlyMap<string, string> = new Map(
  AGENT_KINDS.map((k) => [
    TOOLS[k].command,
    TOOL_CARDS.find((c) => c.kind === k)?.label ?? AGENT_LABEL,
  ]),
);

/**
 * A session's command as the UI says it: the ONE known agent reads as its
 * product name, a shell the launch dialog can compose reads as that shell's
 * name (2026-09-08), and anything else is echoed exactly as the user typed it
 * in the custom-command field. Inventing a display name for an arbitrary
 * command would be a lie about what is running.
 *
 * Lives here — with `AGENT_LABEL` and `shellLabel`, the two tables it reads —
 * so it is pure vocabulary with no DOM in its import graph (the sessions
 * drawer, the settings panel and the restart notice all name sessions, and a
 * second table would be a second place for the literal command name to leak
 * into UI chrome: PROJECT-SCOPE copy rule, 2026-07-25).
 */
export function commandLabel(command: string): string {
  // An agent is recognised by its BASENAME, the same rule
  // `isClaudeCommand` / statusline-model.ts apply — a session launched as
  // `/usr/local/bin/claude` is the known agent, and printing its path would put
  // a command in UI chrome.
  return TOOL_LABELS.get(commandBase(command)) ?? shellLabel(command) ?? command;
}

/**
 * A session's display name. A session launched without a title carries the
 * raw command as its title (server/sessions.ts), and a command name is not UI
 * copy — so that case is named through `commandLabel`. A title the user (or
 * the server) set is kept as it is; it is shown through `textContent` only.
 * The settings relaunch notice and the restart confirmation both name
 * sessions this way (Quality Q11: they carried the same expression twice).
 */
export function sessionName(s: { title: string; command: string }): string {
  return s.title === s.command ? commandLabel(s.command) : s.title;
}

/**
 * The mark a session wears (part B12), from what it already carries: its
 * command. The same basename rule `commandLabel` applies — an agent is its
 * own logo, one of this app's shells (exact command, as `shellLabel`) is the
 * terminal, and anything else a user typed is `command`: an icon is a claim
 * about what runs, and guessing one for an unknown program would be a lie.
 */
export function toolIconFor(command: string): ToolIconId {
  const base = commandBase(command);
  for (const k of AGENT_KINDS) {
    if (TOOLS[k].command === base) return TOOL_CARDS.find((c) => c.kind === k)?.icon ?? 'command';
  }
  return shellLabel(command) !== null ? 'terminal' : 'command';
}

/** Project defaultMode → dialog permission: `skip-permissions` maps to bypass; otherwise no override. */
export function permFromDefaultMode(mode: PermissionMode | undefined): Perm | null {
  return mode === 'skip-permissions' ? 'bypassPermissions' : null;
}

// ---------------------------------------------------------------------------
// Launch-dialog pre-selection + precedence
// ---------------------------------------------------------------------------

/** True when `v` is one of the app's four permission modes (not the CLI names). */
export function isPerm(v: unknown): v is Perm {
  return isClaudePermissionMode(v);
}

/** True when `v` is one of Claude Code's pool ids (a bare alias is not). */
export function isModelId(v: unknown): v is string {
  return typeof v === 'string' && CLAUDE_MODELS.some((m) => m.id === v);
}

/** True when `v` is one of the effort levels (incl. the `default` sentinel). */
export function isEffort(v: unknown): v is Effort {
  return typeof v === 'string' && (EFFORTS as readonly string[]).includes(v);
}

/**
 * A stored model preference -> the pool id it means: a pool id is itself, a
 * bare alias is today's newest of its family (`opus` -> `claude-opus-5-6`),
 * and anything else (absent, unknown, a retired id) falls back to
 * `MODEL_FALLBACK`. The per-launch choice always beats it — the launch dialog
 * layers this under what the user changed by hand (`launch-prefs-model.ts`).
 */
export function resolveModel(projectModel: string | undefined): string {
  return poolModel(projectModel) ?? MODEL_FALLBACK;
}

/** A stored model -> its pool id (a bare alias = its family's newest), or undefined for anything else. */
export function poolModel(stored: string | undefined): string | undefined {
  if (isModelId(stored)) return stored;
  return stored !== undefined ? MODEL_ALIASES.get(stored)?.id : undefined;
}

/**
 * A project's permission preference: `defaultPerm` (D1) wins; else the legacy
 * two-value `defaultMode` (`skip-permissions` -> bypass, `standard` asserts
 * nothing); else Always ask.
 */
export function resolvePerm(
  projectPerm: ClaudePermissionMode | undefined,
  projectMode: PermissionMode | undefined,
): Perm {
  return isPerm(projectPerm) ? projectPerm : (permFromDefaultMode(projectMode) ?? 'default');
}

/** A project's effort preference, or the `default` sentinel (emits nothing). */
export function resolveEffort(projectEffort: ProjectEffort | undefined): Effort {
  return isEffort(projectEffort) ? projectEffort : 'default';
}
