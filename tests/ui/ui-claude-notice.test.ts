/**
 * Nocturne D6 and Quality Q18 — the Claude Code card in the DOM
 * (`web/src/ui/claude-notice.ts`) against the REAL update toast
 * (`web/src/ui/update.ts`), the REAL start door (`web/src/ui/session-start.ts`)
 * and the REAL install request (`web/src/ui/claude-install.ts`).
 *
 * Pinned here: the two cards share one stack, the update toast first; Install
 * and Try again ask the backend and re-read the runtime; × and Later put a
 * message away for this page, Hide on "too old" writes
 * `claudeNoticeHidden = version`; the confirmation goes away by itself, but
 * not from under the keyboard; a waiting launch puts Start now and Cancel on
 * the card; the keyboard goes back to the pane; an unchanged poll does not
 * write the card again (a live region would say it again); an early exit
 * brings a hidden "too old" back, an attach replay does not. The sentences and
 * which message wins are `tests/ui/ui-claude-notice-model.test.ts`.
 *
 * `../api.ts`, `../state.ts`, `../log.ts`, `./panes.ts` (it reaches
 * @xterm/xterm) and `./releases.ts` are stubbed for the modules under test;
 * everything else they import is real.
 *
 * NOT claimed: real browser layout of the stack (card order on screen, the
 * left-rule hue, the spinner, focus rings) — the fake DOM has no layout or
 * CSS; a real backend's /api/runtime, /api/prefs or /api/claude/update; a real
 * reload's `performance.timeOrigin`.
 */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import type { ClaudeStatus } from '../../shared/protocol-runtime.ts';
import type { UiPrefs, UpdateStatus } from '../../shared/protocol.ts';
import { buttonByLabel, byClass, installDom, type FakeElement } from '../helpers/fake-dom.ts';
import { drainMicrotasks } from '../helpers/helpers.ts';

const dom = installDom();

interface Harness {
  update: UpdateStatus | null;
  claude: ClaudeStatus | null;
  /** What GET /api/runtime answers after an install was asked for. */
  runtime: { update: UpdateStatus | null; claude: ClaudeStatus | null };
  writes: { patch: UiPrefs; drop: readonly string[] }[];
  /** POST /api/claude/update: how often, and the status it refuses with (0 = 202). */
  installCalls: number;
  installStatus: number;
  posts: number;
  sessions: Map<string, { status: string; command: string }>;
  runtimeCalls: number;
  subscribers: ((kind: string) => void)[];
  refocus: number;
  installed: boolean;
}

const H: Harness = {
  update: null,
  claude: null,
  runtime: { update: null, claude: null },
  writes: [],
  installCalls: 0,
  installStatus: 0,
  posts: 0,
  sessions: new Map(),
  runtimeCalls: 0,
  subscribers: [],
  refocus: 0,
  installed: true,
};
(globalThis as unknown as Record<string, unknown>).__cnHarness = H;

