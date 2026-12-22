/**
 * Quality Q18 — the start door (`web/src/ui/session-start.ts`): which starts
 * wait for Claude Code, that a wait ends by itself and starts the session
 * once, and that it can never hang (`.claude/plans/quality/PLAN-Q18.md`
 * § Test gate, "Browser").
 *
 * The real door and the real runtime reader (`web/src/ui/runtime-poll.ts`) on
 * the DOM double; `../api.ts`, `../state.ts`, `../log.ts` and `./update.ts` are
 * stubbed. The clock is a mocked `performance.now`; the window timers are
 * recorded by the double and fired by hand.
 *
 * The last test reads source text: that no other module starts a session is a
 * rule about calls that do NOT exist, which no behaviour can show.
 *
 * NOT claimed: what the card shows (`tests/ui/ui-claude-notice.test.ts`), what
 * each caller does with the session (the launch dialog, Sessions panel, pane
 * and previous-exit tests); a real backend.
 */
import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, relative } from 'node:path';
import type { ClaudeUpdateState } from '../../shared/protocol-runtime.ts';
import { dispatch, installDom } from '../helpers/fake-dom.ts';
import { drainMicrotasks, filesUnder, projectRoot } from '../helpers/helpers.ts';

const dom = installDom();
const H = {
  claude: null as unknown,
  /** What GET /api/runtime does next. */
  answer: (() => Promise.resolve({ claude: H.claude })) as () => Promise<unknown>,
  reads: 0,
  posts: [] as string[],
  subscribers: [] as ((kind: string) => void)[],
  state: { restarting: false },
};
(globalThis as unknown as Record<string, unknown>).__ssHarness = H;

