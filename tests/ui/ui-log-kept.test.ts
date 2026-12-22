/**
 * `web/src/log-core.ts` — which client log lines survive an outage (Quality
 * Q20, `.claude/plans/PLAN-QUALITY.md`). Two rules on top of the retry policy
 * that `ui-log.test.ts` covers: a full buffer drops the least severe lines
 * first, and lines this page can no longer deliver are kept for the next one.
 *
 * How: the engine with a fake browser, like `ui-log.test.ts`; the store is one
 * string, as localStorage would hold it.
 *
 * Why it matters: a backend that died comes back as a new process with a new
 * token, so the page that saw the outage is refused (401) and reloads. Before
 * this, every line about the outage went with it.
 *
 * NOT claimed: real localStorage, a real reload, a real restart — checked by
 * hand in Chromium against a killed and restarted backend (2026-12-22).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ClientLogger,
  MAX_BUFFER_ENTRIES,
  MAX_KEPT_ENTRIES,
  mergeKept,
  parseKept,
  stripQueries,
  trimEntries,
  type ClientLogEntry,
  type LogLevel,
} from '../../web/src/log-core.ts';

const AT = '2026-12-22T12:00:00.000Z';
const entry = (level: LogLevel, message: string): ClientLogEntry => ({ level, at: AT, message });
const texts = (list: readonly ClientLogEntry[]): string[] => list.map((e) => e.message);

/** A page on a backend that answers `net.status`; `net.stored` outlives it. */
function page(net: { status: number; stored: string | null }): {
  logger: ClientLogger;
  sent: string[];
  beacons: string[];
} {
  const sent: string[] = [];
  const beacons: string[] = [];
  const logger = new ClientLogger({
    nowIso: () => AT,
    send: async (entries) => {
      if (net.status === 204) sent.push(...texts(entries));
      return { ok: net.status === 204, status: net.status };
    },
    beacon: (entries) => void beacons.push(...texts(entries)),
    keep: (entries) => {
      net.stored = mergeKept(net.stored, entries);
      return true;
    },
    take: () => {
      const list = parseKept(net.stored);
      net.stored = null;
      return list;
    },
    schedule: () => () => {},
    mirror: () => {},
    notice: () => {},
  });
  return { logger, sent, beacons };
}

test('a full buffer drops debug, then info, then warn; an error is the last to go', () => {
  const buf = [entry('error', 'E1'), entry('warn', 'W1'), entry('debug', 'D1'), entry('info', 'I1'), entry('debug', 'D2'), entry('error', 'E2')];
  const cut = (max: number): string[] => {
    const copy = [...buf];
    assert.equal(trimEntries(copy, max), buf.length - max);
    return texts(copy);
  };
  assert.deepEqual(cut(6), ['E1', 'W1', 'D1', 'I1', 'D2', 'E2']);
  assert.deepEqual(cut(5), ['E1', 'W1', 'I1', 'D2', 'E2'], 'the oldest of the least severe');
  assert.deepEqual(cut(3), ['E1', 'W1', 'E2']);
  assert.deepEqual(cut(1), ['E2'], 'only errors left: the oldest goes');
});

test('the error that came before an outage outlives the polls that fail during it', async () => {
  const net = { status: 0, stored: null };
  const p = page(net);
  p.logger.error('THE CAUSE');
  for (let i = 0; i < MAX_BUFFER_ENTRIES * 3; i++) p.logger.warn(`poll ${i} failed`);
  await p.logger.flush();
  assert.equal(p.logger.buffered, MAX_BUFFER_ENTRIES);

  net.status = 204;
  while (p.logger.buffered > 0) await p.logger.flush();
  assert.equal(p.sent[0], 'THE CAUSE');
  assert.equal(p.sent.at(-1), `poll ${MAX_BUFFER_ENTRIES * 3 - 1} failed`);
});

test('a dead token (401, 403) hands every line to the next page, later ones included', async () => {
  for (const status of [401, 403]) {
    const net: { status: number; stored: string | null } = { status, stored: null };
    const old = page(net);
    old.logger.info('before the refusal');
    await old.logger.flush();
    assert.equal(old.logger.off, true);
    old.logger.warn('after the refusal');
    old.logger.flushOnHide();
    assert.deepEqual(old.beacons, [], 'a dead token delivers nothing');

    net.status = 204;
    const next = page(net);
    next.logger.restore();
    next.logger.info('boot');
    await next.logger.flush();
    assert.deepEqual(next.sent, ['before the refusal', 'after the refusal', 'boot'], `status ${status}`);
    assert.equal(net.stored, null, 'taken once, delivered once');
  }
});

