/**
 * Keeping Claude Code on the latest version, end to end on the server side
 * (Quality Q18, `.claude/plans/quality/PLAN-Q18.md`): where it is switched on,
 * GET /api/runtime's `claude.update` and POST /api/claude/update, a backend
 * that ends or hands over while the installer runs — and the proof that the
 * test suite itself can never update the machine it runs on.
 *
 * How: real server children (a clone, and an unpacked bundle for the installed
 * app), each with a HOME of its own that holds a native `claude` double, and
 * the release host replaced by a loopback server
 * (tests/helpers/claude-update-fixture.ts). An install waits for a file the
 * test creates, so `installing` is a state the test holds, not one it races.
 *
 * Why it matters: the installer outlives the backend on purpose. If the next
 * one does not find it, two 326 MB installs run at once; if it finds the wrong
 * process, it kills something of the user's.
 *
 * NOT claimed: the check and install rules case by case
 * (tests/server/claude-update.test.ts); the record's refusals
 * (tests/server/claude-install.test.ts); the browser's half (tests/ui/).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ClaudeUpdateStatus, RuntimeInfo, RuntimeStatusResponse } from '../../shared/protocol.ts';
import {
  api,
  createSession,
  exists,
  makeTempDir,
  projectRoot,
  rawRequest,
  readServerLog,
  removeTempDir,
  startTestServer,
  trackedFiles,
  waitForLog,
  waitUntil,
  type TestServer,
} from '../helpers/helpers.ts';
import {
  isRunning,
  nativeClaude,
  releaseHost,
  type NativeClaude,
  type ReleaseHost,
} from '../helpers/claude-update-fixture.ts';
import { installedApp } from '../helpers/restart-installed-fixture.ts';

const OLD = '2.1.300';
const NEW = '2.1.356';
const INSTALL_CALL = '2|install|latest|';
/** An install that is under way until the test calls `finish`, or is over and its HOME removed: it outlives the backend. */
const HELD_INSTALL = `until [ -e "$HOME/go" ]; do [ -d "$HOME" ] || exit 1; sleep 0.05; done; install_version ${NEW}`;

let root: string;
let host: ReleaseHost;
const servers: TestServer[] = [];
let homes = 0;

before(async () => {
  root = await makeTempDir('ai-sm-claude-update-route-');
  host = await releaseHost(NEW);
});

after(async () => {
  await Promise.all(servers.map((s) => s.stop()));
  await host?.stop();
  if (root !== undefined) await removeTempDir(root);
});

function newHome(plan = HELD_INSTALL): NativeClaude {
  homes += 1;
  const home = join(root, `home-${homes}`);
  mkdirSync(home);
  const claude = nativeClaude(home, OLD);
  claude.plan(plan);
  return claude;
}

const finish = (claude: NativeClaude): void => writeFileSync(join(claude.home, 'go'), '');

async function start(
  claude: NativeClaude,
  env: Record<string, string>,
  opts: { dataDir?: string; entry?: string; cwd?: string } = {},
): Promise<TestServer> {
  const server = await startTestServer({
    ...opts,
    env: { ...claude.env, AI_SM_CLAUDE_RELEASES_BASE: host.base, ...env },
  });
  servers.push(server);
  return server;
}

type At = Pick<RuntimeInfo, 'port' | 'token'>;

async function updateOf({ port, token }: At): Promise<ClaudeUpdateStatus> {
  const res = await fetch(`http://127.0.0.1:${port}/api/runtime`, { headers: { 'x-auth-token': token } });
  return ((await res.json()) as RuntimeStatusResponse).claude.update;
}

const reached = (at: At, state: string): Promise<ClaudeUpdateStatus> =>
  waitUntil(async () => {
    const update = await updateOf(at);
    return update.state === state ? update : undefined;
  }, `claude.update to be ${state}`);

