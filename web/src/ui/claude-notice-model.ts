/**
 * The one card about Claude Code in the toast stack, its Settings fact and the
 * pane's early-exit banner — the rules and every sentence (Nocturne D6,
 * `.claude/plans/nocturne/PLAN-D6.md`; the install, the wait and the end of
 * the "newer than tested" notice: Quality Q18,
 * `.claude/plans/quality/PLAN-Q18.md`). The DOM halves: `./claude-notice.ts`
 * (the card), `./settings-service.ts` (the fact, through `runtimeFacts()`),
 * `./panes-status.ts` (the banner).
 *
 * Pure: no DOM, no state, no I/O. Every rule reads the server's verdict
 * (`ClaudeStatus.compat` and `.update`) and never re-derives it from the
 * version text.
 */
import { compareClaudeVersion } from '../../../shared/claude-compat.ts';
import type { ClaudeStatus, ClaudeUpdateStatus } from '../../../shared/protocol-runtime.ts';
import type { EarlyExit } from '../../../shared/protocol.ts';

/** What the card offers beside its text. */
interface CardAction<A extends string> {
  label: string;
  act: A;
}

/** One state of the card. */
export interface ClaudeCard {
  kind: 'checking' | 'installing' | 'failed' | 'older' | 'available' | 'done';
  /** What the card is about: a new key is a new message, the same one is not said again. */
  key: string;
  /** Danger only for a Claude Code whose launches will fail. */
  danger: boolean;
  /** Something is running: the app's one spinner, never a figure we do not have. */
  busy: boolean;
  title: string;
  /** '' = no line. */
  body: string;
  /** The server's own line on why an install failed; '' = none. */
  reason: string;
  /** The quiet button. */
  quiet: CardAction<'hide' | 'cancel'> | null;
  /** The accent button. */
  go: CardAction<'install' | 'start'> | null;
  /** × hides it. Not while sessions wait: `Cancel` is what that would mean. */
  closable: boolean;
}

/** What the card needs to know beside the server's answer. */
export interface CardFacts {
  /** Sessions waiting to start (`./session-start.ts`). */
  waiting: number;
  /** The version whose "too old" notice the user hid (`UiPrefs.claudeNoticeHidden`). */
  hidden: string | undefined;
  /** An install this page saw end: the version, and whether Claude sessions were open then. */
  done: { version: string; open: boolean } | null;
}

/** The pane banner's lead on an early exit (D6 phase 3). */
export const EARLY_EXIT_LEAD = 'Claude Code stopped right after it started';

/** The card's line when the install could not even be asked for. */
export const INSTALL_NOT_STARTED = 'The install could not be started. Try again.';

/** The install button, on the card and in Settings. */
export const INSTALL_LABEL = 'Install';

/** The server's install state; `off` before the first answer. */
export function claudeUpdate(claude: ClaudeStatus | null): ClaudeUpdateStatus {
  return claude?.update ?? { state: 'off', latest: null, error: null };
}

/** Is there a newer Claude Code the server can install? (D6 "too old" and Settings ask it too.) */
export function canInstallClaude(claude: ClaudeStatus | null): boolean {
  const { state } = claudeUpdate(claude);
  return state === 'available' || state === 'failed';
}

const NAME = 'Claude Code';
const named = (version: string | null): string => (version === null ? NAME : `${NAME} ${version}`);

/** `Your session starts …` for the one the user just asked for, a count for more. */
function startsWhen(sessions: number, when: string): string {
  return sessions === 1 ? `Your session starts ${when}.` : `${sessions} sessions start ${when}.`;
}

/** The "too old" notice (D6), or null: another verdict, or hidden for this version. */
function tooOld(claude: ClaudeStatus | null, hidden: string | undefined): string | null {
  if (claude === null || claude.compat !== 'older') return null;
  return claude.version === hidden ? null : claude.version;
}

/**
 * The one card about Claude Code, or null for none. First what is happening
 * now, then what went wrong, then what the user could do. `checking`,
 * `current` and `off` say nothing by themselves (Quality Q18).
 */
