/**
 * The installed app removes what it no longer needs — PLAN-QUALITY Q19
 * (`.claude/plans/PLAN-QUALITY.md`): server/app-prune.ts (which old versions
 * and which files of removed features) and server/index-prune.ts (when).
 *
 * How: a real `<app>/` tree in a temp dir, small version dirs with a real
 * `bundle.json`, and a process table of our own (`procDir`) — what runs on the
 * machine the test is on must not decide the outcome. The clock is passed in,
 * because a directory made just now is one a Setup may still be placing. The
 * timer rules run on mock timers; one real installed backend proves the wiring.
 *
 * Why it matters: this deletes programs. Too eager, and a session holder or a
 * fresh install loses the files it runs from.
 *
 * NOT claimed: the Setup's own retention (tests/release); a Setup really
 * running at the same time — its temporary names and the moment before it moves
 * `current` are played.
 */
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { removeOldVersions, removeRetiredFiles, type CleanupOptions } from '../../server/app-prune.ts';
import { createPruneWiring } from '../../server/index-prune.ts';
import {
  SKIP_IF_ROOT,
  WsClient,
  makeTempDirSync,
  presenceUrl,
  removeTempDir,
  startTestServer,
  waitForLog,
} from '../helpers/helpers.ts';
import { installedApp } from '../helpers/restart-installed-fixture.ts';

const root = realpathSync(makeTempDirSync('ai-sm-prune-'));
after(() => removeTempDir(root));

let nextId = 0;

interface Fixture {
  app: string;
  data: string;
  proc: string;
  lines: string[];
  opts: CleanupOptions;
  /** What is left in `<app>`, sorted. */
  left: () => string[];
}

/** One version dir as an install leaves it: the mtime of the build machine, 1970. */
function addVersion(app: string, name: string, marker: string = name): void {
  const dir = join(app, name);
  mkdirSync(join(dir, 'server'), { recursive: true });
  writeFileSync(join(dir, 'server', 'index.ts'), 'x'.repeat(1000));
  writeFileSync(
    join(dir, 'bundle.json'),
    JSON.stringify({
      version: marker,
      commit: null,
      nodeVersion: 'v24.8.0',
      builtAt: '2026-09-08T10:00:00.000Z',
      platform: 'linux-x64',
    }),
  );
  utimesSync(dir, 0, 0);
}

/** An app running from `running`, with `current` on it, and these other versions. */
function fixture(running: string, others: string[]): Fixture {
  nextId += 1;
  const base = join(root, String(nextId));
  const [app, data, proc] = [join(base, 'app'), join(base, 'data'), join(base, 'proc')];
  for (const dir of [app, data, proc]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of [running, ...others]) addVersion(app, name);
  symlinkSync(running, join(app, 'current'));
  const lines: string[] = [];
  return {
    app,
    data,
    proc,
    lines,
    opts: {
      appDir: join(app, running),
      dataDir: data,
      log: (level, message) => lines.push(`${level} ${message}`),
      mayContinue: () => true,
      procDir: proc,
      now: () => Date.now() + 3_600_000,
    },
    left: () => readdirSync(app).sort(),
  };
}

/** A process in the fixture's table. */
function addProcess(f: Fixture, pid: number, exe: string, cwd: string): string {
  const dir = join(f.proc, String(pid));
  mkdirSync(dir);
  symlinkSync(exe, join(dir, 'exe'));
  symlinkSync(cwd, join(dir, 'cwd'));
  writeFileSync(join(dir, 'comm'), 'node\n');
  return dir;
}

function writeHostFile(f: Fixture, contents: string): void {
  writeFileSync(join(f.data, 'pty-host.json'), contents, { mode: 0o600 });
}

const hostJson = (appDir: string): string =>
  JSON.stringify({ pid: 4242, startedAt: '2026-12-01T00:00:00.000Z', proto: 1, build: 'x', appDir, token: 't' });