test('a dev backend with the switch: installed by itself, seen in GET /api/runtime; a second request is refused while it runs', async () => {
  const claude = newHome();
  const server = await start(claude, { AI_SM_CLAUDE_UPDATE: '1' });
  assert.deepEqual(await reached(server, 'installing'), { state: 'installing', latest: NEW, error: null });
  await waitUntil(() => (claude.installs().length === 1 ? true : undefined), 'the installer to start');
  const refused = await api(server, 'POST', '/api/claude/update');
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.body, { error: 'Claude Code is already being updated.' });
  finish(claude);
  assert.deepEqual(await reached(server, 'current'), { state: 'current', latest: NEW, error: null });
  const runtime = (await api(server, 'GET', '/api/runtime')).body as RuntimeStatusResponse;
  assert.equal(runtime.claude.version, NEW);
  const again = await api(server, 'POST', '/api/claude/update');
  assert.equal(again.status, 409);
  assert.deepEqual(again.body, { error: 'Claude Code is already up to date.' });
  assert.deepEqual(claude.installs(), [INSTALL_CALL]);
  await waitForLog(server, `[claude] installing Claude Code ${NEW} over ${OLD}, at the start of the app: `);
  await waitForLog(server, `[claude] Claude Code ${NEW} is installed; the installer exited with code 0 after `);
});

test('the button: 202 {} and `installing` on the very next poll; token, Origin and method as every other route', async () => {
  const claude = newHome();
  const server = await start(claude, { AI_SM_CLAUDE_UPDATE: '1', DISABLE_AUTOUPDATER: '1' });
  await reached(server, 'available');

  const path = '/api/claude/update';
  const auth = { 'x-auth-token': server.token };
  assert.equal((await rawRequest(server.port, { method: 'POST', path })).status, 401, 'no token');
  assert.equal(
    (await rawRequest(server.port, { method: 'POST', path, headers: { ...auth, origin: 'http://evil.example.com' } })).status,
    403,
    'another origin',
  );
  assert.equal((await api(server, 'GET', path)).status, 405);
  assert.deepEqual(await updateOf(server), { state: 'available', latest: NEW, error: null }, 'nothing started');
  assert.deepEqual(claude.installs(), []);

  const [first, second] = await Promise.all([api(server, 'POST', path), api(server, 'POST', path)]);
  assert.deepEqual([first.status, second.status].sort(), [202, 409], 'two windows at once: one install');
  assert.deepEqual((first.status === 202 ? first : second).body, {});
  assert.equal((await updateOf(server)).state, 'installing', 'no cache hides it');
  finish(claude);
  await reached(server, 'current');
  assert.deepEqual(claude.installs(), [INSTALL_CALL]);
});

test('a session never inherits the switch or the release host', async () => {
  const claude = newHome();
  const server = await start(claude, { AI_SM_CLAUDE_UPDATE: '1', DISABLE_AUTOUPDATER: '1' });
  const out = join(claude.home, 'session.env');
  await createSession(server, { cwd: '/tmp', command: 'bash', args: ['-c', `env > ${out}.new; mv ${out}.new ${out}`], cols: 80, rows: 24 });
  const env = await waitUntil(async () => ((await exists(out)) ? readFileSync(out, 'utf8') : undefined), 'the session');
  assert.match(env, /^HOME=/m);
  assert.doesNotMatch(env, /AI_SM_CLAUDE_/);
});

test('a backend that ends during an install leaves it running, and the next one waits for it instead of starting a second', async () => {
  const claude = newHome();
  const dataDir = join(root, 'kept-data');
  const first = await start(claude, { AI_SM_CLAUDE_UPDATE: '1' }, { dataDir });
  await waitUntil(() => (claude.installs().length === 1 ? true : undefined), 'the installer to start');
  const pid = Number(await waitUntil(() => claude.read('installer.pid').trim() || undefined, 'its pid'));
  const record = join(dataDir, 'claude-install.json');
  assert.equal(statSync(record).mode & 0o777, 0o600);
  assert.equal((JSON.parse(readFileSync(record, 'utf8')) as { pid: number }).pid, pid);

  await first.stop();
  assert.equal(isRunning(pid), true, 'the installer outlives the backend');
  assert.match(await readServerLog(first), /the Claude Code install goes on without this backend/);

  const second = await start(claude, { AI_SM_CLAUDE_UPDATE: '1' }, { dataDir });
  assert.deepEqual(await reached(second, 'installing'), { state: 'installing', latest: NEW, error: null });
  await waitForLog(second, `an install of Claude Code ${NEW} is still running (pid ${pid}); waiting for it`);
  assert.equal((await api(second, 'POST', '/api/claude/update')).status, 409);
  finish(claude);
  assert.deepEqual(await reached(second, 'current'), { state: 'current', latest: NEW, error: null });
  assert.deepEqual(claude.installs(), [INSTALL_CALL], 'one install in both runs');
  assert.equal(await exists(record), false, 'the record is gone with it');
});