export function claudeCard(claude: ClaudeStatus | null, f: CardFacts): ClaudeCard | null {
  const { state, latest, error } = claudeUpdate(claude);
  const base = { danger: false, busy: false, body: '', reason: '', quiet: null, go: null, closable: true };
  if (state === 'installing' || (state === 'checking' && f.waiting > 0)) {
    const installing = state === 'installing';
    const waits = f.waiting > 0;
    return {
      ...base,
      kind: state,
      key: `${state} ${latest ?? ''}`,
      busy: true,
      title: installing ? `${named(latest)} is being installed` : `Checking for a newer ${NAME}`,
      body: waits
        ? startsWhen(f.waiting, installing ? 'when it is done' : 'in a moment')
        : `New ${NAME} sessions wait until it is done.`,
      quiet: waits ? { label: 'Cancel', act: 'cancel' } : null,
      go: waits ? { label: 'Start now', act: 'start' } : null,
      closable: !waits,
    };
  }
  // The check decides within seconds what the "too old" notice can offer.
  if (state === 'checking') return null;
  const old = tooOld(claude, f.hidden);
  const oldLine = `${named(old)} is older than this app needs (${claude?.min ?? ''}).`;
  if (state === 'failed') {
    return {
      ...base,
      kind: 'failed',
      key: `failed ${latest ?? ''} ${error ?? ''}`,
      danger: old !== null,
      title: `${named(latest)} was not installed`,
      body: old !== null ? oldLine : claude?.version == null ? '' : `You still have ${claude.version}.`,
      reason: error ?? '',
      go: { label: 'Try again', act: 'install' },
    };
  }
  if (old !== null) {
    const next = state === 'available' && latest !== null;
    return {
      ...base,
      kind: 'older',
      key: `older ${old}`,
      danger: true,
      title: `${NAME} is too old`,
      body: next ? `${oldLine} Version ${latest} is available.` : `${oldLine} Update ${NAME}.`,
      quiet: { label: 'Hide', act: 'hide' },
      go: next ? { label: INSTALL_LABEL, act: 'install' } : null,
    };
  }
  if (state === 'available') {
    return {
      ...base,
      kind: 'available',
      key: `available ${latest ?? ''}`,
      title: `${named(latest)} is available`,
      body: claude?.version == null ? '' : `You have ${claude.version}.`,
      quiet: { label: 'Later', act: 'hide' },
      go: { label: INSTALL_LABEL, act: 'install' },
    };
  }
  if (f.done !== null) {
    return {
      ...base,
      kind: 'done',
      key: `done ${f.done.version}`,
      title: `${named(f.done.version)} is installed`,
      body: f.done.open ? 'Open sessions keep the old version until you start them again.' : '',
    };
  }
  return null;
}

/**
 * The version an install brought, when `next` is the answer that ends one.
 * `failed` is not an end that brought anything, and a page opened after the
 * install never saw it and says nothing.
 */
export function installDone(prev: ClaudeStatus | null, next: ClaudeStatus | null): string | null {
  if (claudeUpdate(prev).state !== 'installing') return null;
  const { state } = claudeUpdate(next);
  return state === 'current' || state === 'available' ? (next?.version ?? null) : null;
}

/**
 * Whether an early exit must drop `claudeNoticeHidden`: a dead launch is new
 * evidence for a "too old" notice the user hid, so it comes back. No other
 * verdict has a notice to bring back, and then no write goes out for nothing.
 */
export function clearsHiddenOnEarlyExit(claude: ClaudeStatus | null, hidden: string | undefined): boolean {
  return hidden !== undefined && claude?.compat === 'older';
}

/**
 * Whether an early exit is new evidence: the session was created after this
 * page loaded (both epoch ms). Every attach replays the exit of a session that
 * died before — after a reload or a reconnect — and that is no news. NaN (no
 * readable `createdAt`) is never new.
 */
export function earlyExitIsNew(createdAtMs: number, pageLoadedAtMs: number): boolean {
  return createdAtMs > pageLoadedAtMs;
}

/**
 * The Background service fact, or null for no fact at all. Null before the
 * runtime is read AND for `unknown` with no text: the wire cannot tell "the
 * probe has not answered yet" from "it timed out or printed nothing", so a
 * `checking…` there could stand forever after a timeout — saying nothing is
 * the one honest answer for both.
 */
export function claudeFact(claude: ClaudeStatus | null): string | null {
  if (claude === null) return null;
  if (claude.compat === 'missing') return 'Claude Code not found';
  if (claude.version === null) return null;
  if (claude.compat === 'unknown') return `Claude Code: ${claude.version}`;
  const { state, latest } = claudeUpdate(claude);
  if (latest === null || compareClaudeVersion(latest, claude.version) <= 0) return named(claude.version);
  return `${named(claude.version)} (${state === 'installing' ? `installing ${latest}` : `latest is ${latest}`})`;
}

/**
 * The exited banner's two parts: the lead sentence and Claude Code's own line
 * (null when there is none to show). Without `early` the lead is the banner
 * every exit has always had, `Finished, code N`, unchanged.
 */
export function exitNote(exitCode: number, early: EarlyExit | null | undefined): { lead: string; line: string | null } {
  if (early === null || early === undefined) return { lead: `Finished, code ${exitCode}`, line: null };
  return early.line === ''
    ? { lead: EARLY_EXIT_LEAD, line: null }
    : { lead: `${EARLY_EXIT_LEAD}:`, line: early.line };
}
