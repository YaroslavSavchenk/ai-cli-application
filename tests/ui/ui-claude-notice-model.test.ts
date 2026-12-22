/**
 * Nocturne D6 and Quality Q18 — the rules of the Claude Code card (the "too
 * old" notice, an install and its outcome, the launches that wait), its
 * Settings fact and the pane's early-exit banner text
 * (`web/src/ui/claude-notice-model.ts`; `.claude/plans/nocturne/PLAN-D6.md`
 * § Test gate "Notice model", `.claude/plans/quality/PLAN-Q18.md` § Decided).
 *
 * Pure: the model is imported and called. The DOM halves are
 * `tests/ui/ui-claude-notice.test.ts` (the card and the stack),
 * `tests/ui/ui-settings-claude-fact.test.ts` (the Settings line) and
 * `tests/ui/ui-pane-early-exit.test.ts` (the pane banner).
 *
 * NOT claimed: that anything shows these strings (the DOM halves above); that
 * `compat` and `update` are right for a version (the server's rules,
 * tests/server/claude-compat.test.ts and the Q18 server tests); a real browser
 * rendering them (`.claude/skills/verify-terminal/SKILL.md`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ClaudeCompat, ClaudeStatus, ClaudeUpdateStatus } from '../../shared/protocol-runtime.ts';
import {
  EARLY_EXIT_LEAD,
  canInstallClaude,
  claudeCard,
  claudeFact,
  clearsHiddenOnEarlyExit,
  earlyExitIsNew,
  exitNote,
  installDone,
  type CardFacts,
  type ClaudeCard,
} from '../../web/src/ui/claude-notice-model.ts';

const LATEST = '2.1.356';
const OFF: ClaudeUpdateStatus = { state: 'off', latest: null, error: null };
const up = (state: ClaudeUpdateStatus['state'], latest: string | null = LATEST, error: string | null = null): ClaudeUpdateStatus => ({
  state,
  latest,
  error,
});
const status = (compat: ClaudeCompat, version: string | null, update: ClaudeUpdateStatus = OFF): ClaudeStatus => ({
  version,
  compat,
  min: '2.1.263',
  testedUpTo: '2.1.325',
  update,
});
const card = (claude: ClaudeStatus | null, over: Partial<CardFacts> = {}): ClaudeCard | null =>
  claudeCard(claude, { waiting: 0, hidden: undefined, done: null, ...over });
/** The card in words: title, body, reason, then the buttons as they stand. */
const says = (c: ClaudeCard | null): unknown[] | null =>
  c === null ? null : [c.title, c.body, c.reason, c.quiet?.label ?? null, c.go?.label ?? null];

const OLDER = 'Claude Code 2.1.250 is older than this app needs (2.1.263).';

// ---------------------------------------------------------------------------
// claudeCard
// ---------------------------------------------------------------------------

test('checking, current and off say nothing by themselves, also for a version newer than tested', () => {
  for (const state of ['checking', 'current', 'off'] as const) {
    for (const compat of ['ok', 'newer', 'missing', 'unknown'] as const) {
      assert.equal(card(status(compat, '2.1.400', up(state))), null, `${state}, ${compat}`);
    }
  }
  assert.equal(card(null), null, 'no answer yet');
});

test('installing: the version, no figure, and what it means for a new session', () => {
  const c = card(status('ok', '2.1.325', up('installing')));
  assert.deepEqual(says(c), [
    'Claude Code 2.1.356 is being installed',
    'New Claude Code sessions wait until it is done.',
    '',
    null,
    null,
  ]);
  assert.equal(c?.busy, true);
  assert.equal(c?.closable, true);
  assert.equal(/%|\bMB\b/.test(JSON.stringify(c)), false);
});

test('waiting: the same card says when the session starts, with Start now and Cancel instead of ×', () => {
  const installing = status('ok', '2.1.325', up('installing'));
  const one = card(installing, { waiting: 1 });
  assert.deepEqual(says(one), [
    'Claude Code 2.1.356 is being installed',
    'Your session starts when it is done.',
    '',
    'Cancel',
    'Start now',
  ]);
  assert.deepEqual([one?.quiet?.act, one?.go?.act, one?.closable], ['cancel', 'start', false]);
  assert.equal(one?.key, card(installing)?.key, 'one message: hiding it and a wait are about the same install');
  assert.equal(card(installing, { waiting: 3 })?.body, '3 sessions start when it is done.');
  assert.deepEqual(says(card(status('ok', '2.1.325', up('checking', null)), { waiting: 1 })), [
    'Checking for a newer Claude Code',
    'Your session starts in a moment.',
    '',
    'Cancel',
    'Start now',
  ]);
});

