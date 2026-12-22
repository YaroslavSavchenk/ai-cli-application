/**
 * problems.log — every `warn` and `error` line of server.log once more in one
 * small file (PLAN-QUALITY Q20, `.claude/plans/PLAN-QUALITY.md`;
 * server/config-log.ts `createLogger` + `openLogFile`) — and the fresh line
 * after a log whose last line a power-off cut.
 *
 * How: the logger in-process on temp files, two loggers on one file standing in
 * for the backend and the pty-host; then the real writers: a backend child with
 * a browser's error posted to it, and a pty-host child that really crashes.
 *
 * Why it matters: with two processes on one rotating file, a rotation done
 * twice throws the older generation away — the errors the user is looking for
 * are then gone without a trace.
 *
 * NOT claimed: the client-log route's own caps (`logging-client-log.test.ts`);
 * two processes that measure the same full file in the same microseconds.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_PROBLEM_BYTES, PROBLEMS_LOG, REFUSAL_LOG_MAX_PER_MINUTE, createLogger } from '../../server/config-log.ts';
import { makeTempDirSync, rawRequest, removeTempDir, startTestServer, waitForLog, wsExpectRejected } from '../helpers/helpers.ts';
import { postClientLog } from '../helpers/logging-fixture.ts';
import { HOST_ENTRY, STAY_ENV, hostLog, hostReady, makeHostDir, spawnHost, teardownHosts } from '../helpers/pty-host-fixture.ts';

after(() => teardownHosts());

/** Run `fn` on a fresh temp dir, removed afterwards. */
async function inTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = makeTempDirSync('ai-sm-problems-');
  try {
    await fn(dir);
  } finally {
    await removeTempDir(dir);
  }
}

test('warn and error lines go to problems.log too, byte for byte; debug and info do not', () =>
  inTempDir((dir) => {
    const file = join(dir, 'server.log');
    const problems = join(dir, PROBLEMS_LOG);
    const log = createLogger(file, 'debug', { file: problems });
    log('debug', 'D');
    log('info', 'I');
    assert.equal(existsSync(problems), false, 'no file until there is a problem');
    log('warn', '[ws] W');
    log('error', 'E');
    const lines = readFileSync(file, 'utf8').split('\n');
    assert.equal(lines.length, 5, 'server.log has all four');
    assert.equal(readFileSync(problems, 'utf8'), `${lines[2]}\n${lines[3]}\n`, 'the same two lines');
    assert.equal(statSync(problems).mode & 0o777, 0o600);
  }));

test('a minimum level of error keeps a warning out of both files', () =>
  inTempDir((dir) => {
    const log = createLogger(join(dir, 'server.log'), 'error', { file: join(dir, PROBLEMS_LOG) });
    log('warn', 'W');
    assert.equal(existsSync(join(dir, PROBLEMS_LOG)), false);
  }));

test('problems.log rotates at 1 MiB and keeps exactly one older generation', () =>
  inTempDir((dir) => {
    const problems = join(dir, PROBLEMS_LOG);
    const log = createLogger(join(dir, 'server.log'), 'debug', { file: problems });
    const big = 'x'.repeat(300 * 1024);
    // Three fit in 1 MiB: lines 0-2, 3-5 and 6 land in three generations.
    for (let i = 0; i < 7; i++) log('error', `BIG-${i} ${big}`);
    assert.ok(statSync(problems).size <= MAX_PROBLEM_BYTES);
    assert.match(readFileSync(problems, 'utf8'), /BIG-6 /);
    const older = readFileSync(`${problems}.1`, 'utf8');
    for (const i of [3, 4, 5]) assert.ok(older.includes(`BIG-${i} `), `BIG-${i} is in the older generation`);
    assert.equal(statSync(`${problems}.1`).mode & 0o777, 0o600);
    assert.equal(existsSync(`${problems}.2`), false, 'no second generation');
  }));

test('two writers on one full problems.log rotate it ONCE: the older generation keeps its lines', () =>
  inTempDir((dir) => {
    const problems = join(dir, PROBLEMS_LOG);
    const backend = createLogger(join(dir, 'server.log'), 'debug', { file: problems });
    const host = createLogger(join(dir, 'pty-host.log'), 'debug', { file: problems, tag: 'pty-host.log' });
    const big = (kib: number): string => 'x'.repeat(kib * 1024);
    host('error', `HOST-0 ${big(400)}`);
    host('error', `HOST-1 ${big(400)}`);
    // Does not fit: the backend rotates. The host still holds the rotated file
    // open and counts it as nearly full, so its next line looks like one too many.
    backend('error', `BACKEND-0 ${big(300)}`);
    host('error', `HOST-2 ${big(300)}`);
    const older = readFileSync(`${problems}.1`, 'utf8');
    const live = readFileSync(problems, 'utf8');
    assert.ok(older.includes('HOST-0 ') && older.includes('HOST-1 '), 'the full generation is still there');
    assert.ok(live.includes('BACKEND-0 ') && live.includes('HOST-2 '), 'and both later lines are in the live file');
    assert.match(live, / \[error\] \[pty-host\.log\] HOST-2 /, 'the tag names the log to read on in');
  }));

