/**
 * Running `claude install latest` (Quality Q18, `.claude/plans/quality/PLAN-Q18.md`):
 * the spawn, what its output says, and the record that lets the next backend
 * find an installer this one left running. When to install, and what the
 * result means, is server/claude-update.ts.
 *
 * THE SPAWN (a hard-constraint seam, PROJECT-SCOPE § Hard technical
 * constraints): argv only, `shell: false`, the absolute path the PATH lookup
 * found, the two fixed arguments of INSTALL_ARGS — the version read from the
 * network is never one of them — and the sessions' own environment.
 *
 * IT OUTLIVES THIS PROCESS ON PURPOSE. The installer writes ~326 MB; a
 * backend that shuts down or hands over to a new one lets it finish instead
 * of cutting it off halfway. So it is a session of its own (`detached`), and
 * its output goes to a FILE: a pipe would break with this process and take
 * the installer down. The file is unlinked as soon as it is open — nothing to
 * clean up, and nothing stays in the data dir. Being its own process group is
 * also what lets the timeout end everything it started (it runs `npm` to
 * remove an old npm install), not only the installer itself.
 *
 * THE RECORD (`<dataDir>/claude-install.json`, 0600) names the running
 * installer by pid AND start time AND kernel boot, so a reused pid is never
 * taken for it — and never killed for it.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { CLAUDE_VERSION_SHAPE } from '../shared/claude-compat.ts';
import { atomicWriteFile, readSmallRegularFile, runChild } from './config.ts';
import type { Logger } from './config-log.ts';
import { parseBootId } from './previous-exit-model.ts';
import { plainObject } from './sanitise.ts';
import { outputLines } from './sessions-output.ts';

/** The whole argv after the binary. */
const INSTALL_ARGS = ['install', 'latest'];
/** What the UI and the log get of the installer's output. */
const FAILURE_LINE_MAX = 200;
/** The end of the output that is looked at: the reason is one of the last lines. */
const OUTPUT_TAIL_BYTES = 8192;
/** The record is three short fields. */
const RECORD_MAX_BYTES = 1024;
/** `/proc/<pid>/stat` is one line of numbers. */
const PROC_STAT_MAX_BYTES = 4096;

const NOT_STARTED = 'could not be started';
const TIMED_OUT = 'timed out';

/** How an installer run ended. `line` is untrusted text, already cleaned; '' when there is none. */
export interface InstallEnd {
  how: 'exit-zero' | 'exit-nonzero' | 'timed-out' | 'not-started';
  /** For the log: `exited with code 1`, `timed out` … */
  what: string;
  line: string;
}

interface InstallRun {
  binary: string;
  env: Record<string, string | undefined>;
  /** The user's home: no project folder's Claude Code settings take part. */
  cwd: string;
  /** Where the output file lives for the moment it has a name. */
  dataDir: string;
  timeoutMs: number;
  onStarted: (pid: number) => void;
}

/** A file error's code (`ENOSPC`); its message only repeats a path we know. */
function errnoOf(err: unknown): string {
  return (err as NodeJS.ErrnoException).code ?? 'unknown error';
}

/** SIGKILL a whole process group that may be gone already. */
function killGroup(leader: number): void {
  try {
    process.kill(-leader, 'SIGKILL');
  } catch {
    // Already gone.
  }
}

/**
 * The line of an installer's output that says why it failed: the last one
 * with words in it that is not advice to type a command (`Try running with
 * --force …` is what Claude Code ends with, and the UI shows no commands or
 * flags). Escape sequences and control characters are gone, and so is what may
 * be a credential: it goes to the log and the screen, so in doubt too much is
 * dropped, and a line that is dropped whole leaves the one before it.
 */
