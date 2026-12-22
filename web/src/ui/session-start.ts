/**
 * The door every session start goes through — New session, a history resume,
 * a pane's `Start it again`, and the resume after WSL stopped — and the one
 * home of the wait for Claude Code (Quality Q18,
 * `.claude/plans/quality/PLAN-Q18.md` § Decided 1). No other module calls the
 * three requests below; `tests/ui/ui-session-start.test.ts` holds that.
 *
 * A Claude session waits while a newer Claude Code is being checked for or
 * installed, then starts by itself, once — also when the install failed. Any
 * other command starts at once. The rules and the bounds are
 * `./session-start-model.ts`; what the user sees, `Start now` and `Cancel`
 * are the card in `./claude-notice.ts`, one for all waits together, so the
 * app stays usable and nothing looks frozen.
 *
 * THE KEYBOARD. An install takes minutes. When the user has typed or clicked
 * since the wait began, the caller is told so (`movedOn`) and opens the
 * session without taking the keyboard: the next keys belong to what the user
 * is doing now, not to a new Claude session.
 */
import { isClaudeCommand } from '../../../shared/protocol.ts';
import type {
  CreateSessionRequest,
  HistoryEntry,
  ResumeHistoryRequest,
  SessionInfo,
} from '../../../shared/protocol.ts';
import * as api from '../api.ts';
import { log } from '../log.ts';
import { logCaught } from '../log-caught.ts';
import * as st from '../state.ts';
import { claudeUpdate } from './claude-notice-model.ts';
import type { LayoutSnapshot } from './resume-layout-model.ts';
import { readRuntime, runtimeAge } from './runtime-poll.ts';
import { FRESH_MS, READ_MAX_MS, isBusyState, resumesClaude, waitOver } from './session-start-model.ts';

interface StartOpts {
  /** One wait per key: a second press while the first one waits does nothing. */
  key: string;
  /** The start waits from here on: put away what would look frozen. */
  onWait?(): void;
  /** Asked when the wait ends: false = what this start was for is gone. */
  wanted?(): boolean;
}

/** A session that started. */
interface Started<T> {
  value: T;
  /** It started by itself while the user was busy elsewhere. */
  movedOn: boolean;
}

interface Wait {
  sessions: number;
  since: number;
  end(how: 'start' | 'now' | 'cancel'): void;
}

const waits = new Set<Wait>();
const keys = new Set<string>();
let inputAt = 0;
let timer: number | null = null;
let changed: () => void = () => {};
let subscribed = false;

/** How many sessions wait. */
export function waitingSessions(): number {
  let n = 0;
  for (const w of waits) n += w.sessions;
  return n;
}

/** Call `fn` whenever that number changes. One listener: the card. */
export function onWaitingChange(fn: () => void): void {
  changed = fn;
}

/** `Start now`: with the Claude Code that is installed at this moment. */
export function startWaitingNow(): void {
  log.info(`start: started by hand while waiting, sessions=${waitingSessions()}`);
  for (const w of [...waits]) w.end('now');
}

export function cancelWaiting(): void {
  log.info(`start: cancelled while waiting, sessions=${waitingSessions()}`);
  for (const w of [...waits]) w.end('cancel');
}

const noteInput = (): void => {
  inputAt = performance.now();
};

function look(): void {
  // Our own restart: the backend is away on purpose, and the page reloads.
  if (st.state.restarting) return;
  const state = claudeUpdate(st.state.claude).state;
  const { ms, asks } = runtimeAge();
  for (const w of [...waits]) {
    const over = waitOver({ state, waitedMs: performance.now() - w.since, silentMs: ms, asks });
    if (over === null) continue;
    log.info(`start: the wait for Claude Code is over (${over}, ${state}) after ${Math.round(performance.now() - w.since)}ms`);
    w.end('start');
  }
}

function wait(sessions: number): Promise<'start' | 'now' | 'cancel'> {
  if (!subscribed) {
    subscribed = true; // state.ts has no unsubscribe
    st.subscribe((kind) => {
      if (kind === 'conn') look();
    });
  }
  return new Promise((resolve) => {
    const w: Wait = {
      sessions,
      since: performance.now(),
      end(how) {
        if (!waits.delete(w)) return;
        if (waits.size === 0) {
          window.clearInterval(timer ?? undefined);
          window.removeEventListener('keydown', noteInput, true);
          window.removeEventListener('pointerdown', noteInput, true);
        }
        resolve(how);
        changed();
      },
    };
    waits.add(w);
    if (waits.size === 1) {
      timer = window.setInterval(look, 1_000);
      window.addEventListener('keydown', noteInput, true);
      window.addEventListener('pointerdown', noteInput, true);
    }
    changed();
  });
}

/** Has a Claude launch to wait right now? Asks again first when the last answer is old. */
async function mustWait(): Promise<boolean> {
  if (runtimeAge().ms > FRESH_MS) {
    const read = await Promise.race([
      readRuntime().then(
        () => true,
        (err: unknown) => {
          logCaught('start: runtime', err);
          return false;
        },
      ),
      new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), READ_MAX_MS)),
    ]);
    // No answer: an old `checking` must not hold the launch, and with the
    // backend gone the start itself says so at once.
    if (!read) return false;
  }
  return isBusyState(claudeUpdate(st.state.claude).state);
}

/**
 * `run` the start when it may run; null when the user cancelled it, or it is
 * no longer wanted. `claude` as a function is a question worth asking only
 * when there is something to wait for.
 */
async function start<T>(
  claude: boolean | (() => Promise<boolean>),
  sessions: number,
  opts: StartOpts,
  run: () => Promise<T>,
): Promise<Started<T> | null> {
  if (keys.has(opts.key)) return null;
  keys.add(opts.key);
  try {
    let movedOn = false;
    if (claude !== false && (await mustWait()) && (claude === true || (await claude()))) {
      log.info(`start: waiting for Claude Code (${claudeUpdate(st.state.claude).state}), sessions=${sessions}`);
      const since = performance.now();
      const over = wait(sessions);
      opts.onWait?.();
      const how = await over;
      if (how === 'cancel' || opts.wanted?.() === false) return null;
      movedOn = how === 'start' && inputAt > since;
    }
    return { value: await run(), movedOn };
  } finally {
    keys.delete(opts.key);
  }
}

export function createSession(req: CreateSessionRequest, opts: StartOpts): Promise<Started<SessionInfo> | null> {
  return start(isClaudeCommand(req.command), 1, opts, () => api.createSession(req));
}

export function resumeHistory(
  entry: HistoryEntry,
  dims: ResumeHistoryRequest,
  opts: StartOpts,
): Promise<Started<SessionInfo> | null> {
  return start(isClaudeCommand(entry.command), 1, opts, () => api.resumeHistory(entry.id, dims));
}

/** Every session of the previous run, in the server's one request. */
export function resumePreviousExit(
  snapshot: LayoutSnapshot,
  sessions: number,
  opts: StartOpts,
): Promise<Started<unknown> | null> {
  const hasClaude = async (): Promise<boolean> => {
    try {
      return resumesClaude(snapshot, sessions, await api.getHistory());
    } catch (err) {
      logCaught('start: session history', err);
      return true;
    }
  };
  return start(hasClaude, sessions, opts, () => api.resumePreviousExit());
}
