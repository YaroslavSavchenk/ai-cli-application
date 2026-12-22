/**
 * What an installed app no longer needs, removed: old version directories
 * under `<app>/`, and the files of features that are gone from the data dir.
 * PLAN-QUALITY Q19 (`.claude/plans/PLAN-QUALITY.md`; user, 2026-12-22: "current
 * version and one previous"). WHEN it runs is server/index-prune.ts.
 *
 * WHY HERE TOO: the Setup prunes as well (installer/helpers/install-bundle.ps1,
 * the retention rule), but at install time — it must then spare the version the
 * old backend still runs from, and nothing removed that one afterwards. Four
 * versions of 187 MB were 97 % of the user's data dir.
 *
 * KEPT, always: the version this backend runs from, the one `current` names,
 * the pty-host's `appDir`, every version a live process runs from or stands in,
 * and of the rest the newest BY VERSION (the directories all carry the build's
 * mtime of 1970).
 *
 * EVERY DOUBT KEEPS THE FILES. A directory is a candidate only when it is a
 * real one with a version for a name and a valid `bundle.json` of that same
 * version. Nothing at all is removed while `current` does not resolve, the
 * pty-host's state file cannot be read, a process of our own user can neither
 * be looked at nor cleared by its command line, or a Setup is at work.
 *
 * THE RACE WITH A SETUP that starts meanwhile: it unpacks into `.incoming.<pid>`
 * (seconds), moves that to `<version>`, then swings `current` to it. So each
 * directory is judged again right before it goes; one changed in the last
 * SETTLED_MS is left alone (the moment between that move and the swing); and
 * it goes by a RENAME first, which is atomic, after which `current`, the
 * identity and the processes are looked at once more and a wrong one is put
 * back. Only then are files deleted, under a name no Setup looks at. A run
 * that ends half-way leaves that name, and the next run finishes it.
 */
