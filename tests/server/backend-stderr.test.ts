/**
 * A backend that dies where its own handlers cannot log it — PLAN-QUALITY Q20
 * (`.claude/plans/PLAN-QUALITY.md`, gap (a)): server/backend-stderr.ts, the
 * stderr of a restart's replacement (server/restart.ts `createStandbyStarter`)
 * and of the pty-host (server/pty-host-client.ts `startPtyHost`), and the crash handlers server/index.ts registers right after its logger.
 *
 * How: real backend processes out of the unpacked-bundle fixture, with one
 * module of the copy broken so the failure really happens: a `throw` at the top
 * of a module (dies at import, before any logger) or inside the boot banner
 * (dies in index.ts, before the end of the module). The launcher's part of the
 * contract is played here as `backend-stderr.log` renamed to
 * `backend-stderr.prev.log`.
 *
 * Why it matters: such a start used to leave nothing at all — an empty log and
 * the launcher's "did not become healthy".
 *
 * NOT claimed: launcher/start-backend.sh's own redirect and rename
 * (tests/release); a crash in native code (the same file, written by Node);
 * the exit record of a crash AFTER boot (`previous-exit-fallbacks.test.ts`).
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Logger } from '../../server/config-log.ts';
import { reportPreviousStderr } from '../../server/backend-stderr.ts';
import { startPtyHost } from '../../server/pty-host-client.ts';
import {
  api,
  createSession,
  makeTempDirSync,
  removeTempDir,
  settleWithin,
  startTestServer,
  waitUntil,
  withDeadline,
} from '../helpers/helpers.ts';
import { pidAlive } from '../helpers/pty-host-backend-fixture.ts';
import { makeHostDir, teardownHosts, trackHost } from '../helpers/pty-host-fixture.ts';
import { readRuntime } from '../helpers/restart-fixture.ts';
import { installedApp, type InstalledAppFixture } from '../helpers/restart-installed-fixture.ts';

const root = makeTempDirSync('ai-sm-stderr-');
after(async () => {
  await teardownHosts();
  await removeTempDir(root);
});

/** How long a backend may take to die, start or hand over on a loaded runner. */
const WAIT_MS = 30_000;

