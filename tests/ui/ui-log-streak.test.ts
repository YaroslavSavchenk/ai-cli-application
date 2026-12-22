/**
 * `web/src/log-streak.ts` through the real `api.ts` and `log.ts` (Quality Q20):
 * a poll that keeps failing the same way is one line when it starts and one
 * when it ends, so an outage does not push its own beginning out of the log.
 *
 * How: `fetch`, `localStorage`, the page events and `performance.now` are fakes; what
 * is asserted is what the page delivers or keeps for the next page load.
 *
 * Why it matters: the review's probe, two warnings and then 300 failed session
 * polls, kept neither warning.
 */
import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { settleTimers } from '../helpers/helpers.ts';
import { parseKept } from '../../web/src/log-core.ts';

type Answer = () => Promise<unknown>;
const ok: Answer = async () => ({ ok: true, status: 200, json: async () => [] });
const refuse = (status: number, error: string): Answer => async () => ({ ok: false, status, json: async () => ({ error }) });
const gone: Answer = () => Promise.reject(new TypeError('Failed to fetch'));

const net: { answer: Answer; logAnswer: Answer } = { answer: ok, logAnswer: gone };
const stored = new Map<string, string>();
const pagehide: (() => void)[] = [];
let lines: string[] = [];
let clock = 1_000_000;
mock.method(performance, 'now', () => clock);

const g = globalThis as Record<string, unknown>;
g['window'] = { __AUTH__: 'T', addEventListener: (type: string, fn: () => void) => void (type === 'pagehide' && pagehide.push(fn)) };
g['document'] = { visibilityState: 'visible', addEventListener: () => {} };
g['localStorage'] = {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
};
g['fetch'] = (url: string) => (url === '/api/client-log' ? net.logAnswer() : net.answer());
for (const level of ['debug', 'info', 'warn', 'error'] as const) {
  console[level] = (...args: unknown[]): void => void lines.push(`${level} ${String(args[0])}`);
}

const api = await import('../../web/src/api.ts');
const { initLogging, log } = await import('../../web/src/log.ts');
initLogging();

/** One poll, `seconds` after the last. */
async function poll(answer: Answer, seconds = 3, call: () => Promise<unknown> = api.getSessions): Promise<void> {
  clock += seconds * 1000;
  net.answer = answer;
  await call().catch(() => {});
}
/** The api lines so far, the elapsed ms and the stack left out. */
const said = (): string[] =>
  lines.filter((l) => l.includes(' api ')).map((l) => l.replace(/ \d+ms/, '').replace(/ \| at .*/, ''));
const leave = (): void => {
  for (const fn of pagehide) fn();
};

beforeEach(() => {
  leave(); // ends what an earlier test left running
  stored.clear();
  lines = [];
});

test('two warnings, 300 failed session polls, the window closes: both warnings are kept, and the outage is two lines', async () => {
  log.warn('the first sign');
  log.warn('the second sign');
  for (let i = 0; i < 300; i++) await poll(gone);
  leave();
  await settleTimers(); // the last request is refused, and its lines are kept

  const kept = [...stored.values()].flatMap((raw) => parseKept(raw)).map((e) => `${e.level} ${e.message}`);
  assert.equal(kept.length, 4, JSON.stringify(kept.slice(0, 6)));
  assert.deepEqual(kept.slice(0, 2), ['warn the first sign', 'warn the second sign']);
  assert.match(kept[2] as string, /^warn api GET \/api\/sessions → network error \d+ms: TypeError: Failed to fetch/);
  assert.equal(
    kept[3],
    'warn api GET /api/sessions failed 300 times in 897s, until the page closed: network error: TypeError: Failed to fetch',
  );
});

test('the first failure is written at once, and the answer that ends the streak says how long it was', async () => {
  await poll(gone);
  assert.deepEqual(said(), ['warn api GET /api/sessions → network error: TypeError: Failed to fetch']);
  await poll(gone);
  await poll(gone);
  assert.equal(said().length, 1);
  await poll(ok);
  assert.equal(
    said()[1],
    'warn api GET /api/sessions failed 3 times in 9s, then answered again: network error: TypeError: Failed to fetch',
  );
  await poll(gone);
  assert.equal(said().length, 3, 'the next outage is news again');
});

test('a failure that changes is never hidden: another status or another message is a new line', async () => {
  await poll(gone);
  await poll(gone);
  await poll(refuse(500, 'one fault'));
  await poll(refuse(500, 'another fault'));
  await poll(refuse(503, 'another fault'));
  assert.deepEqual(said(), [
    'warn api GET /api/sessions → network error: TypeError: Failed to fetch',
    'warn api GET /api/sessions failed 2 times in 6s, then failed in another way: network error: TypeError: Failed to fetch',
    'error api GET /api/sessions → 500: one fault',
    'error api GET /api/sessions → 500: another fault',
    'error api GET /api/sessions → 503: another fault',
  ]);
});

test('a single miss is one line: its end adds nothing', async () => {
  await poll(gone);
  await poll(ok);
  assert.equal(said().length, 1);
});

test('two files that are followed keep their own streaks, and no path reaches a line', async () => {
  const a = (): Promise<unknown> => api.fsMediaTicket('/home/you/SECRET-A.png');
  const b = (): Promise<unknown> => api.fsMediaTicket('/home/you/SECRET-B.png');
  for (let i = 0; i < 4; i++) {
    await poll(refuse(404, 'That file is gone.'), 5, a);
    await poll(ok, 0, b);
  }
  assert.deepEqual(said(), ['warn api POST /api/fs/media-ticket → 404: That file is gone.']);
  await poll(ok, 5, a);
  assert.equal(said().length, 2);
  assert.ok(!lines.join().includes('SECRET'), lines.join());
});

test('something the user does twice is written twice', async () => {
  const rename = (): Promise<unknown> => api.updateProject('p1', { name: 'x' });
  await poll(refuse(409, 'That name is already taken.'), 1, rename);
  await poll(refuse(409, 'That name is already taken.'), 1, rename);
  assert.equal(said().length, 2);
});
