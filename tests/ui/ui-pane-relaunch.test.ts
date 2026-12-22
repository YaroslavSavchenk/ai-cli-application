/**
 * Quality Q18 — a pane's `Start it again` while Claude Code is being installed
 * (`web/src/ui/panes-status.ts` `relaunch`): it waits, then takes the pane its
 * old session has AT THAT MOMENT, which after minutes may be another slot, and
 * starts nothing when the user ended that session meanwhile.
 *
 * The real panes-status.ts, start door (`web/src/ui/session-start.ts`) and
 * state on the DOM double; `./panes.ts` (it reaches @xterm/xterm), `../api.ts`,
 * `../log.ts`, `./history.ts`, `./statusline.ts` and the runtime reader are
 * stubbed.
 *
 * NOT claimed: the attach of the new session in a real terminal
 * (`.claude/skills/verify-terminal/SKILL.md`).
 */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import type { ClaudeStatus } from '../../shared/protocol-runtime.ts';
import { buttonByLabel, dispatch, installDom } from '../helpers/fake-dom.ts';
import { drainMicrotasks } from '../helpers/helpers.ts';
import { sessionInfo } from '../helpers/session-info.ts';

const dom = installDom();
const H = { posts: [] as string[], deleted: [] as string[], history: [] as unknown[], focus: 0, flashes: [] as string[] };
(globalThis as unknown as Record<string, unknown>).__prHarness = H;

const STUB_SRC: Record<string, string> = {
  api: `
    import { sessionInfo } from '${new URL('../helpers/session-info.ts', import.meta.url).href}';
    const H = globalThis.__prHarness;
    export class ApiError extends Error {}
    export async function getHistory() { return H.history; }
    export async function createSession(req) { H.posts.push('new ' + req.command); return sessionInfo({ id: 'again', command: req.command }); }
    export async function resumeHistory(id) { H.posts.push('resume ' + id); return sessionInfo({ id: 'again', command: 'claude' }); }
    export async function deleteSession(id) { H.deleted.push(id); }`,
  log: `
    const noop = () => {};
    export const log = { debug: noop, info: noop, warn: noop, error: noop };`,
  panes: `
    const H = globalThis.__prHarness;
    export const renderedCount = 1;
    export function requestTerminalFocus() { H.focus++; }`,
  history: `export function scheduleHistoryRefresh() {}`,
  statusline: `export function flash(m) { globalThis.__prHarness.flashes.push(m); }`,
  'runtime-poll': `
    export async function readRuntime() {}
    export function runtimeAge() { return { ms: 0, asks: 0 }; }`,
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/\/web\/src\/ui\/(?:panes-status|session-start)\.ts$/.test(context.parentURL ?? '')) {
      const m = /^\.\.?\/(api|log|panes|history|statusline|runtime-poll)\.ts$/.exec(specifier);
      if (m !== null) return { url: `pr-stub:${m[1] as string}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('pr-stub:')) {
      return { format: 'module', source: STUB_SRC[url.slice('pr-stub:'.length)], shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { st, activeTab, resetState, sess } = await import('../helpers/ui-state-fixture.ts');
const PS = (await import(new URL('../../web/src/ui/panes-status.ts', import.meta.url).href)) as {
  updateNote(s: { note: unknown }, pay: unknown): void;
};

const claude = (state: ClaudeStatus['update']['state']): ClaudeStatus => ({
  version: '2.1.325',
  compat: 'ok',
  min: '2.1.263',
  testedUpTo: '2.1.325',
  update: { state, latest: '2.1.356', error: null },
});
async function land(state: ClaudeStatus['update']['state']): Promise<void> {
  st.state.claude = claude(state);
  st.notify('conn');
  await drainMicrotasks(40);
}
/** The exited session `old` in a tab beside `other`, and a press on its banner's button. */
async function press(command: string): Promise<ReturnType<typeof activeTab>> {
  const view = activeTab(['other', 'old']);
  st.state.sessions.set('old', sessionInfo({ id: 'old', command, status: 'exited' }));
  const note = dom.doc.createElement('div');
  PS.updateNote({ note }, { id: 'old', dead: false, exitCode: 0, early: null, noteSig: '' });
  buttonByLabel(note, 'Start it again').click();
  await drainMicrotasks(40);
  return view;
}
const ids = (v: ReturnType<typeof activeTab>): string[] => v.slots.map((s) => s.id);

beforeEach(() => {
  resetState();
  H.posts.length = 0;
  H.deleted.length = 0;
  H.history = [];
  H.focus = 0;
});

test('nothing to wait for: the new session takes the pane at once and the old one goes', async () => {
  await land('current');
  H.history = [{ id: 'h1', sessionId: 'old', command: 'claude' }];
  const view = await press('claude');
  assert.deepEqual(H.posts, ['resume h1']);
  assert.deepEqual(ids(view), ['other', 'again']);
  assert.deepEqual(H.deleted, ['old']);
  assert.equal(H.focus, 1);
});

test('during an install it waits, then takes the pane where the old session stands by then', async () => {
  await land('installing');
  const view = await press('claude');
  assert.deepEqual(H.posts, []);
  assert.deepEqual(ids(view), ['other', 'old'], 'the banner stays meanwhile');
  view.slots = [sess('old'), sess('other')]; // the user swapped the panes
  await land('current');
  assert.deepEqual(H.posts, ['new claude']);
  assert.deepEqual(ids(view), ['again', 'other']);
});

test('the user typed in another pane meanwhile: the keyboard stays there', async () => {
  await land('installing');
  const view = await press('claude');
  await new Promise((r) => setTimeout(r, 2)); // a later clock reading than the wait's start
  dispatch(dom.body, 'keydown', { key: 'a' });
  await land('failed');
  assert.deepEqual(ids(view), ['other', 'again']);
  assert.equal(H.focus, 0);
});

test('ended during the wait: nothing starts', async () => {
  await land('installing');
  await press('claude');
  st.removeSessionEverywhere('old');
  await land('current');
  assert.deepEqual(H.posts, []);
});

test('a terminal is started again at once during an install', async () => {
  await land('installing');
  await press('/bin/bash');
  assert.deepEqual(H.posts, ['new /bin/bash']);
});
