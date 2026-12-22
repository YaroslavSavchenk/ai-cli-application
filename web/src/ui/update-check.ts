/**
 * `Check for updates` — the ONE check for a newer version of the APP, asked
 * from the Settings page (`./settings-service.ts`). The Claude Code notice
 * offered it too until Quality Q18; it answered about the wrong program. The
 * words and the answers are `./update-model.ts`'s; the caller paints its own
 * answer line through `CheckHooks`.
 *
 * The button says `Checking…` and takes no click while the check runs, so
 * there is never a second question to the release page.
 */
import * as api from '../api.ts';
import { log } from '../log.ts';
import { logCaught } from '../log-caught.ts';
import { readRuntime } from './runtime-poll.ts';
import { CHECK_BUSY, CHECK_FAILED, CHECK_LABEL, checkAnswer } from './update-model.ts';

/** How a caller shows the check it started. */
export interface CheckHooks {
  /** The check went out: the last answer is taken away. */
  begin(): void;
  /** The sentence the check earned (CHECK_FAILED when it did not answer); before the re-read. */
  answer(text: string, canUpdate: boolean): void;
  /** The runtime was re-read and applied after an answered check. */
  applied?(): void;
}

/**
 * Ask the backend to check NOW (Nocturne B6, D4). The answer lands through the
 * hooks, and then the app re-reads the runtime the ONE way it always does, so
 * the pill and the toast learn the same news through the same path.
 */
export async function runUpdateCheck(btn: HTMLButtonElement, hooks: CheckHooks): Promise<void> {
  if (btn.disabled) return;
  btn.disabled = true;
  btn.textContent = CHECK_BUSY;
  hooks.begin();
  let answered = false;
  try {
    const status = await api.checkForUpdates();
    const a = checkAnswer(status);
    hooks.answer(a.text, a.canUpdate);
    answered = true;
    log.info(`update check: ${status.reason ?? 'up to date'}`);
  } catch {
    hooks.answer(CHECK_FAILED, false);
    log.warn('the update check did not answer');
  } finally {
    btn.disabled = false;
    btn.textContent = CHECK_LABEL;
  }
  if (!answered) return;
  // The pill, the toast and every page read one state; nothing here writes
  // it, and a failed re-read simply leaves the last known runtime.
  try {
    await readRuntime();
    hooks.applied?.();
  } catch (err) {
    logCaught('update check', err);
    // Nothing to say: the 30 s poll asks again.
  }
}