const STUB_SRC: Record<string, string> = {
  api: `
    const H = globalThis.__ssHarness;
    export class ApiError extends Error {}
    export function getRuntime() { H.reads++; return H.answer(); }
    export async function createSession(req) { H.posts.push('new ' + req.command); return { id: 's' + H.posts.length }; }
    export async function resumeHistory(id, dims) { H.posts.push('resume ' + id); return { id: 's' + H.posts.length }; }
    export async function getHistory() { return []; }
    export async function resumePreviousExit() { H.posts.push('previous'); return {}; }`,
  state: `
    const H = globalThis.__ssHarness;
    export const state = { get claude() { return H.claude; }, get restarting() { return H.state.restarting; } };
    export function setRuntime(r) { H.claude = r.claude; for (const fn of H.subscribers) fn('conn'); }
    export function forgetClaude() { H.claude = null; for (const fn of H.subscribers) fn('conn'); }
    export function subscribe(fn) { H.subscribers.push(fn); }`,
  log: `
    const noop = () => {};
    export const log = { debug: noop, info: noop, warn: noop, error: noop };
    export function formatError(e) { return String(e); }`,
  update: `export function applyRuntime() {}`,
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/\/web\/src\/ui\/(?:session-start|runtime-poll)\.ts$/.test(context.parentURL ?? '')) {
      const m = /^\.\.?\/(api|state|log|update)\.ts$/.exec(specifier);
      if (m !== null) return { url: `ss-stub:${m[1] as string}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('ss-stub:')) {
      return { format: 'module', source: STUB_SRC[url.slice('ss-stub:'.length)], shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

interface Opts {
  key: string;
  onWait?(): void;
  wanted?(): boolean;
}
type Started = Promise<{ movedOn: boolean } | null>;
// Computed specifiers: the server tsconfig must not walk the browser graph.
const SS = (await import(new URL('../../web/src/ui/session-start.ts', import.meta.url).href)) as {
  createSession(req: { command: string }, opts: Opts): Started;
  resumeHistory(entry: { id: string; command: string }, dims: unknown, opts: Opts): Started;
  resumePreviousExit(snapshot: unknown, sessions: number, opts: Opts): Started;
  waitingSessions(): number;
  startWaitingNow(): void;
  cancelWaiting(): void;
};
const RP = (await import(new URL('../../web/src/ui/runtime-poll.ts', import.meta.url).href)) as {
  readRuntime(): Promise<unknown>;
  initRuntimePoll(deps: { blocked(): boolean; waiting(): boolean }): () => void;
};

const claude = (state: ClaudeUpdateState): unknown => ({ version: '2.1.325', compat: 'ok', update: { state, latest: null, error: null } });
const settle = (): Promise<void> => drainMicrotasks(20);
/** A new answer arrives, as the poll brings it. */
async function land(state: ClaudeUpdateState): Promise<void> {
  H.claude = claude(state);
  H.answer = () => Promise.resolve({ claude: claude(state) });
  await RP.readRuntime();
  await settle();
}
/** The page's monotonic clock: the only one the wait and the poll may read. */
let clock = 1_000_000;
mock.method(performance, 'now', () => clock);
function tick(ms: number): void {
  clock += ms;
}
/** Let `ms` pass and fire the door's own second tick once. */
async function pass(ms: number): Promise<void> {
  tick(ms);
  for (const t of [...dom.win.intervals]) t.fn();
  await settle();
}
/** The outcome when it is there, else 'waiting'. */
async function peek(p: Started): Promise<{ movedOn: boolean } | null | 'waiting'> {
  await settle();
  return Promise.race([p, Promise.resolve('waiting' as const)]);
}

beforeEach(async () => {
  H.state.restarting = false;
  H.posts.length = 0;
  await land('current');
  H.reads = 0;
});
afterEach(async () => {
  SS.cancelWaiting();
  await settle();
  assert.equal(dom.win.intervals.length, 0, 'no wait, no timer');
  dom.win.timers.length = 0;
});

test('a Claude launch and a Claude resume wait while a check or an install runs; both start when it ends', async () => {
  for (const state of ['checking', 'installing'] as const) {
    for (const end of ['current', 'failed', 'available', 'off'] as const) {
      await land(state);
      H.posts.length = 0;
      let told = 0;
      const a = SS.createSession({ command: 'claude' }, { key: 'a', onWait: () => told++ });
      const b = SS.resumeHistory({ id: 'h1', command: '/home/you/.local/bin/claude' }, {}, { key: 'b' });
      assert.equal(await peek(a), 'waiting', `${state} → ${end}`);
      assert.equal(told, 1, 'the caller can put its dialog away');
      assert.equal(SS.waitingSessions(), 2);
      assert.deepEqual(H.posts, []);
      await land(end);
      assert.deepEqual(await peek(a), { value: { id: 's1' }, movedOn: false });
      await b;
      await land(end);
      assert.deepEqual(H.posts, ['new claude', 'resume h1'], 'each started once');
    }
  }
});

test('Codex, Gemini, Grok, a terminal and any other command never wait, and ask nothing first', async () => {
  await land('installing');
  H.reads = 0;
  tick(60_000);
  for (const command of ['codex', 'gemini', 'grok', '/bin/bash', 'htop', 'claude-not']) {
    H.posts.length = 0;
    await SS.createSession({ command }, { key: command });
    assert.deepEqual(H.posts, [`new ${command}`]);
  }
  await SS.resumeHistory({ id: 'h2', command: 'codex' }, {}, { key: 'h2' });
  assert.equal(H.posts.at(-1), 'resume h2');
  assert.equal(H.reads, 0);
});

test('Start now starts each waiting session once; Cancel starts none', async () => {
  await land('installing');
  const a = SS.createSession({ command: 'claude' }, { key: 'a' });
  await settle();
  SS.startWaitingNow();
  assert.deepEqual(await a, { value: { id: 's1' }, movedOn: false });
  await land('current');
  assert.deepEqual(H.posts, ['new claude']);

  await land('installing');
  const b = SS.createSession({ command: 'claude' }, { key: 'b' });
  await settle();
  SS.cancelWaiting();
  assert.equal(await b, null);
  await land('current');
  assert.deepEqual(H.posts, ['new claude']);
});

test('a second press for the same thing while it waits is not a second session', async () => {
  await land('installing');
  const a = SS.resumeHistory({ id: 'h1', command: 'claude' }, {}, { key: 'h1' });
  assert.equal(await SS.resumeHistory({ id: 'h1', command: 'claude' }, {}, { key: 'h1' }), null);
  await land('current');
  await a;
  assert.deepEqual(H.posts, ['resume h1']);
  await SS.resumeHistory({ id: 'h1', command: 'claude' }, {}, { key: 'h1' });
  assert.equal(H.posts.length, 2, 'and once it started the entry can be resumed again');
});

test('a start nobody wants any more when the wait ends does not happen', async () => {
  await land('installing');
  const a = SS.createSession({ command: 'claude' }, { key: 'a', wanted: () => false });
  await settle();
  await land('current');
  assert.equal(await a, null);
  assert.deepEqual(H.posts, []);
});

test('a session that starts by itself after the user typed or clicked is told so; Start now is not', async () => {
  for (const type of ['keydown', 'pointerdown']) {
    await land('installing');
    const a = SS.createSession({ command: 'claude' }, { key: type });
    await settle();
    tick(5);
    dispatch(dom.body, type);
    await land('current');
    assert.equal((await a)?.movedOn, true, type);
  }
  await land('installing');
  const b = SS.createSession({ command: 'claude' }, { key: 'b' });
  await settle();
  tick(5);
  dispatch(dom.body, 'pointerdown');
  SS.startWaitingNow();
  assert.equal((await b)?.movedOn, false);
});

test('an old answer is asked again before a Claude launch: a stale checking holds nothing', async () => {
  await land('checking');
  tick(3_001);
  H.answer = () => Promise.resolve({ claude: claude('current') });
  H.reads = 0;
  await SS.createSession({ command: 'claude' }, { key: 'a' });
  assert.equal(H.reads, 1);
  assert.deepEqual(H.posts, ['new claude']);
  await SS.createSession({ command: 'claude' }, { key: 'b' });
  assert.equal(H.reads, 1, 'a fresh answer is not asked again');
});

test('a backend that refuses or never answers that question holds the launch two seconds at most', async () => {
  await land('installing');
  tick(3_001);
  H.answer = () => Promise.reject(new Error('network'));
  await SS.createSession({ command: 'claude' }, { key: 'a' });
  assert.equal(H.posts.length, 1, 'the start itself says what is wrong');

  H.answer = () => new Promise(() => {});
  dom.win.timers.length = 0;
  const b = SS.createSession({ command: 'claude' }, { key: 'b' });
  assert.equal(await peek(b), 'waiting');
  assert.deepEqual(dom.win.timers.map((t) => t.ms), [2_000]);
  dom.win.timers[0]?.fn();
  await b;
  assert.equal(H.posts.length, 2);
});

test('a backend that dies during the wait ends it; so does a state that never changes', async () => {
  await land('installing');
  const a = SS.createSession({ command: 'claude' }, { key: 'a' });
  await settle();
  H.answer = () => Promise.reject(new Error('network'));
  for (let i = 0; i < 9; i++) {
    await RP.readRuntime().catch(() => {});
    await pass(1_000);
  }
  assert.equal(await peek(a), 'waiting', 'nine seconds of silence is a hiccup');
  await pass(1_000);
  assert.notEqual(await peek(a), 'waiting');

  await land('checking');
  const b = SS.createSession({ command: 'claude' }, { key: 'b' });
  await settle();
  await pass(8_000);
  assert.notEqual(await peek(b), 'waiting', 'a check takes seconds');
});

test('while the app restarts its own backend the wait stays as it is', async () => {
  await land('installing');
  const a = SS.createSession({ command: 'claude' }, { key: 'a' });
  await settle();
  H.state.restarting = true;
  await pass(700_000);
  assert.equal(await peek(a), 'waiting');
});

test('the poll asks every 30 s, every second while something runs, and then also in a hidden window', async () => {
  let waiting = false;
  let blocked = false;
  const doc = dom.doc as unknown as { visibilityState: string };
  doc.visibilityState = 'visible';
  RP.initRuntimePoll({ blocked: () => blocked, waiting: () => waiting });
  /** Questions sent in `seconds` ticks. */
  const count = async (seconds: number): Promise<number> => {
    const from = H.reads;
    for (let i = 0; i < seconds; i++) await pass(1_000);
    return H.reads - from;
  };
  assert.equal(await count(60), 2, 'idle');
  await land('installing');
  assert.equal(await count(5), 5, 'installing');
  doc.visibilityState = 'hidden';
  assert.equal(await count(5), 0, 'nobody looks and nothing waits');
  waiting = true;
  assert.equal(await count(5), 5, 'a launch waits');
  H.answer = () => new Promise(() => {});
  assert.equal(await count(11), 3, 'a question that hangs is not piled upon every second');
  waiting = false;
  doc.visibilityState = 'visible';

  await land('installing');
  H.answer = () => Promise.reject(new Error('network'));
  await count(9);
  assert.notEqual(H.claude, null, 'nine seconds of silence is a hiccup');
  await count(1);
  assert.equal(H.claude, null, 'the backend is gone: nobody knows what the install does');
  assert.equal(await count(60), 2, 'back to the idle rhythm');
  await land('installing');
  assert.equal(await count(5), 5, 'an answer brings the state and the rhythm back');
  blocked = true;
  assert.equal(await count(40), 0, 'the page was taken over');
  dom.win.intervals.length = 0; // the poll has no stop: the page's life is its life
});

test('an answer overtaken by a later one does not bring an old state back', async () => {
  let late: (v: unknown) => void = () => {};
  H.answer = () => new Promise((r) => (late = r));
  const first = RP.readRuntime();
  await land('installing');
  late({ claude: claude('available') });
  await first;
  assert.deepEqual(H.claude, claude('installing'));
});

test('no other module starts a session: the three requests are called from the door alone', () => {
  const callers = filesUnder(join(projectRoot, 'web', 'src'), /\.ts$/).filter((f) =>
    /\bapi\s*\.\s*(createSession|resumeHistory|resumePreviousExit)\b/.test(readFileSync(f, 'utf8')),
  );
  assert.deepEqual(callers.map((f) => relative(projectRoot, f)), ['web/src/ui/session-start.ts']);
});
