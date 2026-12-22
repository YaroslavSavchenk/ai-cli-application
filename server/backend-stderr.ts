/**
 * What a backend — or its pty-host — left on its stderr when it died where its
 * own handlers could not log it: a module that throws at import (before the
 * logger exists), or a crash in native code. PLAN-QUALITY Q20
 * (`.claude/plans/PLAN-QUALITY.md`).
 *
 * The files, in the data dir, all 0600:
 *   backend-stderr.log          the running backend's stderr. Written by
 *                               launcher/start-backend.sh, which first renames a
 *                               non-empty one to
 *   backend-stderr.prev.log     the backend before it — reported at the next
 *                               boot (`reportPreviousStderr`) and removed;
 *   backend-stderr.standby.log  a restart's replacement while it waits. The
 *                               serving backend opens it for its child
 *                               (`openStandbyStderr`), because backend-stderr.log
 *                               is still its own. The child renames it to
 *                               backend-stderr.log at `go`
 *                               (`takeOverStderr`), when the data dir is its
 *                               own — an open file follows its rename. A child
 *                               that never got there is reported by the parent.
 *   pty-host-stderr.log         the pty-host's, from the backend that started it
 *                               (`openPtyHostStderr`, server/pty-host-client.ts).
 *                               That backend reports it when the pty-host exits;
 *                               one that outlived its backend is reported when
 *                               the next pty-host starts. Until a new one is
 *                               ready it writes to pty-host-stderr.new.log: the
 *                               start may find another pty-host still running,
 *                               whose file must stay.
 *
 * NO CAP while the process runs: these are plain redirects, not logs of ours, so
 * a process that kept printing would grow its file until it ends. Both are
 * normally empty — nothing in server/ writes to stderr after its boot — and only
 * the last TAIL_BYTES are ever read.
 *
 * The text goes to the log as ONE `warn` line: it may be a harmless Node
 * warning, so it is not called an error. It is what Node prints about our own
 * code (a source line, a stack), before any request was read; an uncaught
 * error after boot goes through the handler in server/index.ts instead.
 */