import { existsSync, lstatSync, readdirSync, readlinkSync, renameSync, unlinkSync, type Stats } from 'node:fs';
import { lstat, readdir, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { VERSION_SHAPE } from '../shared/protocol.ts';
import { BUNDLE_FILE, installerCurrent, readBundleInfo } from './bundle.ts';
import { isStringArray, readSmallRegularFile } from './config.ts';
import { describeError, oneLine, type Logger } from './config-log.ts';
import { isUnder } from './fsbrowse.ts';
import { ptyHostPaths, readPtyHostFile } from './pty-host-wire.ts';
import { plainObject } from './sanitise.ts';
import { compareVersions, parseVersion } from './update-release.ts';

/** A version on its way out: renamed to this plus its name, then deleted. Never matched by the Setup's `*` + `/`. */
const REMOVING_PREFIX = '.removing-';

/** The Setup's own temporary names in `<app>` (install-bundle.ps1): one present means it is at work, or died there. */
const SETUP_AT_WORK = /^\.(?:incoming|current\.new)\./;

/** A directory put in place (its ctime) this recently may be a Setup's, about to become `current`. */
const SETTLED_MS = 10_000;

/** Files of the session journal, replaced by history.json on 2026-09-06. */
const RETIRED_FILES = ['journal.json', 'previous.json'];
/** One entry per session of one run: a few KiB (1.8 KiB on the user's machine). */
const RETIRED_FILE_MAX_BYTES = 1024 * 1024;
/** Why a journalled session had ended. */
const JOURNAL_REASONS = new Set(['user-kill', 'exit', 'shutdown', 'crash']);

export interface CleanupOptions {
  /** The version dir this process runs from (`<app>/<version>`). */
  appDir: string;
  dataDir: string;
  log: Logger;
  /** Asked before every step and every file: false ends the run where it is. */
  mayContinue: () => boolean;
  /** Seams for the tests: the process table, and the clock SETTLED_MS is measured on. */
  procDir?: string;
  now?: () => number;
}

/** A reason to remove nothing at all: thrown by the checks, one `info` line. */
class Doubt extends Error {}

function errorCode(err: unknown): string {
  return (err as NodeJS.ErrnoException).code ?? 'unknown error';
}

/**
 * Is this text a session journal as server/journal.ts wrote it (gone since
 * 2026-09-06, commit 6113709): an array of its entries, every field of its
 * type and no field it did not have? A name alone proves nothing — the user may
 * keep a journal.json of their own here. `[]` counts: it wrote that once every
 * entry was dismissed.
 */
function isSessionJournal(text: string): boolean {
  let entries: unknown;
  try {
    entries = JSON.parse(text);
  } catch {
    return false;
  }
  return Array.isArray(entries) && entries.every(isJournalEntry);
}

function isJournalEntry(value: unknown): boolean {
  const entry = plainObject(value);
  if (entry === undefined) return false;
  const { id, cwd, command, title, createdAt, args, ended, projectId, exitCode, ...unknown } = entry;
  if (Object.keys(unknown).length > 0) return false;
  if ([id, cwd, command, title, createdAt].some((field) => typeof field !== 'string')) return false;
  if (!isStringArray(args)) return false;
  if (projectId !== undefined && typeof projectId !== 'string') return false;
  if (exitCode !== undefined && typeof exitCode !== 'number') return false;
  if (ended === null) return true; // Live when the app stopped.
  const end = plainObject(ended);
  return typeof end?.['at'] === 'string' && typeof end['reason'] === 'string' && JOURNAL_REASONS.has(end['reason']);
}

/** The files of removed features in the data dir, by name AND content; anything else stays. */
export function removeRetiredFiles({ dataDir, log, mayContinue }: CleanupOptions): void {
  for (const name of RETIRED_FILES) {
    if (!mayContinue()) return;
    const file = join(dataDir, name);
    const read = readSmallRegularFile(file, RETIRED_FILE_MAX_BYTES);
    if (read.kind === 'missing') continue;
    if (read.kind === 'unreadable' || !isSessionJournal(read.text)) {
      log('info', `${name} kept: ${read.kind === 'unreadable' ? read.reason : 'not the old session journal'}`);
      continue;
    }
    try {
      unlinkSync(file);
      log('info', `removed ${name}, a file of a feature that is gone (${Buffer.byteLength(read.text)} bytes)`);
    } catch (err) {
      if (errorCode(err) !== 'ENOENT') log('warn', `${name} could not be removed (${errorCode(err)})`);
    }
  }
}

/** Old versions, one after another. Never throws. */
export async function removeOldVersions(opts: CleanupOptions): Promise<void> {
  const { log, mayContinue } = opts;
  try {
    const { appHome, kept } = inUse(opts);
    for (const name of readdirSync(appHome)) {
      if (!mayContinue()) return;
      if (!isLeftover(appHome, name)) continue;
      const version = name.slice(REMOVING_PREFIX.length);
      // Looked at again for each: a process may stand in it, or run from it.
      if (inUse(opts).kept.has(name)) log('info', `old version ${version} kept: something still uses it`);
      else await removeTree(appHome, name, version, opts);
    }
    const others = readdirSync(appHome)
      .filter((name) => !kept.has(name) && bundleDir(appHome, name) !== undefined)
      .sort((a, b) => compareVersions(b, a) ?? 0);
    const previous = others[0];
    if (previous === undefined) return;
    for (const name of others) {
      if (!mayContinue()) return;
      // Equal but for build metadata: neither is "the older one".
      if (compareVersions(name, previous) === 0) continue;
      const removing = setAside(name, opts);
      if (removing !== undefined) await removeTree(appHome, removing, name, opts);
    }
  } catch (err) {
    if (err instanceof Doubt) log('info', `old versions kept: ${err.message}`);
    else log('warn', `removing old versions failed: ${describeError(err)}`);
  }
}

/** `<app>` and the version dirs in use right now. Throws a Doubt when that cannot be said for sure. */
function inUse(opts: CleanupOptions): { appHome: string; kept: Set<string> } {
  const current = installerCurrent(opts.appDir);
  if (!current.ok) throw new Doubt(current.why);
  const appHome = dirname(current.here);
  const setup = readdirSync(appHome).find((name) => SETUP_AT_WORK.test(name));
  if (setup !== undefined) throw new Doubt(`a Setup is at work or left ${oneLine(setup)}`);
  const kept = runningFrom(appHome, dirname(opts.appDir), opts.procDir ?? '/proc');
  kept.add(basename(current.here));
  kept.add(basename(current.to));
  const host = readPtyHostFile(opts.dataDir);
  if (host !== undefined) {
    const name = childOf(host.appDir, appHome);
    if (name !== undefined) kept.add(name);
  } else if (existsSync(ptyHostPaths(opts.dataDir).stateFile)) {
    throw new Doubt('the pty-host state file could not be read');
  }
  return { appHome, kept };
}

/** The name directly under `appHome` that `path` is in, or undefined. */
function childOf(path: string, appHome: string): string | undefined {
  if (path === appHome || !isUnder(path, appHome)) return undefined;
  return path.slice(appHome.length + 1).split('/')[0];
}

/**
 * Every name under `appHome` a live process has its program or its working
 * directory in. Another user's process may refuse the look. One of our own that
 * does is judged by its command line instead (`clearedByCommandLine`), because
 * such processes are ordinary: `systemd --user`, an ssh-agent, a gpg-agent.
 * One that is not cleared is a Doubt.
 */
function runningFrom(appHome: string, givenHome: string, procDir: string): Set<string> {
  const names = new Set<string>();
  for (const pid of readdirSync(procDir)) {
    if (!/^\d+$/.test(pid)) continue;
    const proc = join(procDir, pid);
    for (const link of ['exe', 'cwd']) {
      try {
        const name = childOf(readlinkSync(join(proc, link)), appHome);
        if (name !== undefined) names.add(name);
      } catch (err) {
        const code = errorCode(err);
        if (code === 'ENOENT' || code === 'ESRCH') continue; // Gone, a zombie or a kernel thread.
        if (!ownedByUs(proc)) continue;
        if ((code === 'EACCES' || code === 'EPERM') && clearedByCommandLine(proc, [appHome, givenHome])) continue;
        throw new Doubt(
          `process ${pid} (${commandName(proc)}) of this user could not be looked at (${code}) ` +
            'and its command line does not clear it',
        );
      }
    }
  }
  return names;
}

/** A command line longer than this is not read, and clears nothing. */
const MAX_CMDLINE_BYTES = 256 * 1024;

/**
 * May this process of ours, whose `exe` or `cwd` the kernel hides, be passed
 * over? Its command line stays readable for everyone. It must be there, name
 * the app dir in no argument, and not start a `node` — the one program a
 * version dir ships, which can run from there with only relative arguments. A
 * process may rewrite its own line into one string, so the first WORD counts
 * as well. A process gone meanwhile is no obstacle.
 */
function clearedByCommandLine(proc: string, appHomes: readonly string[]): boolean {
  const read = readSmallRegularFile(join(proc, 'cmdline'), MAX_CMDLINE_BYTES);
  if (read.kind === 'missing') return true;
  if (read.kind === 'unreadable') return read.reason === 'ESRCH';
  const args = read.text.split('\0');
  const program = args[0] ?? '';
  if (program === '') return !existsSync(proc); // One that exits right now reads as empty.
  if ([program, program.split(' ')[0] ?? ''].some((p) => basename(p) === 'node')) return false;
  return !args.some((arg) => appHomes.some((home) => arg.includes(home)));
}

/** The process's name for that log line: the kernel lets everyone read it. */
function commandName(proc: string): string {
  const read = readSmallRegularFile(join(proc, 'comm'), 64);
  return read.kind === 'text' ? oneLine(read.text).trim() : 'name unknown';
}

/** The owner of `/proc/<pid>` is the process's user, also for one that hides the rest from us. */
function ownedByUs(proc: string): boolean {
  try {
    return lstatSync(proc).uid === process.getuid?.();
  } catch {
    return false; // Gone meanwhile: it runs from nowhere.
  }
}

/** The stat of `<appHome>/<name>` when it is an unpacked version we may judge; undefined on any doubt. */
function bundleDir(appHome: string, name: string): Stats | undefined {
  if (!VERSION_SHAPE.test(name) || parseVersion(name) === null) return undefined;
  const dir = join(appHome, name);
  try {
    const st = lstatSync(dir);
    // The marker's kind first: readBundleInfo's open would wait on a FIFO.
    if (!st.isDirectory() || !lstatSync(join(dir, BUNDLE_FILE)).isFile()) return undefined;
    return readBundleInfo(dir)?.version === name ? st : undefined;
  } catch {
    return undefined; // No marker, or not readable: not ours to judge, so it stays.
  }
}

/** A directory an earlier run renamed and did not finish. */
function isLeftover(appHome: string, name: string): boolean {
  if (!name.startsWith(REMOVING_PREFIX) || !VERSION_SHAPE.test(name.slice(REMOVING_PREFIX.length))) return false;
  try {
    return lstatSync(join(appHome, name)).isDirectory();
  } catch {
    return false; // Finished by another backend meanwhile.
  }
}

/**
 * Judge one version again and rename it out of the way, all in one synchronous
 * step; the new name, or undefined when it stays. See THE RACE in the header.
 */
function setAside(name: string, opts: CleanupOptions): string | undefined {
  const { appHome, kept } = inUse(opts);
  const st = bundleDir(appHome, name);
  if (st === undefined || kept.has(name)) return undefined;
  const age = (opts.now ?? Date.now)() - st.ctimeMs;
  if (age < SETTLED_MS) {
    opts.log('info', `old version ${name} kept: it was put in place just now`);
    return undefined;
  }
  const from = join(appHome, name);
  const removing = `${REMOVING_PREFIX}${name}`;
  const to = join(appHome, removing);
  try {
    renameSync(from, to);
  } catch (err) {
    opts.log('warn', `old version ${name} could not be removed (${errorCode(err)})`);
    return undefined;
  }
  try {
    const moved = lstatSync(to);
    if (moved.ino === st.ino && moved.dev === st.dev && !inUse(opts).kept.has(removing)) return removing;
  } catch (err) {
    if (!(err instanceof Doubt)) opts.log('warn', `old version ${name}: ${describeError(err)}`);
  }
  renameSync(to, from);
  opts.log('info', `old version ${name} kept: something started using it`);
  return undefined;
}

/**
 * Delete `<appHome>/<dirName>` and say how much went. Asynchronous per entry,
 * so sessions keep flowing (`rmSync` of a tree this size stops the event loop
 * for a good part of a second — server/fsdelete.ts), and its own walk rather
 * than `fs.rm` because it stops when told to and counts the bytes. A link is
 * unlinked, never followed.
 */
async function removeTree(appHome: string, dirName: string, version: string, opts: CleanupOptions): Promise<void> {
  let bytes = 0;
  /** False when it was told to stop. */
  const walk = async (dir: string): Promise<boolean> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!opts.mayContinue()) return false;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!(await walk(path))) return false;
      } else {
        const { size } = await lstat(path);
        await unlink(path);
        bytes += size;
      }
    }
    await rmdir(dir);
    return true;
  };
  try {
    const done = await walk(join(appHome, dirName));
    opts.log(
      'info',
      done
        ? `removed old version ${version} (${bytes} bytes)`
        : `removing old version ${version} stopped after ${bytes} bytes; the next run finishes it`,
    );
  } catch (err) {
    opts.log('warn', `old version ${version} could not be removed completely (${errorCode(err)}); the next run tries again`);
  }
}
