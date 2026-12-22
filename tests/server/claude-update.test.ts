/**
 * server/claude-update.ts `ClaudeUpdater` and server/claude-install.ts — Quality
 * Q18 (`.claude/plans/quality/PLAN-Q18.md` § Test gate, "Check", "Install" and
 * "Never automatic"): is a newer Claude Code out, the one install that brings
 * it, and what GET /api/runtime says meanwhile.
 *
 * How: in-process, with the REAL `ClaudeVersionWatch` beside the updater, a
 * `claude` double laid out as a native install in a temp HOME, and a loopback
 * HTTP server as the release host (tests/helpers/claude-update-fixture.ts).
 * Real spawns and real requests, because the seams that matter are the argv,
 * the process group and what `fetch` does with a redirect. The hourly check
 * and the install timeout run on short intervals the constructor takes; their
 * real values are pinned by the timers they arm.
 *
 * Why it matters: this runs an installer on the user's machine without being
 * asked. One that runs twice, for the wrong kind of install, or against the
 * user's DISABLE_* switch is a change to their system they did not want; one
 * whose exit code is believed reports failures that did not happen.
 *
 * NOT claimed: the real installer itself (its output is a capture; the live
 * check is in the spec's Final gate); the route, the environment switch, and
 * a restart during an install (tests/server/claude-update-route.test.ts).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ClaudeUpdater } from '../../server/claude-update.ts';
import { failureLine, writeInstallRecord } from '../../server/claude-install.ts';
import { ClaudeVersionWatch } from '../../server/claude-version.ts';
import type { FetchLike } from '../../server/update-release.ts';
import { makeTempDir, nextImmediate, removeTempDir, spyTimeouts, waitUntil } from '../helpers/helpers.ts';
import {
  OFFLINE_REASON,
  REAL_OFFLINE,
  REAL_SUCCESS_TEXT,
  isRunning,
  nativeClaude,
  releaseHost,
  type NativeClaude,
  type ReleaseHost,
} from '../helpers/claude-update-fixture.ts';

const OLD = '2.1.300';
const NEW = '2.1.356';
/** The one legitimate install call: two arguments, these. */
const INSTALL_CALL = '2|install|latest|';

let root: string;
let host: ReleaseHost;
let homes = 0;

before(async () => {
  root = await makeTempDir('ai-sm-claude-update-');
  host = await releaseHost(NEW);
});

after(async () => {
  await host?.stop();
  if (root !== undefined) await removeTempDir(root);
});

interface World {
  claude: NativeClaude;
  updater: ClaudeUpdater;
  watch: ClaudeVersionWatch;
  dataDir: string;
  lines: string[];
  /** `start()` as server/index-claude.ts calls it. */
  start: () => Promise<void>;
  /** Wait for a state, and answer the whole status. */
  reached: (state: string) => Promise<ReturnType<ClaudeUpdater['status']>>;
}

interface WorldOptions {
  version?: string;
  env?: Record<string, string>;
  enabled?: boolean;
  fetchImpl?: FetchLike;
  intervalMs?: number;
  firstRetriesMs?: readonly number[];
  installTimeoutMs?: number;
}

/** One backend's worth of state: its own HOME, data dir, watch and updater. */
function world({ version = OLD, env = {}, enabled = true, ...seams }: WorldOptions = {}): World {
  homes += 1;
  const home = join(root, `home-${homes}`);
  const dataDir = join(root, `data-${homes}`);
  mkdirSync(home);
  mkdirSync(dataDir);
  const claude = nativeClaude(home, version);
  const lines: string[] = [];
  const log = (level: string, msg: string): void => void lines.push(`${level} ${msg}`);
  const readEnv = (): Record<string, string> => ({ ...claude.env, ...env });
  const watch = new ClaudeVersionWatch({ env: readEnv, log });
  const updater = new ClaudeUpdater({
    enabled,
    env: readEnv,
    log,
    watch,
    releasesBase: host.base,
    dataDir,
    installFile: join(dataDir, 'claude-install.json'),
    ...seams,
  });
  return {
    claude,
    updater,
    watch,
    dataDir,
    lines,
    start: () => updater.start(watch.start()),
    reached: (state) =>
      waitUntil(() => (updater.status().state === state ? updater.status() : undefined), `state ${state}`),
  };
}