test('available: both versions and one button to install it', () => {
  const c = card(status('newer', '2.1.340', up('available')));
  assert.deepEqual(says(c), ['Claude Code 2.1.356 is available', 'You have 2.1.340.', '', 'Later', 'Install']);
  assert.equal(c?.go?.act, 'install');
  assert.equal(c?.danger, false);
});

test('failed: the server’s line, the version that is still there, and Try again', () => {
  const c = card(status('ok', '2.1.325', up('failed', LATEST, 'No space left on device')));
  assert.deepEqual(says(c), [
    'Claude Code 2.1.356 was not installed',
    'You still have 2.1.325.',
    'No space left on device',
    null,
    'Try again',
  ]);
  assert.equal(c?.go?.act, 'install');
});

test('done: a short confirmation; open sessions are named only when there are any', () => {
  const now = status('newer', LATEST, up('current'));
  assert.deepEqual(says(card(now, { done: { version: LATEST, open: false } })), [
    'Claude Code 2.1.356 is installed',
    '',
    '',
    null,
    null,
  ]);
  assert.equal(
    card(now, { done: { version: LATEST, open: true } })?.body,
    'Open sessions keep the old version until you start them again.',
  );
});

test('too old: installs the newer Claude Code when the app can, else only says so — never a check of the app', () => {
  const can = card(status('older', '2.1.250', up('available')));
  assert.deepEqual(says(can), ['Claude Code is too old', `${OLDER} Version 2.1.356 is available.`, '', 'Hide', 'Install']);
  assert.equal(can?.go?.act, 'install');
  assert.equal(can?.danger, true);
  for (const update of [OFF, up('off'), up('current')]) {
    assert.deepEqual(says(card(status('older', '2.1.250', update))), [
      'Claude Code is too old',
      `${OLDER} Update Claude Code.`,
      '',
      'Hide',
      null,
    ]);
  }
  const failed = card(status('older', '2.1.250', up('failed', LATEST, 'x')));
  assert.deepEqual(says(failed), ['Claude Code 2.1.356 was not installed', OLDER, 'x', null, 'Try again']);
  assert.equal(failed?.danger, true, 'its launches still fail');
  assert.equal(card(status('older', '2.1.250', up('checking'))), null, 'the check decides first what can be offered');
});

test('too old is hidden for exactly the version the user hid; an offer to install stays', () => {
  const old = status('older', '2.1.250');
  assert.equal(card(old, { hidden: '2.1.250' }), null);
  assert.equal(card(old, { hidden: '2.1.249' })?.kind, 'older', 'a different version shows again (decision 19)');
  assert.equal(card(status('older', '2.1.250', up('available')), { hidden: '2.1.250' })?.kind, 'available');
});

test('a version the server could not name leaves no hole in the sentence', () => {
  assert.equal(card(status('unknown', null, up('installing', null)))?.title, 'Claude Code is being installed');
  assert.deepEqual(says(card(status('unknown', null, up('failed', null, null)))), [
    'Claude Code was not installed',
    '',
    '',
    null,
    'Try again',
  ]);
});

test('installDone: only the answer that ends an install the page saw running', () => {
  const during = status('ok', '2.1.325', up('installing'));
  const after = status('newer', LATEST, up('current'));
  assert.equal(installDone(during, after), LATEST);
  assert.equal(installDone(during, status('newer', LATEST, up('available', '2.1.357'))), LATEST, 'a next one is out already');
  assert.equal(installDone(during, status('ok', '2.1.325', up('failed'))), null);
  assert.equal(installDone(during, during), null);
  assert.equal(installDone(null, after), null, 'the page opened after it');
  assert.equal(installDone(status('unknown', null, up('checking', null)), after), null, 'a check that found nothing newer');
});

