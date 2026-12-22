/**
 * Quality Q18 — when a Claude launch waits and when that wait is over
 * (`web/src/ui/session-start-model.ts`; `.claude/plans/quality/PLAN-Q18.md`
 * § Defaults, "Waiting is the browser's job"). Pure: imported and called.
 *
 * Why it matters: a rule that never says "over" leaves a session that never
 * starts, on a page that looks fine.
 *
 * NOT claimed: that the start door asks these rules and starts once
 * (`tests/ui/ui-session-start.test.ts`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryEntry } from '../../shared/protocol.ts';
import {
  CHECKING_MAX_MS,
  LOST_ASKS,
  LOST_MS,
  WAIT_MAX_MS,
  isBusyState,
  resumesClaude,
  waitOver,
} from '../../web/src/ui/session-start-model.ts';

const facts = (over: Partial<Parameters<typeof waitOver>[0]> = {}): Parameters<typeof waitOver>[0] => ({
  state: 'installing',
  waitedMs: 1_000,
  silentMs: 500,
  asks: 0,
  ...over,
});

test('only checking and installing are waited for', () => {
  const states = ['off', 'checking', 'current', 'available', 'installing', 'failed'] as const;
  assert.deepEqual(states.filter(isBusyState), ['checking', 'installing']);
  for (const state of states) assert.equal(waitOver(facts({ state })), isBusyState(state) ? null : 'ready', state);
});

test('a backend that stopped answering ends the wait; a slow one or a laptop that slept does not', () => {
  assert.equal(waitOver(facts({ silentMs: LOST_MS, asks: LOST_ASKS })), 'lost');
  assert.equal(waitOver(facts({ silentMs: LOST_MS - 1, asks: 50 })), null);
  assert.equal(waitOver(facts({ silentMs: 3_600_000, asks: 1 })), null, 'an hour of sleep, one question since');
});

test('a dead backend is the reason even when its last state was dropped with it', () => {
  assert.equal(waitOver(facts({ state: 'off', silentMs: LOST_MS, asks: LOST_ASKS })), 'lost');
});

test('every wait has an end: seconds for a check, the server’s ten minutes and a bit for an install', () => {
  assert.equal(waitOver(facts({ state: 'checking', waitedMs: CHECKING_MAX_MS })), 'too long');
  assert.equal(waitOver(facts({ state: 'installing', waitedMs: CHECKING_MAX_MS })), null);
  assert.equal(waitOver(facts({ waitedMs: WAIT_MAX_MS })), 'too long');
  assert.ok(CHECKING_MAX_MS > 5_000 && WAIT_MAX_MS > 600_000, 'never shorter than the server’s own limits');
});

test('the resume after a stop waits unless every session is accounted for and none is Claude', () => {
  const snapshot = {
    active: null,
    views: [{ slots: [{ kind: 'session', id: 'a' }, { kind: 'editor', id: 'e' }] }, { slots: [{ kind: 'session', id: 'b' }] }],
  } as unknown as Parameters<typeof resumesClaude>[0];
  const h = (sessionId: string, command: string): HistoryEntry => ({ sessionId, command }) as HistoryEntry;
  for (const [what, sessions, history, waits] of [
    ['two terminals', 2, [h('a', '/bin/bash'), h('b', 'codex')], false],
    ['Claude among them', 2, [h('a', '/bin/bash'), h('b', '/home/you/.local/bin/claude')], true],
    ['one unknown', 2, [h('a', '/bin/bash')], true],
    ['a Claude session from another day', 2, [h('a', '/bin/bash'), h('b', 'codex'), h('z', 'claude')], false],
  ] as const) {
    assert.equal(resumesClaude(snapshot, sessions, history), waits, what);
  }
});
