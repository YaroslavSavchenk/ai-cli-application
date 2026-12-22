/**
 * Failure streaks of the polls (Quality Q20). While the backend is gone the
 * session poll fails the same way every 3 s: written one by one, an outage of
 * minutes pushes the lines from its own beginning out of the log. So the first
 * failure is written at once, the identical ones after it are counted, and one
 * line at the end says how many and how long. Another status or message is
 * news: it ends the streak and starts the next.
 *
 * The failing half of what `server/poll-log.ts` does for successful polls; that
 * one counts per minute, which cannot say when a failure began or ended.
 */
import { log, onLeave } from './log.ts';

interface Streak {
  /** The route as a log line shows it. */
  route: string;
  /** The failure without its timing: equal text is the same failure. */
  what: string;
  count: number;
  since: number;
}

/** By request, query and body included: two open files do not end each other's streak. */
const streaks = new Map<string, Streak>();

/** One failure of the poll `key`. True when it is new and its line must be written. */
export function pollFailed(key: string, route: string, what: string): boolean {
  const running = streaks.get(key);
  if (running?.what === what) {
    running.count += 1;
    return false;
  }
  end(key, 'then failed in another way');
  streaks.set(key, { route, what, count: 1, since: performance.now() });
  return true;
}

/** The poll `key` got its answer. */
export function pollAnswered(key: string): void {
  end(key, 'then answered again');
}

/** A failure that never repeated has its own line and needs no second one. */
function end(key: string, how: string): void {
  const s = streaks.get(key);
  if (s === undefined) return;
  streaks.delete(key);
  if (s.count === 1) return;
  const seconds = Math.round((performance.now() - s.since) / 1000);
  log.warn(`api ${s.route} failed ${s.count} times in ${seconds}s, ${how}: ${s.what}`);
}

onLeave(() => {
  for (const key of [...streaks.keys()]) end(key, 'until the page closed');
});