/** A fresh data dir, 0700 as the app makes it. */
function dataDir(name: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

const read = (dir: string, name: string): string => {
  const file = join(dir, name);
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};

/** Make one module of a version throw while it is imported. */
function breakImport(app: InstalledAppFixture, version: string, message: string): void {
  const file = join(app.dir(version), 'server', 'keys.ts');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\nthrow new Error('${message}');\n`);
}

/** Make the boot of a version throw inside index.ts, right after its logger and before its last line. */
function breakBoot(app: InstalledAppFixture, version: string, message: string): void {
  const file = join(app.dir(version), 'server', 'index-banner.ts');
  const text = readFileSync(file, 'utf8');
  const head = 'export function logBootBanner(boot: Logger, facts: BannerFacts): void {\n';
  assert.ok(text.includes(head), 'index-banner.ts still declares logBootBanner as one line');
  writeFileSync(file, text.replace(head, `${head}  if (process.pid > 0) throw new Error('${message}');\n`));
}

/** Start `<app>/current` as start-backend.sh does: stderr into `<dir>/backend-stderr.log`. */
function startDetached(app: InstalledAppFixture, dir: string, env: Record<string, string> = {}, ipc = false): ChildProcess {
  const fd = openSync(join(dir, 'backend-stderr.log'), 'w', 0o600);
  try {
    return spawn(process.execPath, [app.entry], {
      cwd: join(app.root, 'current'),
      env: { ...process.env, AI_SM_DATA_DIR: dir, AI_SM_GITHUB_CLIENT_ID: '', ...env },
      stdio: ['ignore', 'ignore', fd, ...(ipc ? (['ipc'] as const) : [])],
    });
  } finally {
    closeSync(fd);
  }
}

const exitCode = (child: ChildProcess): Promise<number | null> =>
  withDeadline(new Promise((resolve) => child.once('exit', (code) => resolve(code))), WAIT_MS, 'the backend to exit');

test('a backend that throws at import: the next start logs why, once, as a warning, and removes the file', async () => {
  const app = installedApp([{ name: 'v1' }, { name: 'v2' }]);
  const dir = dataDir('import');
  try {
    breakImport(app, 'v1', 'boom at import');
    assert.equal(await exitCode(startDetached(app, dir)), 1);
    assert.equal(read(dir, 'server.log'), '', 'it died before its logger: this is the gap');
    assert.match(read(dir, 'backend-stderr.log'), /boom at import/);

    renameSync(join(dir, 'backend-stderr.log'), join(dir, 'backend-stderr.prev.log'));
    app.point('v2');
    const server = await startTestServer({ entry: app.entry, cwd: join(app.root, 'current'), dataDir: dir });
    try {
      for (const name of ['server.log', 'problems.log']) {
        const lines = read(dir, name).split('\n').filter((l) => l.includes('boom at import'));
        assert.equal(lines.length, 1, `${name}: one line, however many the crash printed: ${lines.join('\n')}`);
        assert.match(lines[0] as string, / \[warn\] \[boot\] the previous backend left this on its error output .*Error: boom at import \| +at /);
      }
      assert.equal(existsSync(join(dir, 'backend-stderr.prev.log')), false);
    } finally {
      await server.stop();
    }
  } finally {
    app.remove();
  }
});

test('a throw in index.ts right after the logger is logged, exits 1, and touches neither runtime.json nor the exit record', async () => {
  const app = installedApp([{ name: 'v1' }]);
  const dir = dataDir('early');
  try {
    breakBoot(app, 'v1', 'boom in the banner');
    writeFileSync(join(dir, 'runtime.json'), '{"pid":1}');
    writeFileSync(join(dir, 'last-exit.json'), '{"kept":true}');
    const child = startDetached(app, dir);
    assert.equal(await exitCode(child), 1);
    const lines = read(dir, 'server.log').split('\n').filter((l) => l.includes('boom in the banner'));
    assert.equal(lines.length, 1);
    assert.match(lines[0] as string, / \[error\] uncaught exception: Error: boom in the banner \| at logBootBanner /);
    assert.ok(!read(dir, 'server.log').includes('ReferenceError'), 'the handler reads nothing that does not exist yet');
    assert.match(read(dir, 'problems.log'), /boom in the banner/);
    assert.match(read(dir, 'backend-stderr.log'), /boom in the banner/, 'a start by hand still shows it');
    assert.equal(read(dir, 'runtime.json'), '{"pid":1}');
    assert.equal(read(dir, 'last-exit.json'), '{"kept":true}');
  } finally {
    app.remove();
  }
});

test('a standby that crashes before `go` logs it and changes nothing in the data dir', async () => {
  const app = installedApp([{ name: 'v1' }]);
  const dir = dataDir('standby-crash');
  const preload = `data:text/javascript,${encodeURIComponent(
    "process.on('SIGUSR2', () => { throw new Error('standby boom'); });",
  )}`;
  try {
    writeFileSync(join(dir, 'runtime.json'), '{"pid":1}');
    writeFileSync(join(dir, 'backend-stderr.prev.log'), 'of the parent\n');
    const child = startDetached(
      app,
      dir,
      { AI_SM_STANDBY: '1', AI_SM_RESTARTED_FROM: '1', NODE_OPTIONS: `${process.env['NODE_OPTIONS'] ?? ''} --import=${preload}`.trim() },
      true,
    );
    const exited = exitCode(child);
    await withDeadline(new Promise((resolve) => child.once('message', resolve)), WAIT_MS, 'standby-ready');
    child.kill('SIGUSR2');
    assert.equal(await exited, 1);
    assert.match(read(dir, 'server.log'), / \[error\] uncaught exception: Error: standby boom/);
    assert.equal(read(dir, 'runtime.json'), '{"pid":1}');
    assert.equal(read(dir, 'backend-stderr.prev.log'), 'of the parent\n', "the parent's to report");
    assert.equal(existsSync(join(dir, 'last-exit.json')), false, 'no exit record');
  } finally {
    app.remove();
  }
});

test('a restart whose replacement dies at import answers 422 and the log says why', async () => {
  const app = installedApp([{ name: 'v1' }, { name: 'v2' }]);
  const dir = dataDir('restart-refused');
  try {
    breakImport(app, 'v2', 'boom in the replacement');
    const server = await startTestServer({ entry: app.entry, cwd: join(app.root, 'current'), dataDir: dir });
    try {
      app.point('v2');
      assert.equal((await api(server, 'POST', '/api/restart')).status, 422);
      assert.match(
        read(dir, 'problems.log'),
        / \[warn\] \[restart\] the replacement backend that did not take over left this on its error output, .*boom in the replacement/,
      );
      assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('backend-stderr')), [], 'its file is gone');
      assert.equal((await api(server, 'GET', '/api/runtime')).status, 200, 'the old backend still serves');
    } finally {
      await server.stop();
    }
  } finally {
    app.remove();
  }
});

test("a completed restart: the new backend's stderr is backend-stderr.log, and what the old one left is logged", async () => {
  const app = installedApp([{ name: 'v1' }]);
  const dir = dataDir('restart');
  try {
    const server = await startTestServer({ entry: app.entry, cwd: join(app.root, 'current'), dataDir: dir });
    let childPid: number | undefined;
    try {
      writeFileSync(join(dir, 'backend-stderr.log'), '(node:1) Warning: of the old backend\n');
      assert.equal((await api(server, 'POST', '/api/restart')).status, 202);
      childPid = readRuntime(server.runtimeFile)?.pid;
      assert.ok(childPid !== undefined && childPid !== server.child.pid, 'another process');
      assert.equal(readlinkSync(`/proc/${childPid}/fd/2`), join(dir, 'backend-stderr.log'));
      assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('backend-stderr')), ['backend-stderr.log']);
      assert.equal(statSync(join(dir, 'backend-stderr.log')).mode & 0o777, 0o600);
      assert.match(read(dir, 'problems.log'), / \[warn\] \[boot\] the previous backend left this .*Warning: of the old backend/);
      assert.ok((await settleWithin(server.exit, WAIT_MS)) !== undefined, 'the old backend left');
    } finally {
      const pid = childPid;
      if (pid !== undefined && pidAlive(pid)) {
        process.kill(pid, 'SIGTERM');
        await waitUntil(() => (pidAlive(pid) ? undefined : true), 'the new backend to exit', WAIT_MS);
      }
      await server.stop();
    }
  } finally {
    app.remove();
  }
});

test('only the end of a long file is logged, control and bidi characters stripped; a FIFO is refused and left', () => {
  const dir = dataDir('unit');
  const lines: string[] = [];
  const log: Logger = (level, message) => lines.push(`${level} ${message}`);
  const file = join(dir, 'backend-stderr.prev.log');

  reportPreviousStderr(dir, log);
  writeFileSync(file, '\n\n');
  reportPreviousStderr(dir, log);
  assert.deepEqual(lines, [], 'nothing there, or nothing in it, says nothing');
  assert.equal(existsSync(file), false, 'the empty one is removed');

  writeFileSync(file, `${'early\n'.repeat(100_000)}LAST \u202e\u2066\u001b[31mred\u0000 ${'y'.repeat(5000)}\n`);
  reportPreviousStderr(dir, log);
  assert.equal(lines.length, 1);
  const line = lines[0] as string;
  assert.match(line, /^warn .*, last 25 line\(s\): early \| .* \| LAST  \[31mred  y+$/);
  assert.ok(line.length < 1000, `bounded: ${line.length}`);

  execFileSync('mkfifo', [file]);
  reportPreviousStderr(dir, log); // An open that waited here would hang the test.
  assert.equal(lines[1], `warn ${file} refused: not a regular file`);
  assert.ok(statSync(file).isFIFO());
});

test('a pty-host that dies at import: its text is in the log beside the exit code, and the session still starts', async () => {
  const app = installedApp([{ name: 'v1' }]);
  const dir = dataDir('host-import');
  try {
    const file = join(app.dir('v1'), 'server', 'pty-host-server.ts'); // Only the pty-host imports it.
    writeFileSync(file, `${readFileSync(file, 'utf8')}\nthrow new Error('host boom at import');\n`);
    const server = await startTestServer({ entry: app.entry, cwd: join(app.root, 'current'), dataDir: dir });
    try {
      await createSession(server, { cwd: '/tmp', command: 'bash', args: ['-c', 'sleep 60'], cols: 80, rows: 24 });
      const log = read(dir, 'server.log');
      const text = /\[warn\] \[pty-host\] the pty-host that ended left this on its error output, .*host boom at import/g;
      assert.equal(log.match(text)?.length, 2, 'one per attempt');
      assert.ok(log.search(text) < log.indexOf('the pty-host exited with code 1 before it was ready'), 'right before the exit code');
      assert.match(read(dir, 'problems.log'), /host boom at import/);
      assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('pty-host-stderr')), []);
    } finally {
      await server.stop();
    }
  } finally {
    app.remove();
  }
});

test('a running pty-host keeps its file, a second start leaves it alone, and its end is reported', async () => {
  const dir = await makeHostDir();
  const lines: string[] = [];
  const log: Logger = (level, message) => lines.push(`${level} ${message}`);
  const file = join(dir, 'pty-host-stderr.log');
  writeFileSync(file, 'of the host before\n');
  const host = await startPtyHost({ dataDir: dir, build: 'test', log });
  trackHost(host.pid);
  assert.equal(readlinkSync(`/proc/${host.pid}/fd/2`), file);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(lines, ['warn the pty-host that ended left this on its error output, last 1 line(s): of the host before']);

  // Finds the first one running: the second child exits 3, and says nothing.
  assert.equal((await startPtyHost({ dataDir: dir, build: 'test', log })).pid, host.pid);
  assert.equal(readlinkSync(`/proc/${host.pid}/fd/2`), file, "still the running one's");
  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('pty-host-stderr')), ['pty-host-stderr.log']);
  assert.equal(lines.length, 1);

  // What native code prints as it dies ends up in that file; the exit reports it.
  appendFileSync(file, 'FATAL ERROR: heap out of memory\n');
  process.kill(host.pid, 'SIGKILL');
  await waitUntil(() => (lines.length > 1 ? true : undefined), 'the report');
  assert.equal(lines[1], 'warn the pty-host that ended left this on its error output, last 1 line(s): FATAL ERROR: heap out of memory');
  assert.equal(existsSync(file), false);
});
