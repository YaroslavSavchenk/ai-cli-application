/**
 * Remote Control on a launch and on a resume — Nocturne D10
 * (.claude/plans/nocturne/PLAN-D10.md § Rules): what POST /api/sessions
 * takes, and the argv of POST /api/history/:id/resume and
 * POST /api/previous-exit/resume with the setting on, off and malformed.
 *
 * How: one real server child over a seeded history.json, with the `claude`
 * double of `tests/helpers/history-fixture.ts` on its PATH. The history route
 * is checked on the argv the double RECEIVED; the previous-exit route starts
 * several sessions back to back, which the double's file numbering cannot
 * tell apart, so there the server's own `spawned:` line is read (the first
 * test pins that the two agree).
 *
 * Why it matters: the flag's name is optional, so a word behind it is silently
 * read as the name; and an on that outlives the setting being switched off (or
 * an off that does not outlive a resume) puts a conversation on Anthropic's
 * servers against the user's choice.
 *
 * NOT claimed here: the decision tables (`history-argv.test.ts`), the store
 * (`history-store.test.ts`), what Claude Code does with the flag, the dialog.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { HistoryEntry, PreviousExitResumeResponse, SessionInfo } from '../../shared/protocol.ts';
import { api, createSession, presenceUrl, startTestServer, waitForLog, WsClient } from '../helpers/helpers.ts';
import { fixture, historyOnDisk, shimArgv, type Fixture } from '../helpers/history-fixture.ts';

const uuid = (n: number): string => `11111111-2222-4333-8444-${String(n).padStart(12, '0')}`;
/** Ended before this boot: the history route's own entries. */
const PLAIN = uuid(1);
const OFF = uuid(2);
const HAND_ON = uuid(6);
const FLAGGED = uuid(3);
const NAMED = uuid(4);
const UNPINNED = 'claude-unpinned';
const SHELL = 'shell';
/** Live when the previous run died: what the previous-exit route takes. */
const CUT_PLAIN = uuid(11);
const CUT_OFF = uuid(12);
const CUT_HAND_ON = uuid(14);
const CUT_FLAGGED = uuid(13);
const CUT_SHELL = 'cut-shell';

const DIMS = { cols: 80, rows: 24 };
const ON = { behaviour: { remoteControl: true } };
const SETTING_OFF = { behaviour: { remoteControl: false } };

let f: Fixture;

before(async () => {
  const at = '2026-12-01T10:00:00.000Z';
  f = await fixture((cwd) => {
    const entry = (id: string, args: string[], over: Record<string, unknown> = {}): Record<string, unknown> => ({
      id, conversation: true, sessionId: id, cwd, command: 'claude', args, title: 'work',
      createdAt: at, lastUsedAt: at, ended: { at, reason: 'shutdown' }, ...over,
    });
    const shell = { conversation: false, command: 'bash' };
    return [
      entry(PLAIN, ['--model', 'opus']),
      entry(OFF, ['--model', 'opus'], { remoteControl: false }),
      entry(FLAGGED, ['--model', 'opus', '--remote-control']),
      entry(NAMED, ['--remote-control', 'box', '--model', 'opus']),
      entry(HAND_ON, [], { remoteControl: true }),
      entry(UNPINNED, ['--model', 'opus'], { conversation: false }),
      entry(SHELL, ['-c', 'sleep 300'], shell),
      entry(CUT_PLAIN, ['--model', 'opus'], { ended: null }),
      entry(CUT_OFF, [], { ended: null, remoteControl: false }),
      entry(CUT_HAND_ON, [], { ended: null, remoteControl: true }),
      entry(CUT_FLAGGED, ['--remote-control'], { ended: null }),
      entry(CUT_SHELL, ['-c', 'sleep 300'], { ...shell, ended: null }),
    ];
  });
});

after(async () => {
  // cleanup() knows only the fixture's own child; the last test replaces it.
  await f?.server.stop();
  await f?.cleanup();
});

async function setPrefs(bag: unknown): Promise<void> {
  const res = await api(f.server, 'PUT', '/api/prefs', bag);
  assert.equal(res.status, 200, JSON.stringify(res.body));
}

/** The argv the server says it spawned this session with. */
async function loggedArgv(info: SessionInfo): Promise<string[]> {
  const start = `session ${info.id} spawned: ${info.command} `;
  const line = (await waitForLog(f.server, start)).split(start)[1]?.split('\n')[0] ?? '';
  return JSON.parse(line.slice(0, line.lastIndexOf(' in '))) as string[];
}

