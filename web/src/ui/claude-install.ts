/**
 * Ask the backend to install the newest Claude Code — the one act behind the
 * card's `Install` and `Try again` (`./claude-notice.ts`) and the `Install` in
 * Settings (`./settings-service.ts`); Quality Q18,
 * `.claude/plans/quality/PLAN-Q18.md`. The page names no version: the server
 * installs the latest one it found itself. How it goes arrives with the
 * runtime answer, like every other state.
 */
import * as api from '../api.ts';
import { log } from '../log.ts';
import { logCaught } from '../log-caught.ts';
import { INSTALL_NOT_STARTED } from './claude-notice-model.ts';
import { readRuntime } from './runtime-poll.ts';

/** True while the request is out: a second press anywhere is no second question. */
let asking = false;

/** Answers the sentence to show when it could not be started, else null. */
export async function installClaude(): Promise<string | null> {
  if (asking) return null;
  asking = true;
  log.info('claude install: chosen');
  let failed: string | null = null;
  try {
    await api.installClaude();
  } catch (err) {
    // 409 = one already runs, which is what was asked for.
    if (!(err instanceof api.ApiError && err.status === 409)) {
      logCaught('claude install', err);
      failed = INSTALL_NOT_STARTED;
    }
  } finally {
    asking = false;
  }
  try {
    await readRuntime();
  } catch (err) {
    logCaught('claude install: runtime', err);
    // The poll asks again.
  }
  return failed;
}
