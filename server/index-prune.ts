/**
 * When the installed app removes what it no longer needs (server/app-prune.ts):
 * once per run, PRUNE_DELAY_MS after the first window connected — by then the
 * start is over and a version that did not work has shown it — and never while
 * an update or a restart handoff is under way: then the wait starts again.
 *
 * PLAN-QUALITY Q19 (`.claude/plans/PLAN-QUALITY.md`). A piece of
 * server/index.ts (the composition root), which passes what "busy" means and
 * stops it at shutdown. Siblings: server/index-banner.ts,
 * server/index-stores.ts, server/index-update.ts, server/index-restart.ts,
 * server/index-claude.ts, server/index-ptyhost.ts.
 *
 * AI_SM_PRUNE_DELAY_MS moves the delay, for the tests that wait for it.
 */
import { removeOldVersions, removeRetiredFiles } from './app-prune.ts';
import { envMs } from './config.ts';
import { scoped, type Logger } from './config-log.ts';

const PRUNE_DELAY_MS = 60_000;

interface PruneInput {
  log: Logger;
  /** A developer clone has no versions to remove, and its data dir is the developer's. */
  installed: boolean;
  /** The version dir this process runs from. */
  appDir: string;
  dataDir: string;
  /** An update, a restart handoff or a shutdown is under way. Asked again for every file. */
  busy: () => boolean;
}

interface PruneWiring {
  /** The first window of this run is there: start the wait. */
  windowConnected: () => void;
  stop: () => void;
}

export function createPruneWiring({ log, installed, appDir, dataDir, busy }: PruneInput): PruneWiring {
  if (!installed) return { windowConnected: () => undefined, stop: () => undefined };
  const delayMs = envMs('AI_SM_PRUNE_DELAY_MS', PRUNE_DELAY_MS, log, { floor: 100 });
  let timer: NodeJS.Timeout | undefined;
  const run = (): void => {
    if (busy()) {
      wait();
      return;
    }
    const opts = { appDir, dataDir, log: scoped(log, 'cleanup'), mayContinue: () => !busy() };
    removeRetiredFiles(opts);
    void removeOldVersions(opts);
  };
  const wait = (): void => {
    timer = setTimeout(run, delayMs);
    timer.unref();
  };
  return { windowConnected: wait, stop: () => clearTimeout(timer) };
}
