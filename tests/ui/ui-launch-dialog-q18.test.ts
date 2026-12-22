/**
 * Quality Q18 — the New session dialog while Claude Code is being installed
 * (`web/src/ui/launch.ts`; `.claude/plans/quality/PLAN-Q18.md` § Decided 1):
 * a Claude session waits, the dialog does not stand there frozen, and the
 * session starts once when the install ends. A terminal never waits.
 *
 * The real dialog and the real start door (`web/src/ui/session-start.ts`) on
 * the shared harness (`tests/helpers/ui-launch-dialog-fixture.ts`); `H.claude`
 * is the backend's answer. The bounds of a wait are
 * `tests/ui/ui-session-start.test.ts`.
 *
 * NOT claimed: the card that says it waits (`tests/ui/ui-claude-notice.test.ts`)
 * and anything a real browser draws.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ClaudeStatus } from '../../shared/protocol-runtime.ts';
import {
  H,
  L,
  PROJ,
  buttonText,
  errBox,
  launch,
  openWith,
  press,
  settle,
  startBtn,
  tool,
  userClick,
} from '../helpers/ui-launch-dialog-fixture.ts';

const SS = (await import(new URL('../../web/src/ui/session-start.ts', import.meta.url).href)) as {
  waitingSessions(): number;
  cancelWaiting(): void;
};

/** The backend's answer changes, and the app hears of it as setRuntime() tells it. */
async function land(state: ClaudeStatus['update']['state']): Promise<void> {
  H.claude = {
    version: '2.1.325',
    compat: 'ok',
    min: '2.1.263',
    testedUpTo: '2.1.325',
    update: { state, latest: '2.1.356', error: null },
  };
  for (const fn of H.subscribers) fn('conn');
  await settle();
}

afterEach(async () => {
  SS.cancelWaiting();
  await settle();
  L.closeLaunchDialog();
  H.flashes.length = 0;
  H.focused.length = 0;
});

test('a Claude session waits with the dialog put away, then starts once and takes the screen', async () => {
  await land('installing');
  openWith([PROJ]);
  userClick(tool('Claude Code'));
  assert.equal(await launch(), null, 'nothing sent yet');
  assert.equal(L.isLaunchDialogOpen(), false, 'the app is usable meanwhile');
  assert.equal(SS.waitingSessions(), 1);
  const posts = H.posts.length;
  await land('current');
  assert.equal(H.posts.length, posts + 1);
  assert.deepEqual(H.focused, [`sess-${posts + 1}`]);
  await land('current');
  assert.equal(H.posts.length, posts + 1, 'once');
});

test('the user went on in a second dialog: the first session starts in its own tab and leaves that dialog alone', async () => {
  await land('installing');
  openWith([PROJ]);
  userClick(tool('Claude Code'));
  await launch();
  openWith([PROJ]);
  assert.equal(startBtn().disabled, false, 'usable again');
  await new Promise((r) => setTimeout(r, 2)); // a later clock reading than the wait's start
  press('a');
  await land('failed');
  assert.equal(L.isLaunchDialogOpen(), true);
  assert.deepEqual(H.focused, [], 'the keyboard stays where the user is');
  assert.deepEqual(H.flashes, ['Your new session has started in its own tab.']);
});

test('a start that fails after the wait is said in the status line, not in a dialog that is gone', async () => {
  await land('installing');
  openWith([PROJ]);
  userClick(tool('Claude Code'));
  await launch();
  H.nextPost = () => Promise.reject(new Error('that folder is gone'));
  openWith([PROJ]);
  await land('current');
  assert.deepEqual(H.flashes, ['Could not start the session: that folder is gone']);
  assert.equal(errBox().hidden, true, 'the open dialog is another session’s');
});

test('a terminal starts at once during an install', async () => {
  await land('installing');
  openWith([PROJ]);
  userClick(tool('Terminal'));
  assert.notEqual(await launch(), null);
  assert.equal(SS.waitingSessions(), 0);
  assert.equal(buttonText('Start session').disabled, false);
});