function stop(w: World): void {
  w.updater.stop();
  w.watch.stop();
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

test('a newer version at the start is installed by itself, with exactly `install latest`, and the state goes back to current', async () => {
  host.answer(NEW);
  const w = world();
  w.claude.plan(`install_version ${NEW}`);
  const asked = host.requests.length;
  const started = w.start();
  assert.deepEqual(w.updater.status(), { state: 'checking', latest: null, error: null }, 'the request is out');
  await started;
  assert.deepEqual(w.updater.status(), { state: 'installing', latest: NEW, error: null }, 'no moment of `available`');
  assert.deepEqual(await w.reached('current'), { state: 'current', latest: NEW, error: null });
  assert.equal(w.watch.version(), NEW, 'the version the app reports is the new one');
  assert.deepEqual(w.claude.installs(), [INSTALL_CALL]);
  assert.equal(w.claude.probes(), 2, 'one probe at the start, one after the install');
  assert.deepEqual(
    host.requests.slice(asked).map((r) => r.line),
    ['GET /claude-code-releases/latest'],
  );
  assert.ok(!JSON.stringify(host.requests.at(-1)?.headers).includes('session-manager'), 'nothing names this app');
  assert.deepEqual(readdirSync(w.dataDir), [], 'no record and no output file is left behind');
  assert.deepEqual(w.lines.filter((l) => l.startsWith('warn')), []);
  stop(w);
});

test('the installer runs in the sessions’ environment, in the home folder', async () => {
  host.answer(NEW);
  const w = world({ env: { MARKER_OF_THE_SESSIONS: 'yes' } });
  w.claude.plan(`install_version ${NEW}`);
  await w.start();
  await w.reached('current');
  assert.match(w.claude.read('installer.env'), /^MARKER_OF_THE_SESSIONS=yes$/m);
  assert.equal(w.claude.read('installer.cwd').trim(), w.claude.home);
  stop(w);
});

test('the same version, an older one, and a newline after it: current, and nothing is installed', async () => {
  for (const [answer, latest] of [
    [OLD, OLD],
    ['2.1.299', '2.1.299'],
    ['2.1.99', '2.1.99'],
    [`${OLD}\n`, OLD],
  ] as const) {
    host.answer(answer);
    const w = world();
    await w.start();
    assert.deepEqual(w.updater.status(), { state: 'current', latest, error: null }, JSON.stringify(answer));
    assert.deepEqual(w.claude.installs(), [], JSON.stringify(answer));
    stop(w);
  }
});

test('an answer that is not exactly one version is one info line and no message: current, latest unknown', async () => {
  const answers: [string, Parameters<ReleaseHost['answer']>[0], RegExp][] = [
    ['garbage', '<!doctype html>', /\(not a version\)$/],
    ['a version and more', `${NEW} --force`, /\(not a version\)$/],
    ['a v in front', `v${NEW}`, /\(not a version\)$/],
    ['empty', '', /\(not a version\)$/],
    ['too long', `${NEW}${' '.repeat(65)}`, /\(body exceeds 64 bytes\)$/],
    ['an error status', (_req, res) => void res.writeHead(503).end(NEW), /\(HTTP 503\)$/],
    ['a redirect', (_req, res) => void res.writeHead(302, { location: '/elsewhere' }).end(), /\(TypeError\)$/],
    ['a dropped connection', (req) => void req.socket.destroy(), /\(TypeError\)$/],
  ];
  for (const [what, answer, reason] of answers) {
    host.answer(answer);
    const asked = host.requests.length;
    const w = world();
    await w.start();
    assert.deepEqual(w.updater.status(), { state: 'current', latest: null, error: null }, what);
    const said = w.lines.filter((l) => l.includes('no usable answer'));
    assert.equal(said.length, 1, `${what}: ${w.lines.join('\n')}`);
    assert.match(said[0] ?? '', /^info /, what);
    assert.match(said[0] ?? '', reason, what);
    assert.equal(host.requests.length, asked + 1, `${what}: asked once, no redirect followed`);
    assert.deepEqual(w.claude.installs(), [], what);
    stop(w);
  }
});

test('a release host that never answers, or never ends its answer, is given up after 5 seconds', async () => {
  for (const answer of [() => undefined, (_req, res) => void res.write('2.1.')] as Parameters<ReleaseHost['answer']>[0][]) {
    host.answer(answer);
    const w = world();
    const at = performance.now();
    await w.start();
    const took = performance.now() - at;
    assert.ok(took > 4_500 && took < 9_000, `took ${Math.round(took)}ms`);
    assert.equal(w.updater.status().state, 'current');
    stop(w);
  }
});

test('the check asks https://downloads.claude.ai when nothing overrides it, and refuses redirects', async () => {
  const { DEFAULT_CLAUDE_RELEASES_BASE } = await import('../../server/config.ts');
  assert.equal(DEFAULT_CLAUDE_RELEASES_BASE, 'https://downloads.claude.ai');
  const calls: [string, RequestInit | undefined][] = [];
  const w = world({
    fetchImpl: async (url, init) => {
      calls.push([url, init]);
      return new Response(OLD);
    },
  });
  await w.start();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.[0], `${host.base}/claude-code-releases/latest`);
  assert.equal(calls[0]?.[1]?.redirect, 'error');
  assert.equal(calls[0]?.[1]?.headers, undefined, 'no header of ours at all');
  stop(w);
});