export function failureLine(output: string): string {
  const useful = outputLines(output)
    .filter((line) => !/(?:^|\s)--?[a-z]|`/i.test(line) && !MAY_HOLD_SECRET.test(line))
    .map((line) => line.split(' ').map(withoutCredentials).filter((word) => word !== '').join(' '))
    .filter((line) => /\p{L}/u.test(line));
  return (useful.at(-1) ?? '').slice(0, FAILURE_LINE_MAX);
}

/**
 * A line that names a secret, or a URL cut in two by a space inside its
 * password (a later word then holds the `@`): no part of it can be trusted.
 */
const MAY_HOLD_SECRET =
  /authorization|\b(?:bearer|basic)\s+\S{6}|passw|secret|cookie|token|api[-_ ]?key|credential|signature=|:\/\/[^\s@]*\s.*@/i;

/**
 * One word without `user:password@` (up to the LAST `@`: a password may hold
 * one, or a `/`; the scheme may be missing) and without a query string or
 * fragment (signed download URLs). With both signs in it, which part is the
 * password is a guess, so the whole word goes.
 */
function withoutCredentials(word: string): string {
  if (word.includes('@')) return /[?#]/.test(word) ? '' : word.slice(word.lastIndexOf('@') + 1);
  return word.replace(/[?#].+$/, '');
}

/** The last OUTPUT_TAIL_BYTES of the open file, from the first whole line on. */
function readTail(fd: number): string {
  const size = fstatSync(fd).size;
  const buffer = Buffer.alloc(Math.min(size, OUTPUT_TAIL_BYTES));
  const read = readSync(fd, buffer, 0, buffer.length, size - buffer.length);
  const text = buffer.subarray(0, read).toString('utf8');
  // Half a line may be the second half of a credential nothing would recognise.
  return size > OUTPUT_TAIL_BYTES ? text.replace(/^[^\r\n]*/, '') : text;
}

/** Run the installer to its end (see the header). Never rejects. */
export async function runInstaller(run: InstallRun): Promise<InstallEnd> {
  let fd: number;
  try {
    const file = join(run.dataDir, `claude-install.${randomBytes(6).toString('hex')}.out`);
    fd = openSync(file, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_APPEND, 0o600);
    unlinkSync(file);
  } catch (err) {
    return { how: 'not-started', what: `${NOT_STARTED} (no output file: ${errnoOf(err)})`, line: '' };
  }
  const ended = await runChild<Omit<InstallEnd, 'line'>>({
    start: () => {
      const child = spawn(run.binary, INSTALL_ARGS, {
        stdio: ['ignore', fd, fd],
        shell: false,
        detached: true,
        cwd: run.cwd,
        env: run.env,
      });
      if (child.pid !== undefined) run.onStarted(child.pid);
      return child;
    },
    timeoutMs: run.timeoutMs,
    kill: (child) => {
      if (child.pid !== undefined) killGroup(child.pid);
    },
    startThrew: () => new Error(NOT_STARTED),
    timedOut: () => new Error(TIMED_OUT),
    failed: () => new Error(NOT_STARTED),
    closed: (code) => ({
      how: code === 0 ? 'exit-zero' : 'exit-nonzero',
      what: code === null ? 'was ended by a signal' : `exited with code ${code}`,
    }),
  }).catch((err: Error) => ({
    how: err.message === TIMED_OUT ? ('timed-out' as const) : ('not-started' as const),
    what: err.message,
  }));
  let line = '';
  try {
    line = failureLine(readTail(fd));
  } catch {
    // An unreadable output is no output.
  }
  closeSync(fd);
  return { ...ended, line };
}

/** The installer a backend started, as the next one finds it. */
export interface InstallRecord {
  pid: number;
  /** `processIdentity(pid)` when it was started. */
  identity: string;
  /** The version it was started for. */
  latest: string;
}

/**
 * Which process `pid` is — kernel boot and start time — or null when there is
 * none (a zombie has ended). A pid alone may be anyone's by the next boot.
 */
function processIdentity(pid: number): string | null {
  const boot = readSmallRegularFile('/proc/sys/kernel/random/boot_id', PROC_STAT_MAX_BYTES);
  const stat = readSmallRegularFile(`/proc/${pid}/stat`, PROC_STAT_MAX_BYTES);
  if (boot.kind !== 'text' || stat.kind !== 'text') return null;
  // `pid (comm) state …`: comm may hold spaces and parentheses, so the fields
  // count from the LAST one. starttime is field 22, state field 3.
  const fields = stat.text.slice(stat.text.lastIndexOf(')') + 2).split(' ');
  const started = fields[19];
  if (fields[0] === 'Z' || started === undefined) return null;
  return `${parseBootId(boot.text) ?? 'unknown'}/${started}`;
}

/** Write the record of the installer just started. A failure costs only the next backend's knowledge of it. */
export function writeInstallRecord(file: string, pid: number, latest: string, log: Logger): void {
  const identity = processIdentity(pid);
  if (identity === null) return; // It ended already.
  const record: InstallRecord = { pid, identity, latest };
  try {
    atomicWriteFile(file, `${JSON.stringify(record)}\n`);
  } catch (err) {
    log('warn', `could not record the running Claude Code install: ${errnoOf(err)}`);
  }
}

export function removeInstallRecord(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    // Absent — the normal case.
  }
}

/** The recorded installer when it is STILL RUNNING, else null (and the stale record is gone). */
export function readRunningInstall(file: string): InstallRecord | null {
  const read = readSmallRegularFile(file, RECORD_MAX_BYTES);
  if (read.kind === 'missing') return null;
  const record = read.kind === 'text' ? parseInstallRecord(read.text) : null;
  if (record !== null && processIdentity(record.pid) === record.identity) return record;
  removeInstallRecord(file);
  return null;
}

/** A record another process could have written: every field is checked. */
function parseInstallRecord(text: string): InstallRecord | null {
  let value: Record<string, unknown> | undefined;
  try {
    value = plainObject(JSON.parse(text));
  } catch {
    return null;
  }
  const { pid, identity, latest } = value ?? {};
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1) return null;
  if (typeof identity !== 'string') return null;
  if (typeof latest !== 'string' || !CLAUDE_VERSION_SHAPE.test(latest)) return null;
  return { pid, identity, latest };
}

/**
 * Has the recorded installer ended? One that is not done `timeoutMs` after its
 * adoption is ended here, its group with it. `adoptedForMs` comes from a
 * monotonic clock: the wall clock steps (a Windows sleep, a WSL re-sync), and
 * counting from a recorded start would kill too early, or never.
 */
export function adoptedInstallEnded(
  record: InstallRecord,
  adoptedForMs: number,
  timeoutMs: number,
): 'no' | 'ended' | 'timed-out' {
  if (processIdentity(record.pid) !== record.identity) return 'ended';
  if (adoptedForMs < timeoutMs) return 'no';
  killGroup(record.pid);
  return 'timed-out';
}