const STUB_SRC: Record<string, string> = {
  api: `
    const H = globalThis.__cnHarness;
    export async function restartBackend() { throw new Error('not in this suite'); }
    export async function backendHealth() { return false; }
    export async function startUpdate() { return { status: 503, body: {} }; }
    export async function updateStatus() { return { status: 404, body: {} }; }
    export async function updatePrefs(patch, drop = []) { H.writes.push({ patch, drop }); }
    export class ApiError extends Error { constructor(status) { super('HTTP ' + status); this.status = status; } }
    export async function installClaude() {
      H.installCalls += 1;
      if (H.installStatus !== 0) throw new ApiError(H.installStatus);
    }
    export async function createSession() { H.posts += 1; return { id: 'new' }; }
    export async function getRuntime() { H.runtimeCalls += 1; return H.runtime; }`,
  state: `
    const H = globalThis.__cnHarness;
    export const state = {
      get sessions() { return H.sessions; },
      projects: [],
      get update() { return H.update; },
      get claude() { return H.claude; },
      get installed() { return H.installed; },
      restarting: false,
      serverStartedAt: null,
      serverCommit: null,
      version: null,
    };
    export function projectName() { return null; }
    export function setRestarting(v) { state.restarting = v; }
    export function setRunStamp() {}
    export function setRuntime(r) { H.update = r.update; H.claude = r.claude; }
    export function subscribe(fn) { H.subscribers.push(fn); }`,
  log: `
    const noop = () => {};
    export const log = { debug: noop, info: noop, warn: noop, error: noop, hold: noop, resume: noop };
    export function formatError(e) { return String(e); }`,
  panes: `export function requestTerminalFocus() {}`,
  releases: `export function openReleasesPage() {}`,
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/\/web\/src\/ui\/(?:update|claude-notice|claude-install|runtime-poll|session-start)\.ts$/.test(context.parentURL ?? '')) {
      const m = /^\.\.?\/(api|state|log|panes|releases)\.ts$/.exec(specifier);
      if (m !== null) return { url: `cn-stub:${m[1] as string}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('cn-stub:')) {
      return { format: 'module', source: STUB_SRC[url.slice('cn-stub:'.length)], shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

interface UpdateModule {
  initUpdate(modalHost: unknown, waiting: () => number): { pill: unknown; toasts: FakeElement };
  applyRuntime(): void;
  runtimeFacts(): { runningFor: string; version: string; claude: string | null };
}
interface NoticeModule {
  initClaudeNotice(stack: unknown, prefs: UiPrefs | undefined, refocus: () => void): void;
  noteEarlyExit(sessionId: string, createdAt: string): void;
}
interface StartModule {
  createSession(req: unknown, opts: { key: string }): Promise<{ movedOn: boolean } | null>;
  waitingSessions(): number;
}

// Computed specifiers: the typechecker must not walk the browser import graph
// under the server tsconfig (web/tsconfig.json owns that).
const UP = (await import(new URL('../../web/src/ui/update.ts', import.meta.url).href)) as UpdateModule;
const CN = (await import(new URL('../../web/src/ui/claude-notice.ts', import.meta.url).href)) as NoticeModule;
const SS = (await import(new URL('../../web/src/ui/session-start.ts', import.meta.url).href)) as StartModule;

/** A `createdAt` this many ms after (or, negative, before) the page loaded. */
const born = (ms: number): string => new Date(performance.timeOrigin + ms).toISOString();

const LATEST = '2.1.356';
const claude = (
  state: ClaudeStatus['update']['state'],
  over: Partial<ClaudeStatus> & { latest?: string; error?: string } = {},
): ClaudeStatus => {
  const { latest = LATEST, error = null, ...rest } = over;
  return { version: '2.1.325', compat: 'ok', min: '2.1.263', testedUpTo: '2.1.325', ...rest, update: { state, latest, error } };
};
const OLD = { version: '2.1.250', compat: 'older' } as const;

const modalHost = dom.doc.createElement('div');
dom.body.append(modalHost);
const { toasts } = UP.initUpdate(modalHost, () => 0);
CN.initClaudeNotice(toasts, { claudeNoticeHidden: '2.1.249' }, () => {
  H.refocus += 1;
});

const updateToast = toasts.children[0] as FakeElement;
const card = toasts.children[1] as FakeElement;

/** A runtime answer landing: state set, then the `conn` notification setRuntime() sends. */
function land(claude: ClaudeStatus | null, update: UpdateStatus | null = H.update): void {
  H.claude = claude;
  H.runtime = { update, claude };
  H.update = update;
  UP.applyRuntime();
  for (const fn of H.subscribers) fn('conn');
}

const settle = (): Promise<void> => drainMicrotasks(12);
const text = (cls: string): string => (byClass(card, cls)[0] as FakeElement).textContent;
const x = (): FakeElement => byClass(card, 'ut-x')[0] as FakeElement;
/** The buttons on screen, in order. */
const offered = (): string[] =>
  (byClass(card, 'ut-actions')[0] as FakeElement).children
    .filter((c) => !(c as FakeElement).hidden)
    .map((c) => c.textContent);

beforeEach(async () => {
  // Every test starts from a card with nothing to say and nothing put away.
  H.installed = true;
  H.installStatus = 0;
  land(claude('installing', { latest: '0.0.1' }));
  land(claude('current'));
  x().click();
  dom.win.timers.length = 0;
  H.writes.length = 0;
  H.sessions.clear();
  dom.doc.activeElement = dom.body;
  await settle();
  assert.equal(card.hidden, true, 'reset');
});

// ---------------------------------------------------------------------------

test('non-vacuity: one stack, the update toast first and the card second', () => {
  assert.equal(toasts.className, 'ut-stack');
  assert.equal(toasts.children.length, 2);
  assert.equal(updateToast.className, 'ut-toast');
  assert.equal(card.getAttribute('role'), 'status');
  land(claude('available'), { available: true, reason: 'a new version is installed' });
  assert.equal(updateToast.hidden, false, 'both show at once');
  assert.equal(card.hidden, false);
  land(claude('current'), { available: false, reason: null });
  assert.equal(updateToast.hidden, true);
});

test('available: Install asks the backend once, re-reads the runtime, and the card says it runs', async () => {
  land(claude('available'));
  assert.equal(text('ut-title'), 'Claude Code 2.1.356 is available');
  assert.deepEqual(offered(), ['Later', 'Install'], 'quiet first, action last, as on the update toast');
  assert.equal((byClass(card, 'ut-spin')[0] as FakeElement).hidden, true);
  const { installCalls, runtimeCalls, refocus } = H;
  const go = buttonByLabel(card, 'Install');
  go.click();
  go.click();
  await settle();
  assert.equal(H.installCalls, installCalls + 1, 'two presses, one install');
  assert.equal(H.runtimeCalls, runtimeCalls + 1);
  assert.ok(H.refocus > refocus, 'the keyboard goes back to the pane');
  land(claude('installing'));
  assert.equal(text('ut-title'), 'Claude Code 2.1.356 is being installed');
  assert.equal((byClass(card, 'ut-spin')[0] as FakeElement).hidden, false);
  assert.equal((byClass(card, 'ut-actions')[0] as FakeElement).hidden, true);
});

test('409 is an install that already runs, not a failure; any other refusal is said on the card', async () => {
  land(claude('available'));
  H.installStatus = 409;
  buttonByLabel(card, 'Install').click();
  await settle();
  assert.equal((byClass(card, 'ut-reason')[0] as FakeElement).hidden, true);
  H.installStatus = 503;
  buttonByLabel(card, 'Install').click();
  await settle();
  assert.equal(text('ut-reason'), 'The install could not be started. Try again.');
  land(claude('installing'));
  assert.equal((byClass(card, 'ut-reason')[0] as FakeElement).hidden, true, 'gone with the message it was about');
});

test('failed: the server’s line as text, and Try again installs', async () => {
  land(claude('failed', { error: '<b>No space left</b>' }));
  assert.equal(text('ut-reason'), '<b>No space left</b>');
  assert.equal((byClass(card, 'ut-reason')[0] as FakeElement).children.length <= 1, true, 'never markup');
  const { installCalls } = H;
  buttonByLabel(card, 'Try again').click();
  await settle();
  assert.equal(H.installCalls, installCalls + 1);
});

test('done: names the version, mentions open sessions only when there are, and goes away by itself', () => {
  H.sessions.set('s1', { status: 'running', command: 'claude' });
  land(claude('installing'));
  land(claude('current', { version: LATEST }));
  assert.equal(text('ut-title'), 'Claude Code 2.1.356 is installed');
  assert.equal(text('ut-body'), 'Open sessions keep the old version until you start them again.');
  const timer = dom.win.timers[0];
  assert.equal(timer?.ms, 8_000);
  timer?.fn();
  assert.equal(card.hidden, true);

  H.sessions.set('s1', { status: 'exited', command: 'claude' });
  land(claude('installing'));
  land(claude('current', { version: LATEST }));
  assert.equal((byClass(card, 'ut-body')[0] as FakeElement).hidden, true, 'no open Claude session: nothing to add');
  x().click();
  assert.equal(card.hidden, true, '× works too');
});

test('done does not disappear from under the keyboard', () => {
  land(claude('installing'));
  land(claude('current', { version: LATEST }));
  x().focus();
  dom.win.timers.shift()?.fn();
  assert.equal(card.hidden, false);
  dom.doc.activeElement = dom.body;
  dom.win.timers.pop()?.fn();
  assert.equal(card.hidden, true);
});

test('Later and × put one message away for this page; a newer version or a failure is a new message', () => {
  land(claude('available'));
  buttonByLabel(card, 'Later').click();
  assert.equal(card.hidden, true);
  assert.deepEqual(H.writes, [], 'nothing stored: the next start checks anyway');
  land(claude('available'));
  assert.equal(card.hidden, true, 'the same answer again');
  land(claude('available', { latest: '2.1.357' }));
  assert.equal(text('ut-title'), 'Claude Code 2.1.357 is available');
  land(claude('installing'));
  x().click();
  assert.equal(card.hidden, true);
  land(claude('failed', { error: 'x' }));
  assert.equal(card.hidden, false);
});

test('a waiting launch: Start now starts it once and Cancel starts nothing, on a card that was put away too', async () => {
  land(claude('installing'));
  x().click();
  assert.equal(card.hidden, true);
  const { posts } = H;
  let launch = SS.createSession({ command: 'claude' }, { key: 'a' });
  await settle();
  assert.equal(card.hidden, false, 'a launch waits on it now');
  assert.equal(text('ut-body'), 'Your session starts when it is done.');
  assert.deepEqual(offered(), ['Cancel', 'Start now']);
  assert.equal(x().hidden, true, 'Cancel is what × would mean here');
  buttonByLabel(card, 'Start now').click();
  assert.equal((await launch)?.movedOn, false, 'the user asked for it now: it takes the keyboard');
  land(claude('current', { version: LATEST }));
  await settle();
  assert.equal(H.posts, posts + 1, 'once, also after the install ends');

  land(claude('installing'));
  launch = SS.createSession({ command: 'claude' }, { key: 'b' });
  await settle();
  buttonByLabel(card, 'Cancel').click();
  assert.equal(await launch, null);
  assert.equal(H.posts, posts + 1);
  assert.equal(SS.waitingSessions(), 0);
});

test('the keyboard goes back to the pane when the button it was on goes away by itself', async () => {
  land(claude('installing'));
  void SS.createSession({ command: 'claude' }, { key: 'c' });
  await settle();
  buttonByLabel(card, 'Start now').focus();
  const { refocus } = H;
  land(claude('current', { version: LATEST }));
  assert.equal(H.refocus, refocus + 1);
  await settle();
});

test('an unchanged answer does not write the card again', () => {
  land(claude('installing'));
  const before = (byClass(card, 'ut-title')[0] as FakeElement).children[0];
  land(claude('installing'));
  assert.equal((byClass(card, 'ut-title')[0] as FakeElement).children[0], before, 'a live region would say it twice');
});

// ---------------------------------------------------------------------------
// "Too old" (D6)
// ---------------------------------------------------------------------------

test('too old: the danger rule, and Install only when the app can install a newer one', () => {
  land(claude('off', OLD));
  assert.equal(card.className, 'ut-toast is-danger');
  assert.deepEqual(offered(), ['Hide'], 'no button that checks something else');
  land(claude('available', OLD));
  assert.deepEqual(offered(), ['Hide', 'Install']);
  land(claude('available'));
  assert.equal(card.className, 'ut-toast');
});

test('Hide writes claudeNoticeHidden = the shown version, and does not turn into the offer it already made', () => {
  land(claude('available', OLD));
  const { refocus } = H;
  buttonByLabel(card, 'Hide').click();
  assert.equal(card.hidden, true);
  assert.deepEqual(H.writes, [{ patch: { claudeNoticeHidden: '2.1.250' }, drop: [] }]);
  assert.equal(H.refocus, refocus + 1);
  land(claude('off', { ...OLD, version: '2.1.251' }));
  assert.equal(card.hidden, false, 'a different version shows again');
});

test('an early exit brings a hidden "too old" back with ONE write; a replay on attach or reconnect does not', async () => {
  land(claude('off', OLD));
  if (!card.hidden) buttonByLabel(card, 'Hide').click();
  H.writes.length = 0;
  CN.noteEarlyExit('s-old', born(-60_000));
  CN.noteEarlyExit('s-bad', 'not a date');
  assert.deepEqual(H.writes, []);
  assert.equal(card.hidden, true);
  CN.noteEarlyExit('s-live', born(1_000));
  assert.deepEqual(H.writes, [{ patch: {}, drop: ['claudeNoticeHidden'] }]);
  assert.equal(card.hidden, false);
  buttonByLabel(card, 'Hide').click();
  H.writes.length = 0;
  CN.noteEarlyExit('s-live', born(1_000));
  assert.deepEqual(H.writes, [], 'the same exit, replayed after a reconnect');
  land(claude('current'));
  CN.noteEarlyExit('s-ok', born(2_000));
  assert.deepEqual(H.writes, [], 'a version that is not too old has no notice to bring back');
});

test('runtimeFacts carries the Claude Code fact the Settings page prints', () => {
  land(claude('off'));
  assert.equal(UP.runtimeFacts().claude, 'Claude Code 2.1.325 (latest is 2.1.356)');
  land(claude('off', { version: null, compat: 'missing' }));
  assert.equal(UP.runtimeFacts().claude, 'Claude Code not found');
});