// ---------------------------------------------------------------------------
// The install
// ---------------------------------------------------------------------------

test('one install at a time: a request while one runs is refused and starts nothing', async () => {
  host.answer(NEW);
  const w = world();
  w.claude.plan(`until [ -e "$HOME/go" ]; do sleep 0.05; done; install_version ${NEW}`);
  const started = w.start();
  assert.equal(w.updater.request(), 'running', 'the first check is still out');
  await started;
  await waitUntil(() => (w.claude.installs().length === 1 ? true : undefined), 'the install to start');
  assert.equal(w.updater.request(), 'running');
  assert.equal(w.updater.request(), 'running');
  writeFileSync(join(w.claude.home, 'go'), '');
  await w.reached('current');
  assert.equal(w.updater.request(), 'current', 'nothing to install any more');
  assert.deepEqual(w.claude.installs(), [INSTALL_CALL]);
  stop(w);
});

test('a non-zero exit is failed with the reason the installer gave, and Try again starts a new one', async () => {
  host.answer(NEW);
  const w = world();
  w.claude.plan(REAL_OFFLINE);
  await w.start();
  assert.deepEqual(await w.reached('failed'), { state: 'failed', latest: NEW, error: OFFLINE_REASON });
  assert.equal(w.watch.version(), OLD);
  const warned = w.lines.filter((l) => l.startsWith('warn'));
  assert.equal(warned.length, 1, w.lines.join('\n'));
  assert.match(warned[0] ?? '', /install of Claude Code 2\.1\.356 did not work: exited with code 1 after \d+ms, now 2\.1\.300; last line "Failed to fetch /);
  assert.deepEqual(readdirSync(w.dataDir), []);

  w.claude.plan(`install_version ${NEW}`);
  assert.equal(w.updater.request(), 'started');
  assert.deepEqual(w.updater.status(), { state: 'installing', latest: NEW, error: null }, 'at once, the old error gone');
  await w.reached('current');
  assert.equal(w.claude.installs().length, 2);
  stop(w);
});

test('a non-zero exit is a success when the probe finds the latest version: another updater got there first', async () => {
  host.answer(NEW);
  const w = world();
  w.claude.plan(`install_version ${NEW}; echo 'Another process is installing Claude. Try again in a moment.'; exit 1`);
  await w.start();
  assert.deepEqual(await w.reached('current'), { state: 'current', latest: NEW, error: null });
  assert.deepEqual(w.lines.filter((l) => l.startsWith('warn')), []);
  stop(w);
});

test('an exit 0 that changed nothing is failed, and does not quote the installer’s cheerful last line', async () => {
  host.answer(NEW);
  const w = world();
  w.claude.plan(REAL_SUCCESS_TEXT);
  await w.start();
  assert.deepEqual(await w.reached('failed'), {
    state: 'failed',
    latest: NEW,
    error: 'The update ended, but Claude Code is not on the latest version.',
  });
  stop(w);
});

test('a hang is killed at the timeout, with everything the installer started', async () => {
  host.answer(NEW);
  const w = world({ installTimeoutMs: 700 });
  // The real one, killed halfway, leaves an empty file with the new version's name.
  w.claude.plan(
    `: > "$HOME/.local/share/claude/versions/${NEW}"; sleep 300 & echo $! > "$HOME/child.pid"; echo Downloading; wait`,
  );
  await w.start();
  assert.deepEqual(await w.reached('failed'), {
    state: 'failed',
    latest: NEW,
    error: 'The update took too long and was stopped.',
  });
  for (const file of ['installer.pid', 'child.pid']) {
    const pid = Number(w.claude.read(file));
    assert.ok(pid > 1, `${file} was written`);
    await waitUntil(() => (isRunning(pid) ? undefined : true), `${file} ${pid} to be gone`);
  }
  assert.deepEqual(readdirSync(w.dataDir), []);
  assert.equal(w.watch.version(), OLD, 'the old one still runs');
  w.claude.plan(`install_version ${NEW}`);
  assert.equal(w.updater.request(), 'started');
  assert.equal((await w.reached('current')).error, null, 'Try again works over what the kill left');
  stop(w);
});

test('an adopted installer gets its time from the adoption on, and is then ended', async () => {
  const w = world({ installTimeoutMs: 1_500 });
  const hung = spawn('sleep', ['300'], { stdio: 'ignore', detached: true });
  const pid = hung.pid as number;
  try {
    writeInstallRecord(join(w.dataDir, 'claude-install.json'), pid, NEW, () => undefined);
    const at = performance.now();
    await w.start();
    assert.deepEqual(w.updater.status(), { state: 'installing', latest: NEW, error: null });
    assert.equal((await w.reached('failed')).error, 'The update took too long and was stopped.');
    assert.ok(performance.now() - at >= 1_500, 'not before its time');
    await waitUntil(() => (isRunning(pid) ? undefined : true), 'the installer to be gone');
    assert.deepEqual(w.claude.installs(), [], 'none started beside it');
  } finally {
    hung.kill('SIGKILL');
    stop(w);
  }
});

test('an installer that cannot be started is failed, never an exception', async () => {
  host.answer(NEW);
  const w = world();
  // Executable for the PATH lookup, but its interpreter does not exist.
  const file = join(w.claude.home, '.local', 'share', 'claude', 'versions', OLD);
  await w.watch.start();
  writeFileSync(file, '#!/no/such/interpreter\n');
  chmodSync(file, 0o755);
  await w.updater.start(Promise.resolve());
  assert.deepEqual(await w.reached('failed'), {
    state: 'failed',
    latest: NEW,
    error: 'The update could not be started.',
  });
  stop(w);
});

test('the real clocks: an install gets ten minutes, the check comes back every hour, and neither holds the process', async () => {
  host.answer(NEW);
  const w = world();
  w.claude.plan(`install_version ${NEW}`);
  const spy = spyTimeouts();
  try {
    await w.start();
    await waitUntil(() => (spy.armed.some((a) => a.ms === 600_000) ? true : undefined), 'the install timer');
    for (const ms of [600_000, 3_600_000]) {
      const timers = spy.armed.filter((a) => a.ms === ms);
      assert.equal(timers.length, 1, `one timer of ${ms}ms`);
      assert.equal(timers[0]?.handle.hasRef(), false, `${ms}ms: unref'd`);
    }
    await w.reached('current');
  } finally {
    stop(w);
    spy.restore();
  }
});

test('failureLine: the last line with a reason in it, cleaned, short, without commands or credentials', () => {
  for (const [output, line] of [
    ['', ''],
    ['one\ntwo\n\n', 'two'],
    ['reason\n✘\n———\n', 'reason'],
    ['reason\nTry running with --force to override checks\n', 'reason'],
    ['reason\nRun `claude install 2.1.356 --force` to repair\n', 'reason'],
    ['reason\ncurl -k instead\n', 'reason'],
    ['the well-known host - not reachable\n', 'the well-known host - not reachable'],
    ['\u001b[2K\u001b[31mred\u001b[0m \u202etext\u0007\r', 'red text'],
    ['x'.repeat(500), 'x'.repeat(200)],
    // Credentials: with and without a scheme, with every sign a URL gives a meaning to.
    ['proxy http://user:hunter2@proxy.example:8080 refused\n', 'proxy proxy.example:8080 refused'],
    ['proxy http://user:hun@ter2@proxy.example:8080 refused\n', 'proxy proxy.example:8080 refused'],
    ['proxy http://user:hun/ter2@proxy.example refused\n', 'proxy proxy.example refused'],
    ['proxy user:hunter2@proxy.example:8080 refused\n', 'proxy proxy.example:8080 refused'],
    ['proxy http://user:hun?ter2@proxy.example refused\n', 'proxy refused'],
    ['proxy http://user:hun#ter2@proxy.example refused\n', 'proxy refused'],
    ['reason\nInvalid URL http://user:hun ter2@proxy.example\n', 'reason'],
    ['reason\nGET https://h.example/x?X-Amz-Signature=hunter2 failed\n', 'reason'],
    ['GET https://h.example/x?sig=hunter2&at=a@b.example failed\n', 'GET failed'],
    ['GET https://h.example/x?sig=hunter2 failed\n', 'GET https://h.example/x failed'],
    ['GET https://h.example/x#hunter2 failed\n', 'GET https://h.example/x failed'],
    ['reason\nProxy-Authorization: Basic aHVudGVyMg==\n', 'reason'],
    ['reason\nsent Basic aHVudGVyMg==\n', 'reason'],
    ['reason\nauthorization: Bearer hunter2\n', 'reason'],
    ['reason\nx-api-key: hunter2\n', 'reason'],
    ['Proxy-Authorization: Basic aHVudGVyMg==\n', ''],
    ['407 Proxy Authentication Required\n', '407 Proxy Authentication Required'],
    [`${OFFLINE_REASON}\n`, OFFLINE_REASON],
  ] as const) {
    assert.equal(failureLine(output), line, JSON.stringify(output.slice(0, 80)));
  }
});

test('an output longer than the part that is read: the half line it starts with is not quoted', async () => {
  host.answer(NEW);
  const w = world();
  // One line far past the 8 KiB, whose end alone looks harmless.
  w.claude.plan(`head -c 9000 /dev/zero | tr '\\0' x; echo 'hunter2'; exit 1`);
  await w.start();
  assert.equal((await w.reached('failed')).error, 'The update stopped before it was done.');
  assert.ok(!w.lines.join('\n').includes('hunter2'));
  stop(w);
});

test('an exit 0 whose new version cannot be read claims none, and the next check that reads it settles the matter', async () => {
  host.answer(NEW);
  const w = world({ intervalMs: 2_500 });
  w.claude.plan(`install_version ${NEW}; echo 'exit 1' > "$HOME/version-plan"`);
  await w.start();
  await waitUntil(() => (w.claude.probes() === 2 ? true : undefined), 'the probe after the install');
  assert.equal(w.updater.status().state, 'installing', 'asked once more before anything is said');
  assert.deepEqual(await w.reached('failed'), {
    state: 'failed',
    latest: NEW,
    error: 'The update ended, but Claude Code does not say which version it is.',
  });
  assert.equal(w.claude.probes(), 3);
  assert.ok(w.lines.some((l) => /now an unknown version; /.test(l)), w.lines.join('\n'));
  w.claude.versionPlan(null);
  assert.deepEqual(await w.reached('current'), { state: 'current', latest: NEW, error: null });
  assert.deepEqual(w.claude.installs(), [INSTALL_CALL], 'not installed again');
  stop(w);
});

test('an unread version that turns out to be the old one: the message changes with what is known', async () => {
  host.answer(NEW);
  const w = world();
  w.claude.plan(`echo 'exit 1' > "$HOME/version-plan"`);
  await w.start();
  assert.match((await w.reached('failed')).error ?? '', /does not say which version/);
  w.claude.versionPlan(null);
  await w.watch.recheck();
  assert.deepEqual(w.updater.status(), {
    state: 'failed',
    latest: NEW,
    error: 'The update ended, but Claude Code is not on the latest version.',
  });
  stop(w);
});

// ---------------------------------------------------------------------------
// Never automatic
// ---------------------------------------------------------------------------

test('DISABLE_AUTOUPDATER: offered, never installed by itself; DISABLE_UPDATES: off, no button; `0` is neither', async () => {
  host.answer(NEW);
  for (const [name, state, asked] of [
    ['DISABLE_AUTOUPDATER', 'available', 'started'],
    ['DISABLE_UPDATES', 'off', 'off'],
  ] as const) {
    const w = world({ env: { [name]: '1' } });
    await w.start();
    assert.deepEqual(w.updater.status(), { state, latest: NEW, error: null }, name);
    assert.deepEqual(w.claude.installs(), [], name);
    assert.equal(w.updater.request(), asked, name);
    if (asked === 'started') await w.reached('failed'); // The default plan; do not leave it running.
    else assert.deepEqual(w.claude.installs(), [], name);
    stop(w);
  }
  const w = world({ env: { DISABLE_AUTOUPDATER: '0', DISABLE_UPDATES: 'false' } });
  w.claude.plan(`install_version ${NEW}`);
  await w.start();
  await w.reached('current');
  assert.deepEqual(w.claude.installs(), [INSTALL_CALL]);
  stop(w);
});

test('a claude that is not a native install is never touched: off, the latest version still known, a request refused', async () => {
  host.answer(NEW);
  const w = world();
  const link = join(w.claude.home, '.local', 'bin', 'claude');
  rmSync(link);
  writeFileSync(link, `#!/bin/sh\necho "$@" >> "$HOME/npm-calls"\necho '${OLD} (Claude Code)'\n`);
  chmodSync(link, 0o755);
  await w.start();
  assert.equal(w.watch.version(), OLD);
  assert.deepEqual(w.updater.status(), { state: 'off', latest: NEW, error: null });
  assert.equal(w.updater.request(), 'off');
  assert.equal(w.claude.read('npm-calls'), '--version\n', 'asked its version, nothing else');
  stop(w);
});

test('no claude at all, or one that names no version: off, and nothing is installed', async () => {
  host.answer(NEW);
  const missing = world();
  rmSync(join(missing.claude.home, '.local', 'bin', 'claude'));
  await missing.start();
  assert.deepEqual(missing.updater.status(), { state: 'off', latest: NEW, error: null });
  stop(missing);

  const silent = world({ version: 'not-a-version' });
  await silent.start();
  assert.deepEqual(silent.updater.status(), { state: 'off', latest: NEW, error: null });
  assert.deepEqual(silent.claude.installs(), []);
  stop(silent);
});

test('a version that comes out later is offered, not installed; the button installs it', async () => {
  host.answer(OLD);
  const w = world({ intervalMs: 40 });
  await w.start();
  assert.equal(w.updater.status().state, 'current');
  host.answer(NEW);
  assert.deepEqual(await w.reached('available'), { state: 'available', latest: NEW, error: null });
  const asked = host.requests.length;
  await waitUntil(() => (host.requests.length >= asked + 2 ? true : undefined), 'two more checks');
  assert.equal(w.updater.status().state, 'available');
  assert.deepEqual(w.claude.installs(), [], 'never by itself');
  w.claude.plan(`install_version ${NEW}`);
  assert.equal(w.updater.request(), 'started');
  await w.reached('current');
  assert.deepEqual(w.claude.installs(), [INSTALL_CALL]);
  stop(w);
});

test('a failed start check is asked again, and the first answer still installs by itself; no retry says `checking`', async () => {
  host.answer('offline');
  const asked = host.requests.length;
  const w = world({ firstRetriesMs: [30, 30, 30, 30] });
  w.claude.plan(`install_version ${NEW}`);
  await w.start();
  assert.equal(w.updater.status().state, 'current', 'the first request is over');
  const during: string[] = [];
  host.answer((_req, res) => {
    // Seen from the release host: the retry is under way right now.
    during.push(w.updater.status().state);
    res.end(during.length < 3 ? 'offline' : NEW);
  });
  await waitUntil(() => (w.updater.status().latest === NEW ? true : undefined), 'the third retry to be answered');
  await w.reached('current');
  assert.deepEqual(during, ['current', 'current', 'current'], 'a launch is never held by a retry');
  assert.equal(host.requests.length, asked + 4, 'answered: no further retry');
  assert.deepEqual(w.claude.installs(), [INSTALL_CALL]);
  stop(w);
});

test('`checking` lasts until the version probe answered too, and the install starts without a moment of `off`', async () => {
  host.answer(NEW);
  const w = world();
  w.claude.plan(`install_version ${NEW}`);
  w.claude.versionPlan('until [ -e "$HOME/answer" ]; do sleep 0.05; done');
  const started = w.start();
  await waitUntil(() => (w.lines.some((l) => l.includes(`the latest Claude Code is ${NEW}`)) ? true : undefined), 'the request to be over');
  await nextImmediate();
  assert.equal(w.updater.status().state, 'checking', 'the probe is still out');
  writeFileSync(join(w.claude.home, 'answer'), '');
  await started;
  assert.equal(w.updater.status().state, 'installing');
  await w.reached('current');
  stop(w);
});

test('a start probe that gave no version is asked again with the check, and a late answer still installs by itself', async () => {
  host.answer(NEW);
  const w = world({ firstRetriesMs: [30, 30, 30, 30] });
  w.claude.plan(`install_version ${NEW}`);
  w.claude.versionPlan('exit 1');
  await w.start();
  assert.deepEqual(w.updater.status(), { state: 'off', latest: NEW, error: null }, 'nothing is claimed about it');
  await waitUntil(() => (w.claude.probes() >= 2 ? true : undefined), 'the version to be asked again');
  assert.deepEqual(w.claude.installs(), []);
  w.claude.versionPlan(null);
  await w.reached('current');
  assert.deepEqual(w.claude.installs(), [INSTALL_CALL]);
  assert.equal(w.watch.version(), NEW);
  stop(w);
});

test('a version still unknown after the start retries is asked at every later check, and then only offered', async () => {
  host.answer(NEW);
  const w = world({ firstRetriesMs: [10], intervalMs: 40 });
  w.claude.versionPlan('exit 1');
  await w.start();
  await waitUntil(() => (w.claude.probes() >= 4 ? true : undefined), 'the start, its retry and two later checks');
  assert.equal(w.updater.status().state, 'off');
  w.claude.versionPlan(null);
  await w.reached('available');
  assert.deepEqual(w.claude.installs(), []);
  stop(w);
});

test('the start check is asked again after 5, 15, 45 and 120 seconds, then only every hour; stop ends the retries', async (t) => {
  let asked = 0;
  const fetchImpl: FetchLike = async () => {
    asked += 1;
    throw new TypeError('fetch failed');
  };
  const w = world({ fetchImpl });
  await w.watch.start();
  // Timers of a second and more are held and fired by the test; the short
  // ones (waitUntil's own) run as they are.
  const held: { ms: number; fire: () => void; handle: NodeJS.Timeout }[] = [];
  const real = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fire: () => void, ms = 0) => {
    const handle = real(ms < 1_000 ? fire : () => undefined, ms);
    if (ms >= 1_000) held.push({ ms, fire, handle });
    return handle;
  });
  await w.updater.start(Promise.resolve());
  const gaps = [5_000, 15_000, 45_000, 120_000, 3_600_000, 3_600_000];
  for (const [i, gap] of gaps.entries()) {
    const timer = await waitUntil(() => held[i], `timer ${i}`);
    assert.equal(timer.ms, gap);
    assert.equal(timer.handle.hasRef(), false, `${gap}ms: unref'd`);
    assert.equal(asked, i + 1, 'one request per timer');
    clearTimeout(timer.handle);
    timer.fire();
  }
  const last = await waitUntil(() => held[gaps.length], 'the next hourly timer');
  stop(w);
  assert.equal((last.handle as unknown as { _destroyed: boolean })._destroyed, true, 'cleared by stop');
  assert.equal(held.length, gaps.length + 1);

  const early = world({ fetchImpl });
  await early.updater.start(Promise.resolve());
  const retry = await waitUntil(() => held[gaps.length + 1], 'the first retry');
  assert.equal(retry.ms, 5_000);
  stop(early);
  assert.equal((retry.handle as unknown as { _destroyed: boolean })._destroyed, true, 'cleared by stop');
});

