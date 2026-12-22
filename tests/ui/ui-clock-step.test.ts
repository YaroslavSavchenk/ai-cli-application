/**
 * A wall clock that steps (WSL's was seen going back ~2.5 s, 2026-12-22) must
 * not stretch or cut a wait the page measures itself: the click block after a
 * drag (`web/src/ui/dnd.ts`), the armed `sure?` of a list row or a tab
 * (`ArmedSet`, `web/src/ui/util.ts`) and the hold before a mascot appears
 * (`web/src/mascot/feed.ts`).
 *
 * How: the real modules on the DOM double, each with its DEFAULT clock.
 * `performance.now` and `Date.now` are two fakes the test moves apart. The
 * waits of `session-start.ts`, `runtime-poll.ts` and `log-streak.ts` are pinned
 * the same way in their own tests, which move `performance.now` only.
 *
 * Why it matters: nothing fails loudly. After a drag every click was ignored
 * for seconds, and a tab's `sure?` stayed armed past its three.
 *
 * NOT claimed: times compared with a server stamp (`Up`, `5 minutes ago`, the
 * GitHub code's countdown) — those are wall-clock by nature.
 */
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatch, installDom, type FakeElement } from '../helpers/fake-dom.ts';
import { readSource } from '../helpers/helpers.ts';

const dom = installDom();

const START = 1_760_000_000_000;
let mono = 0;
let wall = START;
mock.method(performance, 'now', () => mono);
mock.method(Date, 'now', () => wall);
/** Real time passes on both clocks; `step` is what the wall clock jumps on top. */
function pass(ms: number, step = 0): void {
  mono += ms;
  wall += ms + step;
}

const DND = (await import(new URL('../../web/src/ui/dnd.ts', import.meta.url).href)) as {
  armDrag(source: FakeElement, ignore: string | null, makeSpec: () => unknown): void;
  CLICK_SWALLOW_MS: number;
};
const { ArmedSet } = (await import(new URL('../../web/src/ui/util.ts', import.meta.url).href)) as {
  ArmedSet: new () => { trigger(id: string, rerender: () => void): boolean; isArmed(id: string): boolean };
};
const { MascotFeed } = await import('../../web/src/mascot/feed.ts');

const row = dom.doc.createElement('button');
dom.body.append(row);
DND.armDrag(row, null, () => ({ kind: 'tab', viewId: 'v1', label: 'one' }));
let clicks = 0;
row.addEventListener('click', () => {
  clicks += 1;
});
/** Drag `row` a little and cancel: the click that follows is the drag's. */
function dragAndCancel(): void {
  dispatch(row, 'pointerdown', { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
  dispatch(dom.body, 'pointermove', { clientX: 60, clientY: 40, pointerId: 1 });
  dispatch(dom.body, 'keydown', { key: 'Escape' });
}

beforeEach(() => {
  mono += 60_000;
  wall = START + mono;
  clicks = 0;
  dom.win.timers.length = 0;
});

test('the click block after a drag lasts its 80 ms, whichever way the wall clock steps', () => {
  for (const step of [-2_500, 2_500]) {
    clicks = 0;
    dragAndCancel();
    pass(DND.CLICK_SWALLOW_MS - 1, step);
    row.click();
    assert.equal(clicks, 0, `step ${step}: the drag's own click is still swallowed`);
    pass(1);
    row.click();
    assert.equal(clicks, 1, `step ${step}: the user's next click counts`);
  }
});

test('an armed `sure?` stands three seconds, whichever way the wall clock steps', () => {
  const armed = new ArmedSet();
  let drawn = 0;
  const rerender = (): void => {
    drawn += 1;
  };
  assert.equal(armed.trigger('a', rerender), false);
  pass(1_000, 5_000);
  assert.equal(armed.isArmed('a'), true, 'a step forward does not disarm it under the pointer');
  pass(2_100, -10_000);
  assert.equal(armed.isArmed('a'), false, 'a step back does not keep it armed');
  for (const t of dom.win.timers.splice(0)) t.fn();
  assert.equal(drawn, 2, 'armed, then drawn back to ×');
  assert.equal(armed.trigger('a', rerender), false, 'the next click asks again: it ends nothing');
});

test('a mascot appears after its hold, also when the wall clock stepped back meanwhile', async () => {
  const counts: number[] = [];
  const feed = new MascotFeed({
    getSessions: async () => [{ id: 's1', status: 'running', attention: true, pendingSince: '2026-12-22T10:00:00.000Z' }],
    getPrefs: async () => ({}),
    onCount: (n) => counts.push(n),
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  await feed.poll();
  assert.deepEqual(counts, [], 'a rise has to hold first');
  pass(2_000, -2_500);
  await feed.poll();
  assert.deepEqual(counts, [1]);
});

test('the restart, update, token and offline waits are given the monotonic clock', () => {
  // Source text, because only these two modules hold the wiring and both pull
  // in the whole app. `runtimeFacts` is the one wall-clock reader left: it
  // compares with the server's start time.
  assert.equal(readSource('web', 'src', 'main-shell.ts').includes('Date.now'), false);
  assert.equal(readSource('web', 'src', 'ui', 'update.ts').split('Date.now').length - 1, 1);
});
