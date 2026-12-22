/**
 * Nocturne D6 — Settings → Background service states which Claude Code the
 * sessions launch (`web/src/ui/settings-service.ts`, `.sg-svcclaude`;
 * `.claude/plans/nocturne/PLAN-D6.md` § What the user gets, first bullet).
 *
 * The page prints `runtimeFacts().claude` as it stands, and has NO line at all
 * while that is null (before the probe answers, or when it timed out). The
 * sentence itself, for every state, is the model's and is pinned in
 * `tests/ui/ui-claude-notice-model.test.ts`; that the real `runtimeFacts()`
 * hands it over is pinned in `tests/ui/ui-claude-notice.test.ts`. The panel is
 * the shared fixture's (`tests/helpers/ui-settings-panel-fixture.ts`).
 *
 * Quality Q18: `Install` stands beside the fact while the server can install a
 * newer Claude Code, and never for one the app does not manage.
 *
 * NOT claimed: the span's real placement and styling on the Settings page (no
 * CSS in the fake DOM); a real backend's probe answer reaching the page
 * (tests/server/claude-version-route.test.ts pins the body). The user's DEV
 * check sees the fact in the real window.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byClass, type FakeElement } from '../helpers/fake-dom.ts';
import type { ClaudeStatus } from '../../shared/protocol-runtime.ts';
import { drainMicrotasks } from '../helpers/helpers.ts';
import { H, dom, panelOf, reopen, tab } from '../helpers/ui-settings-panel-fixture.ts';

const row = (): FakeElement => byClass(panelOf('service'), 'sg-svcclauderow')[0] as FakeElement;
const fact = (): FakeElement => byClass(panelOf('service'), 'sg-svcclaude')[0] as FakeElement;
const repaint = (): void => {
  for (const fn of H.subscribers) fn('conn');
};

test('the fact sits with the other two, after them', async () => {
  await reopen();
  tab('Background service').click();
  const facts = byClass(panelOf('service'), 'sg-svcfacts')[0] as FakeElement;
  assert.deepEqual(
    facts.children.map((c) => (c as FakeElement).className),
    ['sg-svcver', 'sg-svcup', 'sg-svcclauderow'],
  );
});

test('no fact to state: the line is absent, not blank', () => {
  H.facts = { ...H.facts, claude: null };
  repaint();
  assert.equal(row().hidden, true);
  assert.equal(fact().textContent, '');
});

test('every fact the model can hand over is printed as it stands', () => {
  for (const line of [
    'Claude Code 2.1.325',
    'Claude Code 2.1.325 (latest is 2.1.356)',
    'Claude Code not found',
    'Claude Code: claude: bad interpreter',
  ]) {
    H.facts = { ...H.facts, claude: line };
    repaint();
    assert.equal(row().hidden, false, line);
    assert.equal(fact().textContent, line);
  }
  // And back to nothing (a backend of an older release answering the poll).
  H.facts = { ...H.facts, claude: null };
  repaint();
  assert.equal(row().hidden, true);
});

const claude = (state: ClaudeStatus['update']['state']): ClaudeStatus => ({
  version: '2.1.325',
  compat: 'ok',
  min: '2.1.263',
  testedUpTo: '2.1.325',
  update: { state, latest: '2.1.356', error: null },
});
const install = (): FakeElement => row().children[1] as FakeElement;

test('Q18: Install stands beside the fact only while the server can install a newer one', () => {
  H.facts = { ...H.facts, claude: 'Claude Code 2.1.325 (latest is 2.1.356)' };
  for (const [state, offered] of [
    ['available', true],
    ['failed', true],
    ['off', false],
    ['current', false],
    ['checking', false],
    ['installing', false],
  ] as const) {
    H.claude = claude(state);
    repaint();
    assert.equal(install().hidden, !offered, state);
  }
  assert.equal(install().textContent, 'Install');
});

test('Q18: Install asks the backend once, re-reads the runtime, and keeps the keyboard in the dialog', async () => {
  H.claude = claude('available');
  repaint();
  install().focus();
  const { installs, runtimeCalls } = H;
  install().click();
  install().click();
  await drainMicrotasks(8);
  assert.equal(H.installs, installs + 1, 'two presses, one question');
  assert.equal(H.runtimeCalls, runtimeCalls + 1);
  H.claude = claude('installing');
  repaint();
  assert.equal(install().hidden, true);
  assert.equal(dom.doc.activeElement?.textContent, 'Restart service', 'not on the button that went away');
});

test('Q18: an install that could not be asked for says so on the page', async () => {
  H.claude = claude('available');
  H.nextInstallError = new Error('HTTP 503');
  repaint();
  install().click();
  await drainMicrotasks(8);
  const msg = byClass(panelOf('service'), 'sg-svcmsg')[0] as FakeElement;
  assert.equal(msg.textContent, 'The install could not be started. Try again.');
});