test('a start check whose retries all failed: a later check only offers', async () => {
  host.answer('offline');
  const w = world({ intervalMs: 40, firstRetriesMs: [10] });
  await w.start();
  const asked = host.requests.length;
  await waitUntil(() => (host.requests.length >= asked + 2 ? true : undefined), 'the retry and one hourly check');
  host.answer(NEW);
  await w.reached('available');
  assert.deepEqual(w.claude.installs(), []);
  stop(w);
});

test('a failed install is not tried again by the next checks, and a still newer version is offered instead', async () => {
  host.answer(NEW);
  const w = world({ intervalMs: 40 });
  await w.start();
  await w.reached('failed');
  const asked = host.requests.length;
  await waitUntil(() => (host.requests.length >= asked + 3 ? true : undefined), 'three more checks');
  assert.equal(w.updater.status().state, 'failed', 'the message stands');
  assert.equal(w.claude.installs().length, 1);
  host.answer('2.1.357');
  assert.deepEqual(await w.reached('available'), { state: 'available', latest: '2.1.357', error: null });
  stop(w);
});

test('switched off: no request, no install, and the state says off', async () => {
  host.answer(NEW);
  const asked = host.requests.length;
  const w = world({ enabled: false });
  assert.deepEqual(w.updater.status(), { state: 'off', latest: null, error: null }, 'before start');
  await w.start();
  assert.deepEqual(w.updater.status(), { state: 'off', latest: null, error: null });
  assert.equal(w.updater.request(), 'off');
  assert.equal(host.requests.length, asked, 'nobody was asked');
  assert.deepEqual(w.claude.installs(), []);
  stop(w);
});

