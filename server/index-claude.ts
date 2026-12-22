/**
 * The Claude Code wiring: which version the sessions launch (Nocturne D6,
 * `.claude/plans/nocturne/PLAN-D6.md`) and keeping it the latest one (Quality
 * Q18, `.claude/plans/quality/PLAN-Q18.md`). The dev-only
 * AI_SM_CLAUDE_VERSION_OVERRIDE (refused in the installed app), the
 * ClaudeVersionWatch and the ClaudeUpdater that GET /api/runtime reads, and
 * the GET /api/tools probe whose every real run tells the watch to check the
 * binary again.
 *
 * Called by server/index.ts at module load, BEFORE createStores (the
 * SessionManager reads the version for its early-exit log line). It spawns
 * nothing and asks nothing: index.ts calls `start()` from the `listening`
 * handler, so neither the probe nor the check delays boot. Siblings:
 * server/index-banner.ts, server/index-stores.ts, server/index-update.ts,
 * server/index-restart.ts.
 *
 * WHERE UPDATES ARE ON: the installed app, and a dev backend with
 * AI_SM_CLAUDE_UPDATE=1. AI_SM_CLAUDE_UPDATE=0 turns them off everywhere —
 * the installed app included, because the test suite and the release smoke
 * test boot installed bundles on a real machine and must never install there.
 */
import type { ClaudeStatus, ToolAvailability } from '../shared/protocol.ts';
import { DEFAULT_CLAUDE_RELEASES_BASE, resolveClaudeReleasesBase, type DataPaths } from './config.ts';
import { scoped, type Logger } from './config-log.ts';
import { ptyEnv } from './sessions-env.ts';
import { cachedProbe } from './tools.ts';
import { ClaudeUpdater } from './claude-update.ts';
import { ClaudeVersionWatch, resolveClaudeVersionOverride } from './claude-version.ts';

interface ClaudeWiringInput {
  log: Logger;
  /** True for an installed bundle: the override is then refused, and updates are on. */
  installed: boolean;
  paths: Pick<DataPaths, 'dataDir' | 'claudeInstallFile'>;
}

interface ClaudeWiring {
  /** The probed version, for the early-exit log line. */
  version: () => string | null;
  /** The `claude` member of GET /api/runtime. */
  status: () => ClaudeStatus;
  /** POST /api/claude/update (ApiDeps.claudeUpdate). */
  update: () => ReturnType<ClaudeUpdater['request']>;
  /** GET /api/tools (ApiDeps.tools). */
  tools: () => Promise<ToolAvailability>;
  /** After listen: the first probe and the first check. Never awaited by boot. */
  start: () => Promise<void>;
  /** Shutdown and restart teardown. */
  stop: () => void;
}

export function createClaudeWiring({ log, installed, paths }: ClaudeWiringInput): ClaudeWiring {
  const claudeLog = scoped(log, 'claude');
  const override = resolveClaudeVersionOverride(
    process.env['AI_SM_CLAUDE_VERSION_OVERRIDE'],
    installed,
    claudeLog,
  );
  const watch = new ClaudeVersionWatch({ env: ptyEnv, log: claudeLog, override });
  const tools = cachedProbe({ env: ptyEnv, onProbe: () => void watch.binaryChanged() });

  let releasesBase: string;
  try {
    releasesBase = resolveClaudeReleasesBase();
  } catch (err) {
    log('error', `refusing to start: ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  }
  if (releasesBase !== DEFAULT_CLAUDE_RELEASES_BASE) {
    claudeLog('warn', `the Claude Code release host is overridden via AI_SM_CLAUDE_RELEASES_BASE: ${releasesBase}`);
  }
  const wanted = process.env['AI_SM_CLAUDE_UPDATE'];
  // An overridden version is not the installed one: comparing it would install
  // over a Claude Code that needs nothing, and never see it work.
  const enabled = override === undefined && (wanted === '1' || (installed && wanted !== '0'));
  const updater = new ClaudeUpdater({
    enabled,
    env: ptyEnv,
    log: claudeLog,
    watch,
    releasesBase,
    dataDir: paths.dataDir,
    installFile: paths.claudeInstallFile,
  });

  return {
    version: () => watch.version(),
    status: () => ({ ...watch.status(), update: updater.status() }),
    update: () => updater.request(),
    tools,
    start: async () => {
      if (!enabled) claudeLog('info', 'this backend does not update Claude Code');
      const probed = watch.start();
      await Promise.all([probed, updater.start(probed)]);
    },
    stop: () => {
      watch.stop();
      updater.stop();
    },
  };
}