test('canInstallClaude: only while the server says a newer one can be installed', () => {
  const states = ['off', 'checking', 'current', 'available', 'installing', 'failed'] as const;
  assert.deepEqual(
    states.filter((s) => canInstallClaude(status('ok', '2.1.325', up(s)))),
    ['available', 'failed'],
  );
  assert.equal(canInstallClaude(null), false);
});

// ---------------------------------------------------------------------------
// clearsHiddenOnEarlyExit
// ---------------------------------------------------------------------------

test('an early exit clears the hidden value only for a version that is too old', () => {
  assert.equal(clearsHiddenOnEarlyExit(status('older', '2.1.250'), '2.1.250'), true);
  assert.equal(clearsHiddenOnEarlyExit(status('older', '2.1.250'), undefined), false, 'nothing hidden: no write');
  for (const compat of ['newer', 'missing', 'unknown', 'ok'] as const) {
    assert.equal(clearsHiddenOnEarlyExit(status(compat, '2.1.400'), '2.1.250'), false, `${compat}: no notice to bring back`);
  }
  assert.equal(clearsHiddenOnEarlyExit(null, '2.1.250'), false);
});

test('earlyExitIsNew: only a session created after the page loaded is new evidence', () => {
  const loaded = 1_760_000_000_000;
  assert.equal(earlyExitIsNew(loaded + 1, loaded), true, 'a live death on this page');
  assert.equal(earlyExitIsNew(loaded - 60_000, loaded), false, 'a replay after a reload or reconnect');
  assert.equal(earlyExitIsNew(loaded, loaded), false, 'the boundary is not after');
  assert.equal(earlyExitIsNew(Date.parse('not a date'), loaded), false, 'no readable createdAt: not new');
});

// ---------------------------------------------------------------------------
// claudeFact: the Settings → Background service line, every state
// ---------------------------------------------------------------------------

test('the Settings fact: the installed version, and the latest when that is newer', () => {
  assert.equal(claudeFact(status('ok', '2.1.325')), 'Claude Code 2.1.325');
  assert.equal(claudeFact(status('newer', LATEST, up('current'))), 'Claude Code 2.1.356');
  for (const state of ['off', 'available', 'failed'] as const) {
    assert.equal(claudeFact(status('ok', '2.1.325', up(state))), 'Claude Code 2.1.325 (latest is 2.1.356)', state);
  }
  assert.equal(claudeFact(status('ok', '2.1.325', up('installing'))), 'Claude Code 2.1.325 (installing 2.1.356)');
  // Installed ahead of the release; and 2.1.9 is older than 2.1.10, not newer.
  assert.equal(claudeFact(status('newer', '2.1.360', up('current'))), 'Claude Code 2.1.360');
  assert.equal(claudeFact(status('older', '2.1.9', up('off', '2.1.10'))), 'Claude Code 2.1.9 (latest is 2.1.10)');
  assert.equal(claudeFact(status('missing', null, up('off'))), 'Claude Code not found');
  // `missing` wins over any text the probe might have carried.
  assert.equal(claudeFact(status('missing', 'x')), 'Claude Code not found');
  assert.equal(claudeFact(status('unknown', 'claude: bad interpreter')), 'Claude Code: claude: bad interpreter');
  // Not answered yet, timed out, printed nothing: the wire cannot tell them
  // apart, so there is no fact rather than a `checking…` that may never end.
  assert.equal(claudeFact(status('unknown', null)), null);
  assert.equal(claudeFact(null), null, 'no runtime read yet');
});

// ---------------------------------------------------------------------------
// exitNote: the pane banner's text
// ---------------------------------------------------------------------------

test('without `early` the banner is the old one, unchanged', () => {
  assert.deepEqual(exitNote(0, undefined), { lead: 'Finished, code 0', line: null });
  assert.deepEqual(exitNote(2, null), { lead: 'Finished, code 2', line: null });
});

test('with `early` the banner says so, with Claude Code’s line beside it', () => {
  assert.equal(EARLY_EXIT_LEAD, 'Claude Code stopped right after it started');
  assert.deepEqual(exitNote(1, { line: "error: unknown option '--session-id'" }), {
    lead: 'Claude Code stopped right after it started:',
    line: "error: unknown option '--session-id'",
  });
  // A launch that printed nothing: the lead alone, no dangling colon.
  assert.deepEqual(exitNote(1, { line: '' }), { lead: 'Claude Code stopped right after it started', line: null });
});