test('stopped during the first check (a restart hands over): no install is started any more', async () => {
  let answer: ((res: Response) => void) | undefined;
  const w = world({ fetchImpl: () => new Promise((resolve) => (answer = resolve)) });
  const started = w.start();
  await waitUntil(() => answer, 'the check to go out');
  stop(w);
  answer?.(new Response(NEW));
  await started;
  assert.equal(w.updater.request(), 'off');
  assert.deepEqual(w.claude.installs(), []);
  assert.equal(existsSync(join(w.dataDir, 'claude-install.json')), false);
});

// ---------------------------------------------------------------------------
// The version watch beside it
// ---------------------------------------------------------------------------

test('the replaced binary is probed once: a change the watch noticed during the install is not probed again later', async () => {
  host.answer(NEW);
  const w = world();
  w.claude.plan(`install_version ${NEW}; echo done > "$HOME/swapped"; until [ -e "$HOME/go" ]; do sleep 0.05; done`);
  await w.start();
  await waitUntil(() => (w.claude.read('swapped') !== '' ? true : undefined), 'the new binary to be in place');
  // GET /api/tools while the installer still runs: the watch schedules a
  // re-probe for the end of its one-minute window.
  await w.watch.binaryChanged();
  assert.ok(w.lines.some((l) => l.includes('probing its version again in ')), w.lines.join('\n'));
  assert.equal(w.claude.probes(), 1);
  const spy = spyTimeouts();
  try {
    writeFileSync(join(w.claude.home, 'go'), '');
    await w.reached('current');
    assert.equal(w.claude.probes(), 2, 'one probe for the new binary');
    await w.watch.binaryChanged();
    assert.ok(!spy.armed.some((a) => a.ms > 30_000), 'and none scheduled');
    assert.equal(w.claude.probes(), 2);
  } finally {
    spy.restore();
    stop(w);
  }
});