test('the running version and the newest previous BY VERSION stay; each removal is one info line with its size', async () => {
  // v0.4.9 against v0.4.10 is where a sort by name goes wrong.
  const f = fixture('v0.4.11', ['v0.4.9', 'v0.4.10', 'v0.4.8']);
  await removeOldVersions(f.opts);
  assert.deepEqual(f.left(), ['current', 'v0.4.10', 'v0.4.11']);
  assert.equal(f.lines.length, 2, f.lines.join('\n'));
  assert.match(f.lines[0] as string, /^info removed old version v0\.4\.9 \(11\d\d bytes\)$/);
  assert.match(f.lines[1] as string, /^info removed old version v0\.4\.8 \(11\d\d bytes\)$/);

  f.lines.length = 0;
  await removeOldVersions(f.opts);
  assert.deepEqual([f.left().length, f.lines], [3, []], 'a second run finds nothing and says nothing');
});

test('kept besides those: what `current` names, the pty-host\'s version, and what a process runs from or stands in', async () => {
  const f = fixture('v0.4.5', ['v0.4.9', 'v0.4.8', 'v0.4.7', 'v0.4.6', 'v0.4.4', 'v0.4.3', 'v0.4.2']);
  rmSync(join(f.app, 'current'));
  symlinkSync('v0.4.9', join(f.app, 'current'));
  writeHostFile(f, hostJson(join(f.app, 'v0.4.2')));
  addProcess(f, 10, join(f.app, 'v0.4.3', 'node', 'bin', 'node'), '/');
  addProcess(f, 11, '/usr/bin/bash', join(f.app, 'v0.4.4', 'server'));
  addProcess(f, 12, '/usr/bin/bash', f.app);
  await removeOldVersions(f.opts);
  assert.deepEqual(f.left(), ['current', 'v0.4.2', 'v0.4.3', 'v0.4.4', 'v0.4.5', 'v0.4.8', 'v0.4.9']);
});

test('only a real directory with a version for a name and a valid marker of that version is ever removed', async () => {
  const f = fixture('v0.4.9', ['v0.4.8']);
  const outside = join(f.app, '..', 'outside');
  addVersion(outside, 'v0.4.1');
  symlinkSync(join(outside, 'v0.4.1'), join(f.app, 'v0.4.1'));
  addVersion(f.app, 'v0.4.2', 'v0.4.3'); // A marker of another version.
  addVersion(f.app, 'v0.4.4.old', 'v0.4.4'); // The Setup's own copy.
  addVersion(f.app, 'my-backup', 'v0.4.0');
  addVersion(f.app, 'v0.3.9');
  writeFileSync(join(f.app, 'v0.3.9', 'bundle.json'), '{ not json');
  addVersion(f.app, 'v0.3.8');
  rmSync(join(f.app, 'v0.3.8', 'bundle.json'));
  execFileSync('mkfifo', [join(f.app, 'v0.3.8', 'bundle.json')]); // Opening it would hang the backend.
  writeFileSync(join(f.app, 'v0.3.7'), 'a file');
  const before = f.left();
  await removeOldVersions(f.opts);
  assert.deepEqual(f.left(), before);
  assert.deepEqual(f.lines, []);
  assert.ok(existsSync(join(outside, 'v0.4.1', 'bundle.json')));
});

test('a link inside an old version is unlinked, never followed', async () => {
  const f = fixture('v0.4.9', ['v0.4.8', 'v0.4.7']);
  const target = join(f.app, '..', 'modules');
  mkdirSync(target);
  writeFileSync(join(target, 'keep.txt'), 'mine');
  symlinkSync(target, join(f.app, 'v0.4.7', 'node_modules'));
  await removeOldVersions(f.opts);
  assert.ok(!f.left().includes('v0.4.7'));
  assert.ok(existsSync(join(target, 'keep.txt')));
});

