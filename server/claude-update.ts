/**
 * Claude Code kept on its latest version (Quality Q18,
 * `.claude/plans/quality/PLAN-Q18.md`): is a newer one out, and the one
 * install that brings it. `ClaudeUpdater` holds the `update` half of GET
 * /api/runtime's `claude` member and answers POST /api/claude/update.
 *
 * THE CHECK: one anonymous GET, right after listen and then hourly. A fixed
 * https URL, no redirect followed, 5 s, at most 64 bytes, and believed only
 * when it is exactly `X.Y.Z` (shared/claude-compat.ts). What it says is
 * COMPARED and shown, never put in argv. No answer is one info line and
 * nothing in the UI.
 *
 * THE INSTALL (server/claude-install.ts) runs by itself at most once per
 * backend start, from the start check only, and never for a Claude Code that
 * is not a native install, or with DISABLE_AUTOUPDATER or DISABLE_UPDATES set.
 * Everything after that is the user's button — which DISABLE_UPDATES takes
 * away too, because Claude Code then refuses an install asked for by hand.
 * Both are read from the environment ONLY: one set in Claude Code's own
 * `~/.claude/settings.json` is not seen here. `claude install latest` also
 * saves `latest` as Claude Code's own update channel, in that same file
 * (accepted: it is the command the user asked for).
 *
 * THE START CHECK is the first answer, not the first question: WSL often has
 * no network the moment Windows boots, and one failed request must not cost
 * the whole run its install. It takes two answers, the latest version and the
 * installed one; while either is missing both are asked again after
 * FIRST_RETRIES_MS. `checking` — which makes the browser hold a launch — is
 * said until both first answers are in (at most 5 s), never for a retry.
 *
 * The installer's exit code does not decide:
 * Claude Code's own updater runs inside the sessions and can win the race, so
 * the version probe that follows (server/claude-version.ts `reprobe`) does.
 *
 * A BACKEND THAT LEAVES DURING AN INSTALL leaves the installer running: 326 MB
 * cut off halfway helps nobody. The next backend finds its record and shows
 * `installing` until it ends, instead of starting a second one.
 *
 * It never gates anything: no launch is refused or delayed here.
 */