import { constants, fstatSync, openSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { closeQuietly, readSmallRegularFile } from './config.ts';
import { oneLine, type Logger } from './config-log.ts';
import { stripBidi } from './sanitise.ts';

const LIVE_FILE = 'backend-stderr.log';
const PREVIOUS_FILE = 'backend-stderr.prev.log';
const STANDBY_FILE = 'backend-stderr.standby.log';
const PTY_HOST_FILE = 'pty-host-stderr.log';
const PTY_HOST_NEW_FILE = 'pty-host-stderr.new.log';

/** How much of the end of the file is read, and how much of that is logged. */
const TAIL_BYTES = 16 * 1024;
const TAIL_LINES = 25;
const TAIL_LINE_CHARS = 200;

const LEAD_PREVIOUS = 'the previous backend left this on its error output (it may have crashed; it can also be a harmless warning)';
const LEAD_STANDBY = 'the replacement backend that did not take over left this on its error output';
const LEAD_PTY_HOST = 'the pty-host that ended left this on its error output';

/** Unlink, saying so when it did not work: the text would be reported again at every boot. */
function drop(file: string, log: Logger): void {
  try {
    unlinkSync(file);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'unlink failed';
    if (code !== 'ENOENT') log('warn', `${file} could not be removed (${code})`);
  }
}

/** The end of `file` as one `warn` line under `lead`, then the file goes. Absent or empty says nothing. */
function reportAndDrop(file: string, lead: string, log: Logger): void {
  const read = readSmallRegularFile(file, TAIL_BYTES, { tail: true });
  if (read.kind === 'missing') return;
  if (read.kind === 'unreadable') {
    log('warn', `${file} refused: ${read.reason}`); // Not ours: left where it is.
    return;
  }
  const lines = read.text.split('\n').filter((line) => line.trim() !== '');
  const tail = lines.slice(-TAIL_LINES).map((line) => oneLine(stripBidi(line)).trimEnd().slice(0, TAIL_LINE_CHARS));
  if (tail.length > 0) log('warn', `${lead}, last ${tail.length} line(s): ${tail.join(' | ')}`);
  drop(file, log);
}

/**
 * At boot, once the data dir is this process's: what the backend before it
 * left, and a replacement that got its `go` and died before it could rename
 * its own file (or came from a version that does not know the name).
 */
export function reportPreviousStderr(dataDir: string, log: Logger): void {
  reportAndDrop(join(dataDir, PREVIOUS_FILE), LEAD_PREVIOUS, log);
  reportAndDrop(join(dataDir, STANDBY_FILE), LEAD_PREVIOUS, log);
}

/** A child's stderr target: the fd its spawn gets, and what to do with it afterwards. */
export interface ChildStderr {
  /** For the child's `stdio`; undefined when the file could not be made (the spawn then ignores stderr). */
  fd: number | undefined;
  /** The parent's copy of the fd goes, once the child has its own. */
  close: () => void;
  /** The child is gone: log what it left and remove its file. */
  report: () => void;
}

/**
 * A new, empty file for a child about to be spawned. The inode is remembered,
 * so a child that dies late never costs the NEXT one its file. `path` is asked
 * at the report: a file may be renamed meanwhile.
 */
function openChildStderr(file: string, lead: string, log: Logger, path = (): string => file): ChildStderr & { ino: number | undefined } {
  reportAndDrop(file, lead, log);
  let fd: number | undefined;
  let ino: number | undefined;
  try {
    fd = openSync(
      file,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_APPEND | constants.O_NOFOLLOW,
      0o600,
    );
    ino = fstatSync(fd).ino;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'open failed';
    log('warn', `${file} could not be created (${code}): a crash of the process it is for leaves no text`);
  }
  return {
    fd,
    ino,
    close: () => closeQuietly(fd),
    report: () => {
      if (ino !== undefined && inodeOf(path()) === ino) reportAndDrop(path(), lead, log);
    },
  };
}

/** For a restart's replacement. `report` is the parent's, for a child that never took over. */
export function openStandbyStderr(dataDir: string, log: Logger): ChildStderr {
  return openChildStderr(join(dataDir, STANDBY_FILE), LEAD_STANDBY, log);
}

/** For a pty-host about to be started; `started` once it is the data dir's own. */
export function openPtyHostStderr(dataDir: string, log: Logger): ChildStderr & { started: () => void } {
  const final = join(dataDir, PTY_HOST_FILE);
  const fresh = join(dataDir, PTY_HOST_NEW_FILE);
  let path = fresh;
  const target = openChildStderr(fresh, LEAD_PTY_HOST, log, () => path);
  return {
    ...target,
    started: () => {
      // Another start made its own file at this name: not ours to move.
      if (target.ino === undefined || inodeOf(fresh) !== target.ino) return;
      reportAndDrop(final, LEAD_PTY_HOST, log); // Of the pty-host before this one: it is gone.
      if (moveInto(fresh, final, log)) path = final;
    },
  };
}

function inodeOf(file: string): number | undefined {
  try {
    return statSync(file).ino;
  } catch {
    return undefined; // Absent: already reported, or renamed by the child that took over.
  }
}

/**
 * The child's half, at `go`: report what the backends before it left — the
 * parent's file included, it is on its way out — and put its own file at the
 * name the launcher rotates. Only when this process's stderr really IS the
 * standby file: a parent from an older version gave it none.
 */
export function takeOverStderr(dataDir: string, log: Logger): void {
  const standby = join(dataDir, STANDBY_FILE);
  let own = false;
  try {
    own = inodeOf(standby) === fstatSync(2).ino;
  } catch {
    // No stderr at all: nothing to take over.
  }
  if (!own) {
    reportPreviousStderr(dataDir, log);
    return;
  }
  reportAndDrop(join(dataDir, PREVIOUS_FILE), LEAD_PREVIOUS, log);
  reportAndDrop(join(dataDir, LIVE_FILE), LEAD_PREVIOUS, log);
  moveInto(standby, join(dataDir, LIVE_FILE), log);
}

/** Rename a file its writer still has open; false (one warning) when it stays where it is. */
function moveInto(from: string, to: string, log: Logger): boolean {
  try {
    renameSync(from, to);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'rename failed';
    log('warn', `${from} could not be renamed (${code}); the next start reports it from there`);
    return false;
  }
}