test('any doubt about the install or its users removes nothing, and says why once', async () => {
  const cases: [string, (f: Fixture) => void, RegExp][] = [
    ['`current` dangles', (f) => {
      rmSync(join(f.app, 'current'));
      symlinkSync('v9.9.9', join(f.app, 'current'));
    }, /does not resolve/],
    ['`current` is a directory', (f) => {
      rmSync(join(f.app, 'current'));
      addVersion(f.app, 'current', 'v0.4.9');
    }, /not the installer's link/],
    ['a Setup unpacks', (f) => mkdirSync(join(f.app, '.incoming.123')), /a Setup is at work or left \.incoming\.123/],
    ['a Setup swings `current`', (f) => symlinkSync('v0.4.9', join(f.app, '.current.new.123')), /a Setup is at work/],
    ['the pty-host file is garbage', (f) => writeHostFile(f, '{'), /pty-host state file could not be read/],
  ];
  for (const [what, arrange, why] of cases) {
    const f = fixture('v0.4.9', ['v0.4.8', 'v0.4.7', 'v0.4.6']);
    arrange(f);
    const before = f.left();
    await removeOldVersions(f.opts);
    assert.deepEqual(f.left(), before, what);
    assert.equal(f.lines.length, 1, what);
    assert.match(f.lines[0] as string, new RegExp(`^info old versions kept: .*${why.source}`), what);
  }
});

/** An entry with a command line but no readable links (`withHidden` makes them refuse). */
function hiddenProcess(f: Fixture, pid: number, cmdline: string | undefined): void {
  const dir = join(f.proc, String(pid));
  mkdirSync(dir);
  writeFileSync(join(dir, 'comm'), 'agent\n');
  if (cmdline !== undefined) writeFileSync(join(dir, 'cmdline'), cmdline);
}

/**
 * Run with `readlink` refusing under these pids, as the kernel does for
 * `systemd --user` or an ssh-agent. A spy: on a plain file system nothing
 * refuses a readlink while the entry's other files stay readable.
 */
async function withHidden(pids: number[], code: string, fn: () => Promise<void>): Promise<void> {
  const real = fs.readlinkSync;
  mock.method(fs, 'readlinkSync', ((path: string, ...rest: never[]) => {
    if (pids.some((pid) => path.includes(`/proc/${pid}/`))) throw Object.assign(new Error(code), { code });
    return real(path, ...rest);
  }) as typeof fs.readlinkSync);
  syncBuiltinESMExports();
  try {
    await fn();
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
}

test('a process that hides its program is cleared by a command line that leads elsewhere', async () => {
  for (const code of ['EACCES', 'EPERM']) {
    const f = fixture('v0.4.9', ['v0.4.8', 'v0.4.7']);
    hiddenProcess(f, 383, '/usr/lib/systemd/systemd\0--user\0');
    hiddenProcess(f, 384, '(sd-pam)\0');
    hiddenProcess(f, 385, 'ssh-agent\0-a\0/run/user/1000/agent\0');
    hiddenProcess(f, 386, '/usr/bin/nodejs-exporter\0'); // Not `node`: the whole name counts.
    await withHidden([383, 384, 385, 386], code, () => removeOldVersions(f.opts));
    assert.deepEqual(f.left(), ['current', 'v0.4.8', 'v0.4.9'], `${code}: ${f.lines.join('\n')}`);
  }
});

test('a process that hides its program and is not cleared keeps everything, and is named', async () => {
  const cases: [string, (f: Fixture) => string | undefined][] = [
    ['an argument in the app dir', (f) => `/usr/bin/python3\0${join(f.app, 'v0.4.7', 'x.py')}\0`],
    ['the app dir inside an argument', (f) => `tool\0--root=${f.app}\0`],
    ['the app dir as it was given, through a link', (f) => `tool\0${join(f.app, '..', 'link', 'v0.4.7')}\0`],
    ['the program in the app dir', (f) => `${join(f.app, 'v0.4.7', 'bin', 'tool')}\0`],
    ['a node by path, with relative arguments', () => '/opt/x/node\0server/index.ts\0'],
    ['a node by name', () => 'node\0server/index.ts\0'],
    ['a node that rewrote its line into one string', () => 'node server/index.ts\0'],
    ['an empty command line', () => ''],
    ['a command line that cannot be read', () => undefined],
  ];
  for (const [what, cmdline] of cases) {
    const f = fixture('v0.4.9', ['v0.4.8', 'v0.4.7']);
    const link = join(f.app, '..', 'link');
    symlinkSync(f.app, link);
    const line = cmdline(f);
    hiddenProcess(f, 77, line);
    if (line === undefined) mkdirSync(join(f.proc, '77', 'cmdline')); // Present, not a file.
    await withHidden([77], 'EACCES', () => removeOldVersions({ ...f.opts, appDir: join(link, 'v0.4.9') }));
    assert.ok(f.left().includes('v0.4.7'), what);
    assert.deepEqual(
      f.lines,
      ['info old versions kept: process 77 (agent) of this user could not be looked at (EACCES) and its command line does not clear it'],
      what,
    );
  }
});

test('an answer that is no refusal (EIO) is a doubt whatever the command line says', async () => {
  const f = fixture('v0.4.9', ['v0.4.8', 'v0.4.7']);
  hiddenProcess(f, 77, '/usr/bin/bash\0');
  await withHidden([77], 'EIO', () => removeOldVersions(f.opts));
  assert.ok(f.left().includes('v0.4.7'));
  assert.match(f.lines.join('\n'), /process 77 \(agent\) .* \(EIO\)/);
});

test('a process whose directory is hidden from exe only is still kept by the cwd it shows', async () => {
  const f = fixture('v0.4.9', ['v0.4.8', 'v0.4.7', 'v0.4.6']);
  hiddenProcess(f, 77, '/usr/bin/bash\0');
  symlinkSync(join(f.app, 'v0.4.7'), join(f.proc, '77', 'cwd'));
  await withHidden([77], 'EACCES', async () => {
    const refusing = fs.readlinkSync;
    mock.method(fs, 'readlinkSync', ((path: string) =>
      path.endsWith('/cwd') ? join(f.app, 'v0.4.7') : refusing(path)) as typeof fs.readlinkSync);
    syncBuiltinESMExports();
    await removeOldVersions(f.opts);
  });
  assert.deepEqual(f.left(), ['current', 'v0.4.7', 'v0.4.8', 'v0.4.9']);
});

test("this machine's own process table: a version a real process stands in stays, whatever else runs here", async () => {
  const f = fixture('v0.4.9', ['v0.4.8', 'v0.4.7']);
  const child = spawn('sleep', ['60'], { cwd: join(f.app, 'v0.4.7'), stdio: 'ignore' });
  try {
    await once(child, 'spawn');
    await removeOldVersions({ ...f.opts, procDir: '/proc' });
    assert.ok(f.left().includes('v0.4.7'), f.lines.join('\n'));
  } finally {
    child.kill('SIGKILL');
  }
});

test('a process that is gone, a zombie or a kernel thread (no exe, no cwd) keeps nothing', async () => {
  const f = fixture('v0.4.9', ['v0.4.8', 'v0.4.7']);
  mkdirSync(join(f.proc, '99'));
  await removeOldVersions(f.opts);
  assert.ok(!f.left().includes('v0.4.7'));
});

test('a version put in place seconds ago stays: a Setup may be about to make it `current`', async () => {
  const f = fixture('v0.4.9', ['v0.4.8', 'v0.4.7']);
  await removeOldVersions({ ...f.opts, now: Date.now });
  assert.ok(f.left().includes('v0.4.7'));
  assert.deepEqual(f.lines, ['info old version v0.4.7 kept: it was put in place just now']);
});

test('a `current` that moves to the version while it is being taken away: it is put back', async () => {
  // The clock is read right before the rename, after the last look: the one
  // place a test can stand between the two.
  const f = fixture('v0.4.9', ['v0.4.8', 'v0.4.7']);
  await removeOldVersions({
    ...f.opts,
    now: () => {
      rmSync(join(f.app, 'current'));
      symlinkSync('v0.4.7', join(f.app, 'current'));
      return Date.now() + 3_600_000;
    },
  });
  assert.deepEqual(f.left(), ['current', 'v0.4.7', 'v0.4.8', 'v0.4.9']);
  assert.ok(existsSync(join(f.app, 'current', 'bundle.json')), '`current` works');
  assert.deepEqual(f.lines, ['info old version v0.4.7 kept: something started using it']);
});

test('told to stop half-way it stops at the next file, and the next run finishes under the set-aside name', async () => {
  const f = fixture('v0.4.9', ['v0.4.8', 'v0.4.7']);
  let asked = 0;
  await removeOldVersions({ ...f.opts, mayContinue: () => (asked += 1) <= 8 });
  assert.match(f.lines.at(-1) as string, /^info removing old version v0\.4\.7 stopped after \d+ bytes; the next run finishes it$/);
  assert.deepEqual(f.left(), ['.removing-v0.4.7', 'current', 'v0.4.8', 'v0.4.9']);
  await removeOldVersions(f.opts);
  assert.deepEqual(f.left(), ['current', 'v0.4.8', 'v0.4.9']);
  assert.match(f.lines.at(-1) as string, /^info removed old version v0\.4\.7 /);
});

test('a leftover of an earlier run is not deleted under a process that uses it', async () => {
  const f = fixture('v0.4.9', ['v0.4.8']);
  addVersion(f.app, '.removing-v0.4.6', 'v0.4.6');
  addVersion(f.app, '.removing-v0.4.7', 'v0.4.7');
  addProcess(f, 10, '/usr/bin/bash', join(f.app, '.removing-v0.4.7', 'server'));
  await removeOldVersions(f.opts);
  assert.deepEqual(f.left(), ['.removing-v0.4.7', 'current', 'v0.4.8', 'v0.4.9']);
  assert.ok(existsSync(join(f.app, '.removing-v0.4.7', 'server', 'index.ts')), 'whole');
  assert.ok(f.lines.includes('info old version v0.4.7 kept: something still uses it'), f.lines.join('\n'));
  rmSync(join(f.proc, '10'), { recursive: true });
  await removeOldVersions(f.opts);
  assert.deepEqual(f.left(), ['current', 'v0.4.8', 'v0.4.9'], 'gone once nothing does');
});

test('a version that cannot be removed is one warning', { skip: SKIP_IF_ROOT }, async () => {
  const f = fixture('v0.4.9', ['v0.4.8', 'v0.4.7']);
  const locked = join(f.app, 'v0.4.7', 'server');
  chmodSync(locked, 0o500);
  await removeOldVersions(f.opts);
  assert.match(f.lines.join('\n'), /^warn old version v0\.4\.7 could not be removed completely \(EACCES\); the next run tries again$/);
  chmodSync(join(f.app, '.removing-v0.4.7', 'server'), 0o700);
});

test('sessions keep flowing while thousands of files go: the event loop turns between them', async () => {
  const f = fixture('v0.4.9', ['v0.4.8', 'v0.4.7']);
  const files = 4000;
  for (let i = 0; i < files; i += 1) writeFileSync(join(f.app, 'v0.4.7', 'server', `f${i}`), 'x');
  let turns = 0;
  let going = true;
  const turn = (): void => {
    turns += 1;
    if (going) setImmediate(turn);
  };
  turn();
  await removeOldVersions(f.opts);
  going = false;
  assert.ok(!f.left().includes('v0.4.7'));
  assert.ok(turns > files, `${turns} turns of the event loop for ${files} files`);
});

/** An entry as server/journal.ts wrote it (6113709^:shared/protocol.ts `SessionJournalEntry`). */
const JOURNAL_ENTRY = {
  id: '3ed3df17-f6d3-4b00-87c6-43ae073a8f7a',
  cwd: '/home/you/projects/x',
  command: 'claude',
  args: ['--model', 'opus'],
  title: 'x',
  createdAt: '2026-08-01T10:00:00.000Z',
  ended: null,
};

test('journal.json and previous.json go when they are the old session journal', () => {
  const ended = { ...JOURNAL_ENTRY, projectId: 'p1', exitCode: 1, ended: { at: '2026-08-01T11:00:00.000Z', reason: 'exit' } };
  const journal = JSON.stringify([JOURNAL_ENTRY, ended], null, 2) + '\n';
  for (const [text, size] of [[journal, Buffer.byteLength(journal)], ['[]\n', 3]] as const) {
    const f = fixture('v0.4.9', []);
    writeFileSync(join(f.data, 'journal.json'), text);
    writeFileSync(join(f.data, 'previous.json'), text);
    writeFileSync(join(f.data, 'history.json'), text);
    removeRetiredFiles(f.opts);
    assert.deepEqual(readdirSync(f.data), ['history.json']);
    assert.deepEqual(f.lines, [
      `info removed journal.json, a file of a feature that is gone (${size} bytes)`,
      `info removed previous.json, a file of a feature that is gone (${size} bytes)`,
    ]);
  }
});

test('a file of that name that is anything else stays, and says why', () => {
  const not = 'not the old session journal';
  const cases: [string, string, string][] = [
    ['text', 'Dear diary', not],
    ['an object', JSON.stringify({ entries: [JOURNAL_ENTRY] }), not],
    ['an array of something else', '[1,2]', not],
    ['one foreign entry among good ones', JSON.stringify([JOURNAL_ENTRY, { id: 'a' }]), not],
    ['a field the journal never had', JSON.stringify([{ ...JOURNAL_ENTRY, mood: 'fine' }]), not],
    ['a field of another type', JSON.stringify([{ ...JOURNAL_ENTRY, args: 'x' }]), not],
    ['an end it never had', JSON.stringify([{ ...JOURNAL_ENTRY, ended: { at: 'x', reason: 'bored' } }]), not],
    ['an end with no time', JSON.stringify([{ ...JOURNAL_ENTRY, ended: { reason: 'exit' } }]), not],
    ['too large to look at', `[${' '.repeat(1024 * 1024)}]`, 'larger than 1048576 bytes'],
  ];
  for (const [what, text, why] of cases) {
    const f = fixture('v0.4.9', []);
    const file = join(f.data, 'journal.json');
    writeFileSync(file, text);
    removeRetiredFiles(f.opts);
    assert.equal(readFileSync(file, 'utf8'), text, what);
    assert.deepEqual(f.lines, [`info journal.json kept: ${why}`], what);
  }
  const f = fixture('v0.4.9', []);
  writeFileSync(join(f.data, 'mine.json'), '[]');
  symlinkSync(join(f.data, 'mine.json'), join(f.data, 'previous.json'));
  removeRetiredFiles(f.opts);
  assert.deepEqual(readdirSync(f.data).sort(), ['mine.json', 'previous.json']);
  assert.deepEqual(f.lines, ['info previous.json kept: a symlink']);
});

test('the wait: 60 s after the first window, again while something is busy, once per run, never in a clone', () => {
  const f = fixture('v0.4.9', []);
  const journal = join(f.data, 'journal.json');
  writeFileSync(journal, '[]');
  let busy = true;
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const input = { log: f.opts.log, appDir: f.opts.appDir, dataDir: f.data, busy: () => busy };
    const clone = createPruneWiring({ ...input, installed: false });
    clone.windowConnected();
    const wiring = createPruneWiring({ ...input, installed: true });
    mock.timers.tick(120_000);
    assert.ok(existsSync(journal), 'nothing before a window');
    wiring.windowConnected();
    mock.timers.tick(60_000);
    assert.ok(existsSync(journal), 'busy: an update or a restart is under way');
    busy = false;
    mock.timers.tick(59_999);
    assert.ok(existsSync(journal), 'the wait started again');
    mock.timers.tick(1);
    assert.ok(!existsSync(journal));
    writeFileSync(journal, '[]');
    mock.timers.tick(600_000);
    assert.ok(existsSync(journal), 'once per run');

    const stopped = createPruneWiring({ ...input, installed: true });
    stopped.windowConnected();
    stopped.stop();
    mock.timers.tick(600_000);
    assert.ok(existsSync(journal), 'a stopped one never runs');
  } finally {
    mock.timers.reset();
  }
});

test('a real installed backend: nothing until a window connects, then the cleanup runs', async () => {
  const app = installedApp([{ name: 'v0.4.9' }, { name: 'v0.4.8' }, { name: 'v0.4.7' }]);
  const server = await startTestServer({
    entry: app.entry,
    cwd: join(app.root, 'current'),
    env: { AI_SM_PRUNE_DELAY_MS: '300' },
  });
  try {
    const journal = join(server.dataDir, 'journal.json');
    writeFileSync(journal, '[]');
    const window = await WsClient.connect(presenceUrl(server));
    // What the versions' own turn says depends on this machine's processes; it
    // removes nothing here, because they were made seconds ago.
    const log = await waitForLog(server, '[cleanup] old version');
    assert.match(log, /\[info\] \[cleanup\] removed journal\.json, .* \(2 bytes\)/);
    assert.ok(log.indexOf('presence connected') < log.indexOf('[cleanup] '), 'after the window');
    assert.ok(existsSync(app.dir('v0.4.9')) && existsSync(app.dir('v0.4.8')));
    await window.close();
  } finally {
    await server.stop();
    app.remove();
  }
});