import { homedir } from 'node:os';
import { realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import type { ClaudeUpdateStatus } from '../shared/protocol.ts';
import { CLAUDE_VERSION_SHAPE, compareClaudeVersion } from '../shared/claude-compat.ts';
import {
  adoptedInstallEnded,
  readRunningInstall,
  removeInstallRecord,
  runInstaller,
  writeInstallRecord,
  type InstallEnd,
  type InstallRecord,
} from './claude-install.ts';
import type { ClaudeVersionWatch } from './claude-version.ts';
import { describeError, errorClass, oneLine, type Logger } from './config-log.ts';
import { isUnder } from './fsbrowse.ts';
import { resolveOnPath } from './tools.ts';
import { readCappedText, type FetchLike } from './update-release.ts';

/** Appended to the release host. */
const LATEST_PATH = '/claude-code-releases/latest';
const CHECK_TIMEOUT_MS = 5000;
/** The whole legitimate body is one version of at most 29 characters. */
const CHECK_MAX_BYTES = 64;
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
/** The gaps before each retry of a start check without both answers: with what a request and a probe may take, all within five minutes of the start. */
const FIRST_RETRIES_MS = [5_000, 15_000, 45_000, 120_000];
/** ~326 MB on a slow line; past this the installer hangs and is killed. */
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
/** The wait before the version is asked once more when the probe right after an install gave none. */
const VERSION_RETRY_MS = 2000;
/** How often an installer a previous backend started is looked at. */
const ADOPTED_POLL_MS = 1000;
/** Where a native install keeps its versions, under the user's home. */
const NATIVE_VERSIONS = join('.local', 'share', 'claude', 'versions');

/** The answers of POST /api/claude/update that are not a 202. */
export const CLAUDE_UPDATE_OFF = 'Claude Code cannot be updated from here.';
export const CLAUDE_UPDATE_RUNNING = 'Claude Code is already being updated.';
export const CLAUDE_UPDATE_CURRENT = 'Claude Code is already up to date.';

/** What the UI shows when the installer itself gave no usable reason. */
const FAILED_TIMEOUT = 'The update took too long and was stopped.';
const FAILED_START = 'The update could not be started.';
const FAILED_SILENT = 'The update stopped before it was done.';
const FAILED_UNCHANGED = 'The update ended, but Claude Code is not on the latest version.';
const FAILED_UNREAD = 'The update ended, but Claude Code does not say which version it is.';

type Env = Record<string, string | undefined>;

interface ClaudeUpdaterOptions {
  /** False: a dev backend without its switch. No check, no install, state `off`. */
  enabled: boolean;
  /** The sessions' environment, read per use (production: `ptyEnv`). */
  env: () => Env;
  log: Logger;
  watch: Pick<ClaudeVersionWatch, 'version' | 'recheck' | 'reprobe'>;
  /** `resolveClaudeReleasesBase()`. */
  releasesBase: string;
  dataDir: string;
  /** `<dataDir>/claude-install.json`. */
  installFile: string;
  /** Test seams: a fetch that fails on cue, and the clocks. */
  fetchImpl?: FetchLike;
  intervalMs?: number;
  firstRetriesMs?: readonly number[];
  installTimeoutMs?: number;
}

/** The latest released version, or a rejection that says what was wrong with the answer. */
async function fetchLatest(base: string, doFetch: FetchLike): Promise<string> {
  const res = await doFetch(`${base}${LATEST_PATH}`, {
    redirect: 'error',
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  const text = (await readCappedText(res, CHECK_MAX_BYTES)).trim();
  if (!CLAUDE_VERSION_SHAPE.test(text)) throw new Error('not a version');
  return text;
}

/** Set to something that is not a plain "no": how Claude Code reads its own switches. */
function isSet(value: string | undefined): boolean {
  return value !== undefined && !/^(?:|0|false|no|off)$/i.test(value.trim());
}

/** The absolute path of the `claude` on PATH when it is a native install, else null. */
async function nativeBinary(env: Env): Promise<string | null> {
  const home = env['HOME'];
  const binary = await resolveOnPath('claude', env);
  if (binary === null || home === undefined || !isAbsolute(home)) return null;
  try {
    const [real, versions] = await Promise.all([realpath(binary), realpath(join(home, NATIVE_VERSIONS))]);
    return isUnder(real, versions) ? binary : null;
  } catch {
    return null; // No such folder: another kind of install.
  }
}

export class ClaudeUpdater {
  readonly #opts: ClaudeUpdaterOptions;
  readonly #log: Logger;
  /** `idle` is what status() derives `off`, `current` or `available` from. */
  #phase: 'checking' | 'idle' | 'installing' | 'failed' = 'idle';
  #latest: string | null = null;
  #error: string | null = null;
  /** The `claude` on PATH is a native install, as of the last check or install. */
  #native = false;
  /** DISABLE_UPDATES: Claude Code refuses every install. */
  readonly #blocked: boolean;
  /** The next retry of the start check, or after it the next hourly check. */
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor(opts: ClaudeUpdaterOptions) {
    this.#opts = opts;
    this.#log = opts.log;
    this.#blocked = isSet(opts.env()['DISABLE_UPDATES']);
  }

  /** The `claude.update` member of GET /api/runtime. No I/O: it is polled. */
  status(): ClaudeUpdateStatus {
    const latest = this.#latest;
    const answer = (state: ClaudeUpdateStatus['state'], error: string | null = null): ClaudeUpdateStatus => ({
      state,
      latest,
      error,
    });
    if (!this.#opts.enabled) return answer('off');
    if (this.#phase === 'checking' || this.#phase === 'installing') return answer(this.#phase);
    if (this.#blocked) return answer('off');
    // A failure stands until Claude Code IS new enough, whoever did that.
    if (this.#phase === 'failed' && !this.#installed(latest)) {
      // The version has been read since, and it is an old one.
      const read = this.#error === FAILED_UNREAD && this.#version() !== null;
      return answer('failed', read ? FAILED_UNCHANGED : this.#error);
    }
    if (!this.#native || this.#version() === null) return answer('off');
    return answer(latest === null || this.#installed(latest) ? 'current' : 'available');
  }

  /**
   * POST /api/claude/update: start the install now. Synchronous up to the
   * state change, so two requests can never both start one, and the next
   * GET /api/runtime already says `installing`.
   */
  request(): 'started' | 'running' | 'current' | 'off' {
    if (this.#stopped) return 'off';
    const { state } = this.status();
    if (state === 'available' || state === 'failed') {
      this.#startInstall('asked for by the user');
      return 'started';
    }
    return state === 'current' || state === 'off' ? state : 'running';
  }

  /**
   * The start check, called after listen and never awaited by boot. `probed`
   * is the version watch's first probe, which runs at the same time.
   */
  async start(probed: Promise<void>): Promise<void> {
    if (!this.#opts.enabled) return;
    const running = readRunningInstall(this.#opts.installFile);
    if (running !== null) {
      this.#phase = 'installing';
      this.#latest = running.latest;
      this.#log('info', `an install of Claude Code ${running.latest} is still running (pid ${running.pid}); waiting for it`);
      this.#arm();
      this.#watchAdopted(running);
      return;
    }
    if (isSet(this.#opts.env()['DISABLE_AUTOUPDATER']) || this.#blocked) {
      this.#log('info', 'Claude Code is not updated by itself: DISABLE_AUTOUPDATER or DISABLE_UPDATES is set');
    }
    this.#phase = 'checking';
    const [answered] = await Promise.all([this.#check(), probed]);
    this.#phase = 'idle';
    this.#startChecked(answered, 0);
  }

  /** The start check was asked `retries + 1` times: act on its two answers, or ask again later. */
  #startChecked(answered: boolean, retries: number): void {
    if (this.#stopped) return;
    const gap = (this.#opts.firstRetriesMs ?? FIRST_RETRIES_MS)[retries];
    if ((!answered || this.#version() === null) && gap !== undefined) {
      this.#timer = setTimeout(() => {
        void this.#checkAgain().then((late) => this.#startChecked(late, retries + 1));
      }, gap);
      this.#timer.unref();
      return;
    }
    this.#arm();
    // Without both answers it is not `available`.
    if (this.status().state !== 'available' || isSet(this.#opts.env()['DISABLE_AUTOUPDATER'])) return;
    this.#startInstall('at the start of the app');
  }

  /** Shutdown and restart teardown. A running installer is left to finish (see the header). */
  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
    if (this.#phase === 'installing') {
      this.#log('info', 'the Claude Code install goes on without this backend; the next start waits for it');
    }
  }

  /** The probed version, or null when the probe gave none (garbage, a timeout, missing). */
  #version(): string | null {
    const version = this.#opts.watch.version();
    return version !== null && CLAUDE_VERSION_SHAPE.test(version) ? version : null;
  }

  /** Is the Claude Code on PATH at least `target`? */
  #installed(target: string | null): boolean {
    const version = this.#version();
    return version !== null && target !== null && compareClaudeVersion(version, target) >= 0;
  }

  /** The hourly check; it only ever offers. */
  #arm(): void {
    this.#timer = setTimeout(() => {
      void this.#checkAgain().then(() => {
        if (!this.#stopped) this.#arm();
      });
    }, this.#opts.intervalMs ?? CHECK_INTERVAL_MS);
    this.#timer.unref();
  }

  /** Any check but the first: the binary may have been replaced meanwhile, or its version still be unknown. */
  async #checkAgain(): Promise<boolean> {
    const [answered] = await Promise.all([this.#check(), this.#opts.watch.recheck()]);
    return answered;
  }

  /** Was there an answer? Never rejects. The PATH lookup runs beside the request, not before it. */
  async #check(): Promise<boolean> {
    const [answered, binary] = await Promise.all([this.#ask(), nativeBinary(this.#opts.env())]);
    this.#native = binary !== null;
    return answered;
  }

  /** Ask which version is the latest; without an answer the last one stands. */
  async #ask(): Promise<boolean> {
    let latest: string;
    try {
      latest = await fetchLatest(this.#opts.releasesBase, this.#opts.fetchImpl ?? ((url, init) => fetch(url, init)));
    } catch (err) {
      // An Error of ours says what; any other (TypeError: offline or a redirect) only its class.
      const what = err instanceof Error && err.constructor === Error ? err.message : errorClass(err);
      this.#log('info', `the check for a newer Claude Code got no usable answer (${what})`);
      return false;
    }
    if (latest === this.#latest) return true;
    this.#log('info', `the latest Claude Code is ${latest}`);
    this.#latest = latest;
    // A failure was about the version before this one.
    if (this.#phase === 'failed') this.#phase = 'idle';
    return true;
  }

  #startInstall(why: string): void {
    this.#phase = 'installing';
    this.#error = null;
    this.#install(why).catch((err: unknown) => {
      this.#fail(FAILED_SILENT, `went wrong: ${describeError(err)}`);
    });
  }

  async #install(why: string): Promise<void> {
    const { env: readEnv, dataDir, installFile } = this.#opts;
    const env = readEnv();
    const target = this.#latest;
    const binary = await nativeBinary(env);
    if (this.#stopped) return;
    if (binary === null || target === null) {
      // Replaced by another kind of install since the last check: not ours to touch.
      this.#native = false;
      this.#phase = 'idle';
      this.#log('info', 'Claude Code is not a native install any more; nothing was installed');
      return;
    }
    this.#log('info', `installing Claude Code ${target} over ${this.#version() ?? 'an unknown version'}, ${why}: ${oneLine(binary)}`);
    const at = performance.now();
    const end = await runInstaller({
      binary,
      env,
      cwd: env['HOME'] ?? homedir(),
      dataDir,
      timeoutMs: this.#opts.installTimeoutMs ?? INSTALL_TIMEOUT_MS,
      onStarted: (pid) => writeInstallRecord(installFile, pid, target, this.#log),
    });
    await this.#ended(target, end, `after ${Math.round(performance.now() - at)}ms`);
  }

  /** Wait for the installer a previous backend started. */
  #watchAdopted(record: InstallRecord): void {
    const timeoutMs = this.#opts.installTimeoutMs ?? INSTALL_TIMEOUT_MS;
    const adoptedAt = performance.now();
    const poll = setInterval(() => {
      if (this.#stopped) {
        clearInterval(poll);
        return;
      }
      const state = adoptedInstallEnded(record, performance.now() - adoptedAt, timeoutMs);
      if (state === 'no') return;
      clearInterval(poll);
      const end: InstallEnd =
        state === 'ended'
          ? { how: 'exit-nonzero', what: 'ended', line: '' }
          : { how: 'timed-out', what: 'timed out', line: '' };
      void this.#ended(record.latest, end, '(started by the previous backend)');
    }, ADOPTED_POLL_MS);
    poll.unref();
  }

  /** The installer is gone: probe the version, and let only that answer decide. */
  async #ended(target: string, end: InstallEnd, detail: string): Promise<void> {
    if (this.#stopped) return; // The record is the next backend's by now.
    removeInstallRecord(this.#opts.installFile);
    await this.#opts.watch.reprobe();
    if (this.#version() === null && !this.#stopped) {
      // Its very first start can be slow enough to be taken for a hang.
      await pause(VERSION_RETRY_MS, undefined, { ref: false });
      await this.#opts.watch.reprobe();
    }
    this.#native = (await nativeBinary(this.#opts.env())) !== null;
    if (this.#stopped) return;
    if (this.#installed(target)) {
      this.#phase = 'idle';
      this.#log('info', `Claude Code ${this.#version()} is installed; the installer ${end.what} ${detail}`);
      return;
    }
    // An exit 0 that changed nothing ends on a cheerful line, which is no reason.
    const reason = {
      'exit-zero': this.#version() === null ? FAILED_UNREAD : FAILED_UNCHANGED,
      'exit-nonzero': end.line === '' ? FAILED_SILENT : end.line,
      'timed-out': FAILED_TIMEOUT,
      'not-started': FAILED_START,
    }[end.how];
    this.#fail(reason, `${end.what} ${detail}, now ${this.#version() ?? 'an unknown version'}; last line ${JSON.stringify(end.line)}`);
  }

  #fail(error: string, detail: string): void {
    this.#phase = 'failed';
    this.#error = error;
    this.#log('warn', `the install of Claude Code ${this.#latest} did not work: ${detail}`);
  }
}