test('a log cut off by a power-off: the NUL bytes go, what was written stays, the next line is a fresh one', () =>
  inTempDir((dir) => {
    const whole = '2026-12-01T10:00:00.000Z [info] whole\n';
    const cut = `${whole}2026-12-01T10:00:01.000Z [inf`;
    // Across the 64 KiB steps it is searched in, and on their edges.
    for (const nuls of [1, 4096, 65_535, 65_536, 65_537, 200_000]) {
      const file = join(dir, `server-${nuls}.log`);
      writeFileSync(file, cut + '\0'.repeat(nuls));
      createLogger(file, 'debug')('error', 'NEXT');
      const text = readFileSync(file, 'utf8');
      assert.ok(text.startsWith(`${cut}\n`), `${nuls}: nothing but NULs went`);
      assert.match(text.slice(cut.length + 1), /^\d{4}-\S+Z \[error\] NEXT\n$/, `${nuls}: no empty line in between`);
    }
    // The same for problems.log, and the case where grep used to say nothing.
    const file = join(dir, 'server.log');
    const problems = join(dir, PROBLEMS_LOG);
    writeFileSync(file, `${whole}${'\0'.repeat(300)}`);
    writeFileSync(problems, 'cut without a newline');
    createLogger(file, 'debug', { file: problems })('error', 'NEXT');
    assert.match(readFileSync(file, 'utf8'), /^2026-\S+ \[info\] whole\n\d{4}-\S+Z \[error\] NEXT\n$/, 'a whole line needs no newline');
    assert.match(readFileSync(problems, 'utf8'), /^cut without a newline\n\d{4}-\S+Z \[error\] NEXT\n$/);
  }));

test('NUL bytes that are not at the end stay, and a file of only NULs starts empty', () =>
  inTempDir((dir) => {
    const inside = join(dir, 'inside.log');
    writeFileSync(inside, 'a\0\0b\0\n');
    createLogger(inside, 'debug')('info', 'NEXT');
    assert.ok(readFileSync(inside, 'utf8').startsWith('a\0\0b\0\n'), 'they end in a line: not a cut-off tail');
    const only = join(dir, 'only.log');
    writeFileSync(only, '\0'.repeat(100_000));
    createLogger(only, 'debug')('info', 'NEXT');
    assert.match(readFileSync(only, 'utf8'), /^\d{4}-\S+Z \[info\] NEXT\n$/);
  }));

test('a run of NULs longer than the cap is left whole: it rotates away with its file', () =>
  inTempDir((dir) => {
    const problems = join(dir, PROBLEMS_LOG);
    const size = 'kept'.length + MAX_PROBLEM_BYTES + 200_000;
    writeFileSync(problems, 'kept');
    truncateSync(problems, size);
    createLogger(join(dir, 'server.log'), 'debug', { file: problems })('error', 'NEXT');
    const older = readFileSync(`${problems}.1`, 'utf8');
    assert.ok(older.startsWith('kept\0'));
    assert.equal(older.trimEnd().length, size, 'untouched but for a line end');
    assert.match(readFileSync(problems, 'utf8'), /^\d{4}-\S+Z \[error\] NEXT\n$/);
  }));

test('during a restart: a second logger opening the file the first one trimmed takes no line of it', () =>
  inTempDir((dir) => {
    const file = join(dir, 'server.log');
    writeFileSync(file, `cut${'\0'.repeat(5000)}`);
    const old = createLogger(file, 'debug');
    old('info', 'OLD-1');
    const next = createLogger(file, 'debug');
    next('info', 'NEW-1');
    old('info', 'OLD-2');
    next('info', 'NEW-2');
    assert.deepEqual(
      readFileSync(file, 'utf8').split('\n').map((l) => l.replace(/^.*\] /, '')),
      ['cut', 'OLD-1', 'NEW-1', 'OLD-2', 'NEW-2', ''],
    );
  }));

