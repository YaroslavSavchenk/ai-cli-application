/**
 * A session's traffic summary line — `flushOutputLog` in
 * server/sessions-state.ts (`<id> output N bytes in M chunk(s) over Tms`, the
 * same for input). PLAN-QUALITY Q12: the duration is measured on a MONOTONIC
 * clock. The WSL2 wall clock is stepped back by its resyncs; measured on
 * `Date.now()` a summary once read `over -844ms` (and failed
 * `logging.test.ts`'s `over \d+ms`).
 *
 * How: the function called directly on a fresh session, with `Date.now`
 * mocked to a minute in the past — the wall clock stepping back between the
 * session's start and its summary — and with `performance.now` stepped by hand
 * for the once-a-minute rule (Q20: once a second these were 81 % of the log).
 *
 * NOT claimed: the summary's place in server.log and its byte counts on a real
 * server (`logging.test.ts`, the ws input/output lines).
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { flushOutputLog, newSession } from '../../server/sessions-state.ts';
import { sessionInfo } from '../helpers/session-info.ts';

test('a wall clock stepped back never makes a traffic summary\'s duration negative', () => {
  const session = newSession(sessionInfo(), false);
  session.outBytes = 12;
  session.outChunks = 2;
  session.inBytes = 3;
  session.inFrames = 3;
  const lines: string[] = [];
  const stepped = Date.now() - 60_000;
  const now = mock.method(Date, 'now', () => stepped);
  try {
    flushOutputLog((_level, message) => lines.push(message), 'S1', session, true);
  } finally {
    now.mock.restore();
  }
  assert.equal(lines.length, 2, `one output and one input line: ${JSON.stringify(lines)}`);
  for (const line of lines) {
    const ms = /over (-?\d+)ms$/.exec(line)?.[1];
    assert.ok(ms !== undefined, `a duration in ${line}`);
    assert.ok(Number(ms) >= 0 && Number(ms) < 60_000, `a duration from a monotonic clock, not the stepped wall: ${line}`);
  }
});

test('one line per direction per session per minute, however much passes; a forced one at once', () => {
  let clock = 1_000;
  const now = mock.method(performance, 'now', () => clock);
  try {
    const session = newSession(sessionInfo(), false);
    const lines: string[] = [];
    const chunk = (force = false): void => {
      session.outBytes += 10;
      session.outChunks += 1;
      session.inBytes += 1;
      session.inFrames += 1;
      flushOutputLog((_level, message) => lines.push(message), 'S1', session, force);
    };
    // Ten chunks a second for 59.9 s: nothing yet.
    for (let i = 0; i < 599; i += 1) {
      clock += 100;
      chunk();
    }
    assert.deepEqual(lines, []);
    clock += 100;
    chunk();
    assert.deepEqual(lines, [
      'S1 output 6000 bytes in 600 chunk(s) over 60000ms',
      'S1 input 600 bytes in 600 frame(s) over 60000ms',
    ]);
    // The next minute starts from zero; the session's end does not wait for it.
    clock += 5_000;
    chunk(true);
    assert.deepEqual(lines.slice(2), [
      'S1 output 10 bytes in 1 chunk(s) over 5000ms',
      'S1 input 1 bytes in 1 frame(s) over 5000ms',
    ]);
  } finally {
    now.mock.restore();
  }
});
