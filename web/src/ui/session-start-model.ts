/**
 * When a Claude launch waits for the install of a newer Claude Code, and for
 * how long at most — the pure rules behind `./session-start.ts` (Quality Q18,
 * `.claude/plans/quality/PLAN-Q18.md` § Defaults, "Waiting is the browser's
 * job"). No DOM, no state, no I/O.
 */
import { isClaudeCommand, type HistoryEntry } from '../../../shared/protocol.ts';
import type { ClaudeUpdateState } from '../../../shared/protocol-runtime.ts';
import type { LayoutSnapshot } from './resume-layout-model.ts';

/** An answer older than this is asked again right before a Claude launch. */
export const FRESH_MS = 3_000;
/** How long that question may hold the launch: a backend that hangs must not. */
export const READ_MAX_MS = 2_000;
/** The server's first check takes 5 s at most; past this the answer is stale. */
export const CHECKING_MAX_MS = 8_000;
/** The server ends an install after 10 minutes; one more covers its last probe. */
export const WAIT_MAX_MS = 11 * 60_000;
/** Not one answer for this long, and at least `LOST_ASKS` questions: the backend is gone. */
export const LOST_MS = 10_000;
/** Without a count a laptop waking from sleep would look like a dead backend. */
export const LOST_ASKS = 3;

/** The two states a Claude launch waits for. */
export function isBusyState(state: ClaudeUpdateState): boolean {
  return state === 'checking' || state === 'installing';
}

/** Has the backend stopped answering? */
export function isLost(silentMs: number, asks: number): boolean {
  return silentMs >= LOST_MS && asks >= LOST_ASKS;
}

/** What the wait knows at one moment. */
export interface WaitFacts {
  state: ClaudeUpdateState;
  waitedMs: number;
  /** Since the last answer of the backend, and the questions sent since. */
  silentMs: number;
  asks: number;
}

/**
 * Why the wait is over, or null while it goes on. Every reason STARTS the
 * session: with a dead backend the start itself fails at once, with the
 * sentence each launch path already has.
 */
export function waitOver(f: WaitFacts): 'ready' | 'lost' | 'too long' | null {
  if (isLost(f.silentMs, f.asks)) return 'lost';
  if (!isBusyState(f.state)) return 'ready';
  if (f.waitedMs >= (f.state === 'checking' ? CHECKING_MAX_MS : WAIT_MAX_MS)) return 'too long';
  return null;
}

/**
 * Does the resume after a WSL stop bring back a Claude session? The server
 * resumes them in one request and its notice carries only a count, so the
 * answer is read from the sessions the stored tabs name and their history
 * entries. False only when that accounts for all of them and none is Claude:
 * a wait that was not needed costs less than Claude on the old version.
 */
export function resumesClaude(snapshot: LayoutSnapshot, sessions: number, history: readonly HistoryEntry[]): boolean {
  const ids = new Set(snapshot.views.flatMap((v) => v.slots.filter((s) => s.kind === 'session').map((s) => s.id)));
  const known = history.filter((h) => ids.has(h.sessionId));
  return known.length < sessions || known.some((h) => isClaudeCommand(h.command));
}