test('a route that does not exist (404) keeps nothing: the next page would be refused as well', async () => {
  const net = { status: 404, stored: null };
  const p = page(net);
  p.logger.error('to the void');
  await p.logger.flush();
  p.logger.error('and later');
  assert.equal(net.stored, null);
});

test('a window that closes during an outage keeps its lines; one that is only hidden holds on to them', async () => {
  const net: { status: number; stored: string | null } = { status: 0, stored: null };
  const p = page(net);
  p.logger.error('during the outage');
  await p.logger.flush();

  p.logger.flushOnHide(false);
  assert.equal(p.logger.buffered, 1, 'hidden: this page still delivers it itself');
  assert.equal(net.stored, null);

  p.logger.flushOnHide();
  assert.deepEqual(p.beacons, [], 'nothing is thrown at a backend that does not answer');
  assert.equal(p.logger.buffered, 0);
  assert.deepEqual(texts(parseKept(net.stored)), ['during the outage']);
});

test('the restart gap: what waited is kept at once, and comes back when the restart fails', async () => {
  const net: { status: number; stored: string | null } = { status: 204, stored: null };
  const p = page(net);
  p.logger.info('restart confirmed');
  p.logger.hold();
  assert.deepEqual(texts(parseKept(net.stored)), ['restart confirmed'], 'a new window can take it already');
  p.logger.info('during the gap');
  p.logger.resume();
  await p.logger.flush();
  assert.deepEqual(p.sent, ['restart confirmed', 'during the gap']);
  assert.equal(net.stored, null);
});

test('a page whose token died leaves the kept lines alone when the gap ends', async () => {
  const net: { status: number; stored: string | null } = { status: 401, stored: null };
  const p = page(net);
  p.logger.error('refused');
  await p.logger.flush();
  p.logger.hold();
  p.logger.resume();
  assert.deepEqual(texts(parseKept(net.stored)), ['refused'], 'it could only lose them');
});

test('the store is bounded, and anything in it that is not a line is left out', () => {
  const many = Array.from({ length: MAX_KEPT_ENTRIES + 20 }, (_, i) => entry('info', `line ${i}`));
  const kept = parseKept(mergeKept(mergeKept(null, [entry('error', 'E')]), many));
  assert.equal(kept.length, MAX_KEPT_ENTRIES);
  assert.equal(kept[0]?.message, 'E');

  for (const raw of [null, '', '{', '{}', '7', '[1,null,"x",{"level":"error"}]', '[{"level":"fatal","at":"a","message":"m"}]']) {
    assert.deepEqual(parseKept(raw), [], `${raw}`);
  }
  assert.deepEqual(parseKept('[{"level":"warn","at":"a","message":"m","extra":1}]'), [{ level: 'warn', at: 'a', message: 'm' }]);
});

test('a URL in a line loses its query: the browser quotes the WebSocket address, token and all', async () => {
  const net = { status: 204, stored: null };
  const p = page(net);
  // Chromium's own text for a refused WebSocket URL.
  p.logger.error("SyntaxError: Failed to construct 'WebSocket': The URL 'ws://127.0.0.1:99999/ws?token=SECRET' is invalid.");
  await p.logger.flush();
  assert.deepEqual(p.sent, ["SyntaxError: Failed to construct 'WebSocket': The URL 'ws://127.0.0.1:99999/ws?…' is invalid."]);

  for (const [from, to] of [
    ['at f (http://h/a.js?v=1:2:3) | at http://h/b.js?v=1:4:5', 'at f (http://h/a.js?…:2:3) | at http://h/b.js?…:4:5'],
    ['http://h/a.js:2:3', 'http://h/a.js:2:3'],
    ['wss://h/ws?a=1&token=S', 'wss://h/ws?…'],
    ['is it a?.b or c?', 'is it a?.b or c?'],
    ['api GET /api/fs/list ?… → 200', 'api GET /api/fs/list ?… → 200'],
  ] as const) {
    assert.equal(stripQueries(from), to);
  }
});