/** The two tokens every claude session gets from the status line. */
const settings = (info: SessionInfo): string[] => [
  '--settings',
  join(f.server.dataDir, 'session-settings', `${info.id}.json`),
];

async function entryOf(id: string): Promise<HistoryEntry> {
  const entry = (await historyOnDisk(f.server)).find((e) => e.id === id);
  assert.ok(entry !== undefined, `history entry ${id}`);
  return entry;
}

async function end(info: SessionInfo): Promise<void> {
  assert.equal((await api(f.server, 'DELETE', `/api/sessions/${info.id}`)).status, 200);
}

/**
 * The next launch of the double: `run` it, and answer the session with the argv
 * the double got. Counts files, so no test using it comes after one that starts
 * a claude session without waiting for its file (those stand last, and read the log).
 */
async function received(run: () => Promise<SessionInfo>): Promise<{ info: SessionInfo; argv: string[] }> {
  const n = (await readdir(f.shimOut)).filter((name) => /^argv-\d+$/.test(name)).length + 1;
  const info = await run();
  return { info, argv: await shimArgv(f.shimOut, n) };
}

/** POST /api/sessions for claude in the work folder. */
const create = (over: { args?: string[]; remoteControl?: boolean }): Promise<SessionInfo> =>
  createSession(f.server, { command: 'claude', args: [], cwd: f.workDir, ...DIMS, ...over });

async function resume(id: string): Promise<SessionInfo> {
  const res = await api(f.server, 'POST', `/api/history/${id}/resume`, DIMS);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body as SessionInfo;
}

test('history resume with the setting on: the flag is the last token of the PTY argv, and in neither info.args nor the entry', async () => {
  await setPrefs(ON);
  const { info, argv } = await received(() => resume(PLAIN));
  assert.deepEqual(argv, ['--model', 'opus', '--resume', PLAIN, ...settings(info), '--remote-control']);
  assert.deepEqual(await loggedArgv(info), argv, 'the log names what the child got');
  assert.deepEqual(info.args, ['--model', 'opus', '--resume', PLAIN]);
  const entry = await entryOf(PLAIN);
  assert.deepEqual(entry.args, ['--model', 'opus']);
  assert.equal('remoteControl' in entry, false, 'the setting is not a choice for this session');
  await end(info);

  const unpinned = await received(() => resume(UNPINNED));
  assert.deepEqual(unpinned.argv, ['--model', 'opus', '--continue', ...settings(unpinned.info), '--remote-control']);
  await end(unpinned.info);
});

test('history resume with the setting off, absent or malformed adds nothing, also after a resume that added it', async () => {
  await setPrefs(ON);
  await end((await received(() => resume(PLAIN))).info);
  for (const bag of [
    {},
    { behaviour: { remoteControl: false } },
    { behaviour: { remoteControl: 'true' } },
    { behaviour: [true] },
    { behaviour: null },
  ]) {
    await setPrefs(bag);
    const { info, argv } = await received(() => resume(PLAIN));
    assert.deepEqual(argv, ['--model', 'opus', '--resume', PLAIN, ...settings(info)], JSON.stringify(bag));
    await end(info);
  }
});

test('a session switched off by the user stays off through every resume while the setting is on', async () => {
  await setPrefs(ON);
  for (const round of [1, 2]) {
    const { info, argv } = await received(() => resume(OFF));
    assert.deepEqual(argv, ['--model', 'opus', '--resume', OFF, ...settings(info)], `resume ${round}`);
    assert.equal((await entryOf(OFF)).remoteControl, false, `resume ${round} keeps the choice`);
    await end(info);
  }
});

test('a session switched on by the user stays on through every resume while the setting is off', async () => {
  await setPrefs(SETTING_OFF);
  for (const round of [1, 2]) {
    const { info, argv } = await received(() => resume(HAND_ON));
    assert.deepEqual(argv, ['--resume', HAND_ON, ...settings(info), '--remote-control'], `resume ${round}`);
    assert.deepEqual(info.args, ['--resume', HAND_ON]);
    const entry = await entryOf(HAND_ON);
    assert.deepEqual([entry.args, entry.remoteControl], [[], true], `resume ${round} keeps the choice`);
    await end(info);
  }
});

test('a resume leaves a choice that equals the setting as it was: it is not recomputed', async () => {
  for (const [bag, id, kept] of [[ON, HAND_ON, true], [SETTING_OFF, OFF, false]] as const) {
    await setPrefs(bag);
    await end((await received(() => resume(id))).info);
    assert.equal((await entryOf(id)).remoteControl, kept);
  }
});

