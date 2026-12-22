/**
 * `server/buildinfo.ts` dependenciesInStep, the CONTENT half: a
 * package-lock.json newer than npm's stamp is only `dependencies changed` when
 * it names other packages than npm installed.
 *
 * How: in-process calls on temp fixtures holding a lockfile pair; the lockfile
 * is always the newer of the two, so every answer comes from the comparison.
 *
 * Why it matters: this answer REFUSES a restart. A branch switch rewrites the
 * file with the same contents, and the refusal then asked for an install that
 * would change nothing (2026-12-22). The other way round, starting on packages
 * the lockfile does not describe can end in a backend that does not boot.
 *
 * NOT claimed here: the timestamp half and its place in the update check —
 * `tests/server/buildinfo-update-check.test.ts`; that the packages on disk are
 * what npm's record says.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dependenciesInStep } from '../../server/buildinfo.ts';
import { withFixture } from '../helpers/buildinfo-fixture.ts';

type Packages = Record<string, Record<string, unknown>>;

const WS = { version: '8.23.4', resolved: 'https://registry.npmjs.org/ws/-/ws-8.23.4.tgz', integrity: 'sha512-AAAA' };
const VITE = { version: '8.4.5', resolved: 'https://registry.npmjs.org/vite/-/vite-8.4.5.tgz', integrity: 'sha512-BBBB', dev: true };
const PACKAGES: Packages = { 'node_modules/ws': WS, 'node_modules/vite': VITE };
/** The lockfile's own entry for the project, which npm's record never has. */
const PROJECT = { '': { name: 'app', dependencies: { ws: '^8.23.4' } } };
/** A system this test does not run on, whatever it runs on. */
const OTHER_OS = process.platform === 'win32' ? 'linux' : 'win32';

/** Write npm's record, then a package-lock.json one minute newer. */
function lockPair(root: string, locked: Packages | string, installed: Packages | string): string {
  const text = (value: Packages | string): string =>
    typeof value === 'string' ? value : JSON.stringify({ lockfileVersion: 3, packages: value });
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  const record = join(root, 'node_modules', '.package-lock.json');
  const lock = join(root, 'package-lock.json');
  writeFileSync(record, text(installed));
  writeFileSync(lock, text(locked));
  const then = Date.UTC(2026, 8, 6) / 1_000;
  utimesSync(record, then, then);
  utimesSync(lock, then + 60, then + 60);
  return lock;
}

test('dependenciesInStep: a newer lockfile that names exactly what npm installed is in step — the branch switch', async () => {
  await withFixture((root) => {
    lockPair(root, { ...PROJECT, ...PACKAGES }, PACKAGES);
    assert.equal(dependenciesInStep(root), true);
    // Another order and another flag are not another package.
    lockPair(root, { 'node_modules/vite': { ...VITE, dev: undefined, license: 'MIT' }, 'node_modules/ws': WS, ...PROJECT }, PACKAGES);
    assert.equal(dependenciesInStep(root), true);
  });
});

test('dependenciesInStep: a newer lockfile that differs in ANY package is out of step', async () => {
  const cases: [string, Packages, Packages][] = [
    ['another version', { ...PACKAGES, 'node_modules/ws': { ...WS, version: '8.24.0' } }, PACKAGES],
    ['another source', { ...PACKAGES, 'node_modules/ws': { ...WS, resolved: 'git+ssh://git@example.com/ws.git' } }, PACKAGES],
    ['another content hash', { ...PACKAGES, 'node_modules/ws': { ...WS, integrity: 'sha512-CCCC' } }, PACKAGES],
    ['a package that is not installed', { ...PACKAGES, 'node_modules/new': WS }, PACKAGES],
    ['an installed package the lockfile dropped', PACKAGES, { ...PACKAGES, 'node_modules/vite/node_modules/ws': WS }],
  ];
  for (const [what, locked, installed] of cases) {
    await withFixture((root) => {
      lockPair(root, { ...PROJECT, ...locked }, installed);
      assert.equal(dependenciesInStep(root), false, what);
    });
  }
});

test('dependenciesInStep: a package npm skips on this system may be missing — only when it is optional AND for another one', async () => {
  const cases: [string, Record<string, unknown>, boolean][] = [
    ['optional, another os', { ...WS, optional: true, os: [OTHER_OS] }, true],
    ['optional, another cpu', { ...WS, optional: true, cpu: ['wasm32'] }, true],
    ['optional, every os but this one', { ...WS, optional: true, os: [`!${process.platform}`] }, true],
    ['optional, this os and cpu', { ...WS, optional: true, os: [process.platform], cpu: [process.arch] }, false],
    ['optional, every os but another one', { ...WS, optional: true, os: [`!${OTHER_OS}`] }, false],
    ['optional, no system named', { ...WS, optional: true }, false],
    ['another os, but not optional', { ...WS, os: [OTHER_OS] }, false],
  ];
  for (const [what, entry, inStep] of cases) {
    await withFixture((root) => {
      lockPair(root, { ...PROJECT, ...PACKAGES, 'node_modules/native': entry }, PACKAGES);
      assert.equal(dependenciesInStep(root), inStep, what);
    });
  }
});

test('dependenciesInStep: a newer lockfile that cannot be read as one is out of step, as before', async () => {
  const good = { ...PROJECT, ...PACKAGES };
  for (const [what, locked, installed] of [
    ['a lockfile that is no JSON', '<<<<<<< HEAD', PACKAGES],
    ['a lockfile with no packages (npm 6)', '{"lockfileVersion":1,"dependencies":{}}', PACKAGES],
    ['packages that is a list', '{"packages":[]}', PACKAGES],
    ['a package entry that is no object', '{"packages":{"node_modules/ws":1}}', '{"packages":{"node_modules/ws":1}}'],
    ['a record of the install that is no JSON', good, 'x'],
    ['a lockfile past the size cap', JSON.stringify({ packages: good, pad: 'x'.repeat(4 * 1024 * 1024) }), PACKAGES],
  ] as [string, Packages | string, Packages | string][]) {
    await withFixture((root) => {
      lockPair(root, locked, installed);
      assert.equal(dependenciesInStep(root), false, what);
    });
  }
  await withFixture((root) => {
    // A FIFO: opening it for reading would block this process for good.
    const lock = lockPair(root, good, PACKAGES);
    rmSync(lock);
    execFileSync('mkfifo', [lock]);
    assert.equal(dependenciesInStep(root), false, 'a FIFO');
    rmSync(lock);
    writeFileSync(join(root, 'elsewhere.json'), JSON.stringify({ packages: good }));
    symlinkSync(join(root, 'elsewhere.json'), lock);
    assert.equal(dependenciesInStep(root), false, 'a symlink');
  });
});