test('the installed app needs no switch, and a restart handoff during an install does not start a second one', async () => {
  const claude = newHome();
  const app = installedApp([{ name: 'v1' }]);
  try {
    const server = await start(claude, { AI_SM_CLAUDE_UPDATE: '' }, { entry: app.entry, cwd: join(app.root, 'current') });
    await reached(server, 'installing');
    await waitUntil(() => (claude.installs().length === 1 ? true : undefined), 'the installer to start');
    assert.equal((await api(server, 'POST', '/api/restart')).status, 202);
    const child = await waitUntil(() => {
      const runtime = JSON.parse(readFileSync(server.runtimeFile, 'utf8')) as RuntimeInfo;
      return runtime.pid !== server.child.pid ? runtime : undefined;
    }, 'the new backend to take over', 60_000);
    try {
      assert.equal((await reached(child, 'installing')).latest, NEW);
      assert.match(
        await readServerLog(server),
        /the Claude Code install goes on without this backend/,
        'the old backend stopped caring before it handed over',
      );
      finish(claude);
      await reached(child, 'current');
      assert.deepEqual(claude.installs(), [INSTALL_CALL], 'one install, over the restart');
    } finally {
      process.kill(child.pid, 'SIGTERM');
      await waitUntil(() => (isRunning(child.pid) ? undefined : true), 'the new backend to stop');
    }
  } finally {
    app.remove();
  }
});

test('AI_SM_CLAUDE_RELEASES_BASE off loopback: the server refuses to start and names the variable', async () => {
  for (const value of ['https://downloads.claude.ai.example.com', 'http://127.0.0.2:8787', 'http://127.0.0.1:1/prefix']) {
    const child = spawn(process.execPath, [join(projectRoot, 'server', 'index.ts')], {
      cwd: projectRoot,
      env: { ...process.env, AI_SM_DATA_DIR: join(root, 'refused'), AI_SM_CLAUDE_RELEASES_BASE: value },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    const code = await new Promise((resolve) => child.once('close', resolve));
    assert.equal(code, 1, value);
    assert.match(stderr, /AI_SM_CLAUDE_RELEASES_BASE must /, value);
    assert.equal(await exists(join(root, 'refused', 'runtime.json')), false, value);
  }
});

// ---------------------------------------------------------------------------
// The suite itself
// ---------------------------------------------------------------------------

test('no backend of the suite updates Claude Code: not an installed bundle, and not one a test spawns by hand', async () => {
  // The dangerous case is the installed bundle, where updates are on by
  // default. Everything it would need is there — a native claude, a newer
  // version — and it must ask nobody and install nothing.
  assert.equal(process.env['AI_SM_CLAUDE_UPDATE'], '0', 'set for this whole process: helpers/test-server.ts');
  const claude = newHome();
  const app = installedApp([{ name: 'v1' }]);
  const asked = host.requests.length;
  try {
    const server = await start(claude, {}, { entry: app.entry, cwd: join(app.root, 'current') });
    await waitForLog(server, '[claude] this backend does not update Claude Code');
    await waitForLog(server, `[claude] Claude Code ${OLD} (`);
    assert.deepEqual(await updateOf(server), { state: 'off', latest: null, error: null });
    assert.equal((await api(server, 'POST', '/api/claude/update')).status, 503);
    assert.equal(host.requests.length, asked, 'the release host was not asked');
    assert.deepEqual(claude.installs(), []);
    await server.stop();
  } finally {
    app.remove();
  }
});

test('every test that starts a backend loads the helper that switches updates off', () => {
  const spawners = trackedFiles().filter((file) => {
    if (!/^tests\/.*\.test\.ts$/.test(file)) return false;
    const text = readFileSync(join(projectRoot, file), 'utf8');
    return /spawn\(\s*process\.execPath/.test(text) && text.includes('AI_SM_DATA_DIR:');
  });
  assert.ok(spawners.length >= 7, `the scan finds them: ${spawners.join(', ')}`);
  for (const file of spawners) {
    const text = readFileSync(join(projectRoot, file), 'utf8');
    assert.ok(text.includes("from '../helpers/helpers.ts'"), `${file} spawns a backend without helpers.ts`);
    assert.ok(text.includes('...process.env'), `${file} must pass this process's environment on`);
  }
  const smoke = readFileSync(join(projectRoot, 'scripts', 'build-bundle.sh'), 'utf8');
  assert.ok(smoke.includes('exec env AI_SM_DATA_DIR="$data" AI_SM_CLAUDE_UPDATE=0 '), 'the release smoke test too');
});