test('started with the switch as the setting had it (on), then the setting goes off: a history resume has no flag', async () => {
  await setPrefs(ON);
  const started = await received(() => create({ remoteControl: true }));
  const { id } = started.info;
  assert.deepEqual(started.argv, [...settings(started.info), '--session-id', id, '--remote-control']);
  assert.deepEqual(started.info.args, []);
  const entry = await entryOf(id);
  assert.deepEqual([entry.args, 'remoteControl' in entry], [[], false], 'nothing saved: it only followed the setting');
  await end(started.info);
  await setPrefs(SETTING_OFF);
  const { info, argv } = await received(() => resume(id));
  assert.deepEqual(argv, ['--resume', id, ...settings(info)]);
  await end(info);
});

test('a flag in the entry\'s own args stays there once, whatever the setting says', async () => {
  for (const bag of [ON, {}]) {
    await setPrefs(bag);
    const bare = await received(() => resume(FLAGGED));
    assert.deepEqual(bare.argv, ['--model', 'opus', '--remote-control', '--resume', FLAGGED, ...settings(bare.info)]);
    assert.deepEqual((await entryOf(FLAGGED)).args, ['--model', 'opus', '--remote-control']);
    await end(bare.info);
    const named = await received(() => resume(NAMED));
    assert.deepEqual(named.argv, ['--remote-control', 'box', '--model', 'opus', '--resume', NAMED, ...settings(named.info)]);
    await end(named.info);
  }
});

test('a resumed command that is not claude is never touched', async () => {
  await setPrefs(ON);
  const info = await resume(SHELL);
  assert.deepEqual(await loggedArgv(info), ['-c', 'sleep 300']);
  assert.deepEqual(info.args, ['-c', 'sleep 300']);
  await end(info);
});

test('previous-exit resume follows the same rules for every session it brings back', async () => {
  await setPrefs(ON);
  const res = await api(f.server, 'POST', '/api/previous-exit/resume');
  assert.equal(res.status, 200);
  const { resumed, failed } = res.body as PreviousExitResumeResponse;
  assert.deepEqual(failed, []);
  const byId = new Map(resumed.map((r) => [r.historyId, r.session]));
  assert.deepEqual([...byId.keys()].sort(), [CUT_PLAIN, CUT_OFF, CUT_HAND_ON, CUT_FLAGGED, CUT_SHELL].sort());
  const of = (id: string): SessionInfo => byId.get(id) as SessionInfo;

  const plain = of(CUT_PLAIN);
  assert.deepEqual(await loggedArgv(plain), ['--model', 'opus', '--resume', CUT_PLAIN, ...settings(plain), '--remote-control']);
  assert.deepEqual(plain.args, ['--model', 'opus', '--resume', CUT_PLAIN]);
  assert.deepEqual((await entryOf(CUT_PLAIN)).args, ['--model', 'opus']);
  assert.equal('remoteControl' in (await entryOf(CUT_PLAIN)), false);

  const off = of(CUT_OFF);
  assert.deepEqual(await loggedArgv(off), ['--resume', CUT_OFF, ...settings(off)]);
  assert.equal((await entryOf(CUT_OFF)).remoteControl, false);

  const handOn = of(CUT_HAND_ON);
  assert.deepEqual(await loggedArgv(handOn), ['--resume', CUT_HAND_ON, ...settings(handOn), '--remote-control']);
  assert.equal((await entryOf(CUT_HAND_ON)).remoteControl, true);

  const flagged = of(CUT_FLAGGED);
  assert.deepEqual(await loggedArgv(flagged), ['--remote-control', '--resume', CUT_FLAGGED, ...settings(flagged)]);
  assert.deepEqual(await loggedArgv(of(CUT_SHELL)), ['-c', 'sleep 300']);

  for (const session of byId.values()) await end(session);
});

test('POST /api/sessions starts claude exactly as asked, and keeps the choice only when it differs from the setting', async () => {
  for (const [bag, remoteControl, kept] of [
    [ON, true, undefined],
    [ON, false, false],
    [ON, undefined, undefined],
    [SETTING_OFF, true, true],
    [SETTING_OFF, false, undefined],
    [{ behaviour: { remoteControl: 'true' } }, true, true],
  ] as const) {
    const row = `setting ${JSON.stringify(bag)}, asked ${remoteControl}`;
    await setPrefs(bag);
    const info = await create(remoteControl === undefined ? {} : { remoteControl });
    const flag = remoteControl === true ? ['--remote-control'] : [];
    assert.deepEqual(await loggedArgv(info), [...settings(info), '--session-id', info.id, ...flag], row);
    assert.deepEqual(info.args, [], row);
    const entry = await entryOf(info.id);
    assert.deepEqual([entry.args, 'remoteControl' in entry, entry.remoteControl], [[], kept !== undefined, kept], row);
    await end(info);
  }
});

