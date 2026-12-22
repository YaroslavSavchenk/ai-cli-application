/**
 * `web/src/log-caught.ts` (Quality Q20): a catch block behind a request must
 * log a fault in the code that handles the answer, and must not repeat the line
 * `api.ts` already wrote for a request that failed.
 *
 * How: the real `api.ts`, `log.ts` and `log-caught.ts`, with `fetch` and the
 * console replaced; every line the logger writes is mirrored to the console.
 *
 * Why it matters: the 3 s session poll read such a fault as "the backend is
 * gone", and nothing anywhere said otherwise.
 *
 * The last test reads source text: `main-shell.ts` cannot be imported without
 * a whole app around it, and the poll is the case this exists for.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readSource } from '../helpers/helpers.ts';

const lines: string[] = [];
for (const level of ['debug', 'info', 'warn', 'error'] as const) {
  console[level] = (...args: unknown[]): void => void lines.push(`${level} ${String(args[0])}`);
}
(globalThis as Record<string, unknown>)['window'] = { __AUTH__: 'T' };

const { logCaught } = await import('../../web/src/log-caught.ts');
const api = await import('../../web/src/api.ts');

/** The next request's answer. */
function answer(make: () => Promise<unknown>): void {
  (globalThis as Record<string, unknown>)['fetch'] = make;
}

beforeEach(() => {
  lines.length = 0;
});

test('a refused request and a network failure keep their one line from api.ts', async () => {
  const cases: [string, () => Promise<unknown>][] = [
    ['500', async () => ({ ok: false, status: 500, json: async () => ({ error: 'no' }) })],
    ['network', () => Promise.reject(new TypeError('Failed to fetch'))],
  ];
  for (const [name, make] of cases) {
    lines.length = 0;
    answer(make);
    await api.getSessions().catch((err: unknown) => logCaught('session poll', err));
    const said = lines.filter((l) => l.includes('/api/sessions') || l.includes('session poll'));
    assert.equal(said.length, 1, `${name}: ${JSON.stringify(said)}`);
    assert.match(said[0] as string, /api GET \/api\/sessions/, name);
  }
});

test('a fault in the code that handles the answer is an error line with its stack', async () => {
  answer(async () => ({ ok: true, status: 200, json: async () => [] }));
  await api
    .getSessions()
    .then(() => {
      throw new TypeError('render broke');
    })
    .catch((err: unknown) => logCaught('session poll', err));
  const said = lines.filter((l) => l.startsWith('error '));
  assert.equal(said.length, 1);
  assert.match(said[0] as string, /^error session poll: TypeError: render broke \| at .*ui-log-caught\.test\.ts:\d+:\d+/);
});

test('a 200 whose answer cannot be read says so, without quoting it; a 204 has none and says nothing', async () => {
  const unreadable = async (): Promise<unknown> => JSON.parse('SECRET-ANSWER');
  answer(async () => ({ ok: true, status: 200, json: unreadable }));
  await api.getProjects();
  const said = lines.filter((l) => l.startsWith('warn '));
  assert.deepEqual(said, ['warn api GET /api/projects → 200 with an unreadable answer: SyntaxError']);

  lines.length = 0;
  answer(async () => ({ ok: true, status: 204, json: unreadable }));
  await api.getPreviousExit();
  assert.deepEqual(lines.filter((l) => l.startsWith('warn ')), []);
});

test('the same fault is written once per page, a different one again', () => {
  const same = new Error('every three seconds');
  for (let i = 0; i < 5; i++) logCaught('poll', same);
  logCaught('poll', 'a thrown string');
  logCaught('other poll', same);
  assert.equal(lines.filter((l) => l.startsWith('error ')).length, 3);
});

test('both polls of the shell hand their catch to it', () => {
  const polls = { 'session poll': ['main-shell.ts'], 'runtime poll': ['ui', 'runtime-poll.ts'] };
  for (const [where, file] of Object.entries(polls)) {
    assert.ok(readSource('web', 'src', ...file).includes(`logCaught('${where}', err);`), where);
  }
});