test('a log that ends in a newline, or is empty, gets no extra one', () =>
  inTempDir((dir) => {
    for (const [name, before] of [['whole.log', 'a line\n'], ['empty.log', '']] as const) {
      const file = join(dir, name);
      writeFileSync(file, before);
      createLogger(file, 'debug')('info', 'NEXT');
      assert.match(readFileSync(file, 'utf8').slice(before.length), /^\d{4}-\S+Z \[info\] NEXT\n$/, name);
    }
  }));

test('a real backend: an error the browser reports is in problems.log, its info line is not', async () => {
  const server = await startTestServer();
  try {
    const res = await postClientLog(server, {
      entries: [
        { level: 'info', message: 'CLIENT-INFO' },
        { level: 'error', message: 'CLIENT-ERROR' },
      ],
    });
    assert.equal(res.status, 204, res.body);
    await waitForLog(server, 'CLIENT-ERROR');
    const problems = readFileSync(join(server.dataDir, PROBLEMS_LOG), 'utf8');
    assert.match(problems, / \[error\] \[client\] .*CLIENT-ERROR/);
    assert.ok(!problems.includes('CLIENT-INFO'));
    assert.ok(!/ \[(?:info|debug)\] /.test(problems), problems);
  } finally {
    await server.stop();
  }
});

test('no request without the token puts a line in problems.log, whatever it asks and however often', async () => {
  const server = await startTestServer();
  try {
    // What `fetch('http://127.0.0.1:<port>/…', { mode: 'no-cors' })` in any web
    // page sends: no Origin, no token, a path of the caller's choice.
    const malformed = await rawRequest(server.port, { path: '/PLANTED%zz' });
    assert.deepEqual([malformed.status, JSON.parse(malformed.body)], [400, { error: 'bad request' }]);
    assert.equal((await rawRequest(server.port, { path: '//[' })).status, 400, 'a target no URL can be made of');
    assert.equal((await rawRequest(server.port, { path: '/api/PLANTED%zz' })).status, 401);
    assert.equal((await rawRequest(server.port, { path: '/PLANTED', headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await rawRequest(server.port, { path: '/PLANTED', headers: { host: 'evil.example' } })).status, 403);
    assert.match(await wsExpectRejected(`ws://127.0.0.1:${server.port}/ws/sessions/PLANTED%zz`), /401/);
    // Past the budget: the limiter's own line is one the caller caused too.
    for (let i = 0; i < REFUSAL_LOG_MAX_PER_MINUTE; i += 1) await rawRequest(server.port, { path: '/PLANTED%zz' });
    const log = await waitForLog(server, 'suppressed refused request log lines');
    assert.match(log, / \[info\] \[http\] GET \/PLANTED%zz -> 400 /, 'server.log still records them');
    assert.ok(!log.includes('request GET /PLANTED%zz failed'), 'a malformed escape is a refusal, not a failure of ours');
    assert.match(log, / \[info\] request GET \? failed \(TypeError\)/, 'the one that threw, too');
    assert.match(log, / \[info\] \[log\] suppressed refused request log lines/);

    // The same throw WITH the token is a failure worth finding.
    const authed = await rawRequest(server.port, {
      method: 'DELETE',
      path: '/api/sessions/x%zz',
      headers: { 'x-auth-token': server.token },
    });
    assert.equal(authed.status, 400);
    await waitForLog(server, 'failed (URIError)');
    const problems = readFileSync(join(server.dataDir, PROBLEMS_LOG), 'utf8')
      .split('\n')
      .filter((l) => l !== '' && !l.includes(' [claude] ')); // This machine's Claude Code version.
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0] as string, / \[error\] request DELETE \/api\/sessions\/x%zz failed \(URIError\)/);
  } finally {
    await server.stop();
  }
});

test('a real pty-host that crashes writes the reason to its own log AND to problems.log', async () => {
  const dir = makeTempDirSync('ai-sm-problems-host-');
  try {
    const wrapper = join(dir, 'throwing-host.ts');
    writeFileSync(
      wrapper,
      `process.on('SIGUSR2', () => setImmediate(() => { throw new Error('host boom'); }));\n` +
        `await import(${JSON.stringify(HOST_ENTRY)});\n`,
    );
    const h = spawnHost(await makeHostDir(), STAY_ENV, wrapper);
    await hostReady(h);
    process.kill(h.pid, 'SIGUSR2');
    await h.exited;
    assert.match(hostLog(h.dataDir), / \[error\] uncaught exception, shutting down: .*host boom/);
    const problems = readFileSync(join(h.dataDir, PROBLEMS_LOG), 'utf8');
    assert.match(problems, / \[error\] \[pty-host\.log\] uncaught exception, shutting down: .*host boom/);
    assert.ok(!problems.includes('listening on'), 'its info lines stay in pty-host.log');
  } finally {
    await removeTempDir(dir);
  }
});
