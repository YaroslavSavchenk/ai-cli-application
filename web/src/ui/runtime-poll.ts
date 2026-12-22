/**
 * `GET /api/runtime` — the one place that asks it and hands the answer to the
 * app (Quality Q18, `.claude/plans/quality/PLAN-Q18.md`; it was asked in three
 * places before). Boot (`main.ts`), the answered update check
 * (`./update-check.ts`), a Claude launch (`./session-start.ts`) and the poll
 * below all go through `readRuntime`.
 *
 * THE POLL. Every 30 s while the page is visible: "newer code is on disk" is
 * a minute-scale fact, deliberately not folded into the 3 s session poll.
 * Every second while Claude Code is being checked or installed, because a
 * message stands on screen for it and a launch may be waiting — and then also
 * in a hidden window, or the session would only start when the user looks.
 * A backend that stops answering then takes that state with it: nobody knows
 * any more what the install does, so the message goes and the poll is back to
 * 30 s until an answer comes.
 */
import type { RuntimeStatusResponse } from '../../../shared/protocol.ts';
import * as api from '../api.ts';
import { logCaught } from '../log-caught.ts';
import * as st from '../state.ts';
import { claudeUpdate } from './claude-notice-model.ts';
import { isBusyState, isLost } from './session-start-model.ts';
import { applyRuntime } from './update.ts';

const IDLE_MS = 30_000;
const TICK_MS = 1_000;
/** A question without an answer for this long no longer holds back the next. */
const ANSWER_MAX_MS = 5_000;

/** Numbered questions: an answer that is overtaken by a later one is dropped. */
let asked = 0;
let applied = 0;
let askedAt = Number.NEGATIVE_INFINITY;
let answeredAt = Number.NEGATIVE_INFINITY;
let asksSinceAnswer = 0;
/** The last question that ended, with an answer or an error. */
let ended = 0;

/** Ask now and apply the answer. Rejects as the request does. */
export async function readRuntime(): Promise<RuntimeStatusResponse> {
  const mine = ++asked;
  askedAt = performance.now();
  asksSinceAnswer++;
  let r: RuntimeStatusResponse;
  try {
    r = await api.getRuntime();
  } finally {
    ended = Math.max(ended, mine);
  }
  answeredAt = performance.now();
  asksSinceAnswer = 0;
  if (mine > applied) {
    applied = mine;
    st.setRuntime(r);
    applyRuntime();
  }
  return r;
}

/** How old the last answer is, and how many questions went out since. */
export function runtimeAge(): { ms: number; asks: number } {
  return { ms: performance.now() - answeredAt, asks: asksSinceAnswer };
}

interface PollDeps {
  /** The page was taken over, or a restart it asked for is running. */
  blocked(): boolean;
  /** A launch waits for the answer (`./session-start.ts`). */
  waiting(): boolean;
}

/** Start the poll. Answers "ask now", for a window that comes back to view. */
export function initRuntimePoll(deps: PollDeps): () => void {
  const ask = (): void => {
    if (deps.blocked()) return;
    if (document.visibilityState !== 'visible' && !deps.waiting()) return;
    readRuntime().catch((err: unknown) => {
      logCaught('runtime poll', err);
      // The session poll already owns the reachable/offline readout; a missed
      // answer is simply asked again.
    });
  };
  window.setInterval(() => {
    if (deps.blocked()) return;
    const now = performance.now();
    const installing = (): boolean => isBusyState(claudeUpdate(st.state.claude).state);
    if (installing() && isLost(now - answeredAt, asksSinceAnswer)) st.forgetClaude();
    const busy = deps.waiting() || installing();
    if (ended < asked && now - askedAt < ANSWER_MAX_MS) return;
    if (busy || now - askedAt >= IDLE_MS) ask();
  }, TICK_MS);
  return ask;
}