test('POST /api/sessions never adds a second flag to typed args, and does nothing for another command', async () => {
  await setPrefs(SETTING_OFF);
  for (const args of [['--remote-control', 'box'], ['--remote-control=box'], ['--rc']]) {
    const info = await create({ args, remoteControl: true });
    assert.deepEqual(await loggedArgv(info), [...args, ...settings(info), '--session-id', info.id]);
    await end(info);
  }
  const shell = await createSession(f.server, {
    command: 'bash', args: ['-c', 'sleep 300'], cwd: f.workDir, ...DIMS, remoteControl: true,
  });
  assert.deepEqual(await loggedArgv(shell), ['-c', 'sleep 300']);
  assert.equal('remoteControl' in (await entryOf(shell.id)), false);
  await end(shell);
});

test('a New session launch that resumes a conversation: repeating its choice keeps it, following the setting clears it', async () => {
  await setPrefs(ON);
  const first = await create({ remoteControl: false });
  const A = first.id;
  await end(first);
  for (const [bag, remoteControl, kept] of [
    [SETTING_OFF, false, false], // equals the setting, but repeats what the entry holds
    [SETTING_OFF, true, true],
    [ON, true, true],
    [ON, false, false],
    [ON, true, undefined], // was false: a change back to the setting
    [SETTING_OFF, false, undefined],
  ] as const) {
    const row = `setting ${JSON.stringify(bag)}, asked ${remoteControl}`;
    await setPrefs(bag);
    const info = await create({ args: ['--resume', A], remoteControl });
    const flag = remoteControl ? ['--remote-control'] : [];
    assert.deepEqual(await loggedArgv(info), ['--resume', A, ...settings(info), ...flag], row);
    const entry = await entryOf(A);
    assert.deepEqual(['remoteControl' in entry, entry.remoteControl], [kept !== undefined, kept], row);
    await end(info);
  }
});

test('POST /api/sessions refuses a remoteControl that is not a boolean with a 400, and starts nothing', async () => {
  const count = async (): Promise<number> => (await historyOnDisk(f.server)).length;
  const before = await count();
  for (const remoteControl of [null, 0, 1, '', 'true', 'false', [], {}]) {
    const res = await api(f.server, 'POST', '/api/sessions', {
      command: 'claude', args: [], cwd: f.workDir, ...DIMS, remoteControl,
    });
    assert.deepEqual([res.status, res.body], [400, { error: 'remoteControl must be a boolean' }], JSON.stringify(remoteControl));
  }
  assert.equal(await count(), before, 'no session was recorded');
});

test('started with the setting on, the backend stops, the setting goes off: a previous-exit resume has the flag only where the user chose it', async () => {
  // Last in the file: it replaces the server child on the same data dir.
  await setPrefs(SETTING_OFF);
  const byHand = await create({ remoteControl: true });
  await setPrefs(ON);
  const followed = await create({ remoteControl: true });
  await setPrefs(SETTING_OFF);
  // An open window at the SIGTERM is what makes the stop one worth a notice.
  const presence = await WsClient.connect(presenceUrl(f.server));
  f.server.child.kill('SIGTERM');
  await f.server.exit;
  await presence.close();
  f.server = await startTestServer({
    dataDir: f.server.dataDir,
    env: {
      AI_SM_TEST_SHIM_OUT: f.shimOut,
      PATH: `${join(f.root, 'bin')}:${process.env['PATH'] ?? ''}`,
      CLAUDE_CONFIG_DIR: f.claudeConfigDir,
    },
  });
  const res = await api(f.server, 'POST', '/api/previous-exit/resume');
  const { resumed, failed } = res.body as PreviousExitResumeResponse;
  assert.deepEqual(failed, []);
  assert.deepEqual(resumed.map((r) => r.historyId).sort(), [byHand.id, followed.id].sort());
  for (const { historyId, session } of resumed) {
    const flag = historyId === byHand.id ? ['--remote-control'] : [];
    assert.deepEqual(await loggedArgv(session), ['--resume', historyId, ...settings(session), ...flag]);
    await end(session);
  }
});
