/**
 * The record of a running installer — server/claude-install.ts
 * `readRunningInstall`, `writeInstallRecord`, `adoptedInstallEnded` (Quality
 * Q18, `.claude/plans/quality/PLAN-Q18.md`): how a new backend tells an
 * installer the previous one left running from any other process.
 *
 * How: in-process, against real `sleep` children, because the identity is read
 * from /proc. Every child is the test's own and is killed by its pid.
 *
 * Why it matters: past its timeout an adopted installer is killed as a whole
 * process GROUP by a pid read from a file. A record that is believed after the
 * pid was reused kills something of the user's; a pid of 1 would mean every
 * process there is.
 *
 * NOT claimed: the takeover by a real second backend
 * (tests/server/claude-update-route.test.ts).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adoptedInstallEnded, readRunningInstall, writeInstallRecord } from '../../server/claude-install.ts';
import { makeTempDir, removeTempDir, waitUntil } from '../helpers/helpers.ts';
import { isRunning } from '../helpers/claude-update-fixture.ts';

const children: ChildProcess[] = [];
const noLog = (): void => undefined;
let root: string;
let file: string;

before(async () => {
  root = await makeTempDir('ai-sm-claude-install-');
  file = join(root, 'claude-install.json');
});

after(async () => {
  for (const child of children) child.kill('SIGKILL');
  if (root !== undefined) await removeTempDir(root);
});

/** A process group of the test's own, as the installer is one. */
function sleeper(): number {
  const child = spawn('sleep', ['300'], { stdio: 'ignore', detached: true });
  children.push(child);
  assert.ok(child.pid !== undefined);
  return child.pid;
}

test('a recorded installer that still runs is found again, from a 0600 file', () => {
  const pid = sleeper();
  writeInstallRecord(file, pid, '2.1.356', noLog);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const found = readRunningInstall(file);
  assert.equal(found?.pid, pid);
  assert.equal(found?.latest, '2.1.356');
  assert.equal(found === null ? 'none' : adoptedInstallEnded(found, 59_999, 60_000), 'no');
  assert.equal(isRunning(pid), true);
});

test('one that has ended is not running: no install, and the record is removed', async () => {
  const pid = sleeper();
  writeInstallRecord(file, pid, '2.1.356', noLog);
  const found = readRunningInstall(file);
  process.kill(pid, 'SIGKILL');
  await waitUntil(() => (isRunning(pid) ? undefined : true), 'the child to end');
  assert.equal(found === null ? 'none' : adoptedInstallEnded(found, 0, 60_000), 'ended');
  assert.equal(readRunningInstall(file), null);
  assert.equal(existsSync(file), false);
});

test('another process that got the pid is neither adopted nor killed', () => {
  const pid = sleeper();
  writeInstallRecord(file, pid, '2.1.356', noLog);
  const record = readRunningInstall(file);
  assert.ok(record !== null);
  const other = { ...record, identity: record.identity.replace(/\d+$/, (n) => String(Number(n) + 1)) };
  assert.equal(adoptedInstallEnded(other, 2, 1), 'ended', 'far past its time, but not the process we started');
  writeFileSync(file, JSON.stringify(other));
  assert.equal(readRunningInstall(file), null);
  assert.equal(existsSync(file), false);
  assert.equal(isRunning(pid), true, 'left alone');
});

test('an adopted installer past its time is ended with its whole group', async () => {
  const child = spawn('sh', ['-c', `sleep 300 & echo $! > ${join(root, 'grandchild')}; wait`], {
    stdio: 'ignore',
    detached: true,
  });
  children.push(child);
  const pid = child.pid as number;
  const grandchild = Number(
    await waitUntil(() => {
      const text = existsSync(join(root, 'grandchild')) ? readFileSync(join(root, 'grandchild'), 'utf8').trim() : '';
      return text === '' ? undefined : text;
    }, 'the grandchild'),
  );
  writeInstallRecord(file, pid, '2.1.356', noLog);
  const record = readRunningInstall(file);
  assert.ok(record !== null);
  assert.equal(adoptedInstallEnded(record, 1_000, 1_000), 'timed-out');
  for (const gone of [pid, grandchild]) {
    await waitUntil(() => (isRunning(gone) ? undefined : true), `${gone} to be gone`);
  }
});

test('a record that is not one of ours is dropped: pids that would hit everything, a version that is none, garbage', () => {
  const pid = sleeper();
  writeInstallRecord(file, pid, '2.1.356', noLog);
  const good = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  const bad: [string, string][] = [
    ...[1, 0, -1, -pid, 1.5, '12', null].map((v): [string, string] => [`pid ${v}`, JSON.stringify({ ...good, pid: v })]),
    ['a version that is none', JSON.stringify({ ...good, latest: 'latest; rm -rf' })],
    ['no identity', JSON.stringify({ ...good, identity: 7 })],
    ['not an object', '[]'],
    ['not JSON', '{'],
    ['too long', JSON.stringify({ ...good, pad: 'x'.repeat(2_000) })],
  ];
  for (const [what, text] of bad) {
    writeFileSync(file, text);
    assert.equal(readRunningInstall(file), null, what);
    assert.equal(existsSync(file), false, `${what}: removed`);
  }
  assert.equal(readRunningInstall(file), null, 'no file at all is the normal case');
  assert.equal(isRunning(pid), true);
});
