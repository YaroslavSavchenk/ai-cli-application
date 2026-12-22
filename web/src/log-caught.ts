/**
 * Log lines for errors a `.catch` handles (Quality Q20). `api.ts` writes a line
 * for every request that fails, so a catch block behind a request says nothing.
 * But the same block also catches a fault in the code that handles the answer,
 * and that one never reaches window 'error': it became "the backend is gone" or
 * an empty list, with no trace. `logCaught` tells the two apart.
 *
 * Not in `log.ts`: that module is the transport and knows nothing of requests.
 */
import { formatError, log } from './log.ts';

/** Errors that already have their line. */
const logged = new WeakSet<object>();
/** Lines already written: a poll meets the same fault every few seconds. */
const written = new Set<string>();

/** `err` has its line; a catch block further up need not write another. */
export function markLogged(err: unknown): void {
  if (typeof err === 'object' && err !== null) logged.add(err);
}

/**
 * One error line for a caught fault nobody logged yet; the same line at most
 * once per page. `where` names the work that failed, never user data.
 */
export function logCaught(where: string, err: unknown): void {
  if (typeof err === 'object' && err !== null && logged.has(err)) return;
  const line = `${where}: ${formatError(err)}`;
  if (written.has(line)) return;
  written.add(line);
  log.error(line);
}
