/**
 * server/agents.ts and its pieces — a directory on the way to a transcript
 * replaced by a symlink out of the projects root WHILE a poll runs
 * (memory/BACKLOG.md § From the terminal check of 2026-12-22): nothing the
 * outside tree says ever reaches a report, for the session's own transcript,
 * the agent metas, the agent transcripts and the workflow run directories.
 *
 * How: the window is forced, not hoped for. A poll is synchronous, so a
 * passing test proves nothing about a gap between two of its file calls. Every
 * `node:fs` call the watcher makes is wrapped (tests/README.md § Mocks: a
 * moment the machine cannot be asked to hit), and the swap is done right
 * before the n-th call of a poll — for EVERY n, for every directory level,
 * over a fresh tree each time. The poll itself is driven by a mocked
 * setInterval, so nothing here waits.
 *
 * Why it matters: the paths come from a file any local process can write, and
 * what the watcher reads is broadcast to every attached browser.
 *
 * The same hook covers one honest race: Claude Code creating the transcript's
 * folder while a poll looks for it, which must not blink the turn out.
 *
 * NOT claimed here: a symlink planted between polls or at a file's own name,
 * and the once-only refusal logs — tests/server/agents-turn.test.ts,
 * agents-watcher-polling.test.ts and agents-launch-watcher.test.ts.
 */
import { after, before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { AgentsWatcher, type AgentsReport } from '../../server/agents.ts';
import { makeTempDirSync } from '../helpers/helpers.ts';
import { NOW_S, REAL, STALE_MS, UUID, agoIso, assistantLine, toolId, userLine, workflowLaunch } from '../helpers/agents-fixture.ts';

const RUN = 'wf_998cfcac-d41';
const POLL_MS = 1_000;
const NOW_MS = NOW_S * 1_000;

/** Every synchronous call a poll reaches the file system with. */
const FS_CALLS = [
  'openSync',
  'fstatSync',
  'statSync',
  'lstatSync',
  'readSync',
  'readdirSync',
  'opendirSync',
  'readlinkSync',
  'realpathSync',
] as const;

/** Called before every wrapped call; set only while a poll under test runs. */
let onFsCall: (() => void) | undefined;

before(() => {
  for (const name of FS_CALLS) {
    const real = fs[name] as (...args: unknown[]) => unknown;
    mock.method(fs, name, (...args: unknown[]): unknown => {
      onFsCall?.();
      return real(...args);
    });
  }
  syncBuiltinESMExports();
});

after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
});

/**
 * A `<uuid>.jsonl` with its subagents and one workflow run under `slug`. The
 * inside tree is over ('waiting', its launch and its run directory stale); the
 * outside one says the opposite everywhere: a running turn, an agent of
 * another name with tokens, a run directory with a fresh file.
 */
function plantTree(slug: string, side: 'inside' | 'outside'): void {
  const sub = join(slug, UUID, 'subagents');
  const run = join(sub, 'workflows', RUN);
  fs.mkdirSync(run, { recursive: true });
  const launch = workflowLaunch(agoIso(NOW_MS, STALE_MS + 60_000), toolId(1), RUN);
  const main = side === 'inside' ? [...launch, REAL.endTurn] : [REAL.prompt];
  fs.writeFileSync(join(slug, `${UUID}.jsonl`), main.map((l) => `${l}\n`).join(''));
  fs.writeFileSync(join(sub, 'agent-ab.meta.json'), JSON.stringify({ agentType: side, description: side }));
  const tokens = side === 'inside' ? 1 : 999;
  const lines = [userLine('2026-09-16T10:00:00.000Z'), assistantLine('2026-09-16T10:01:00.000Z', 'm1', { output_tokens: tokens })];
  fs.writeFileSync(join(sub, 'agent-ab.jsonl'), lines.map((l) => `${l}\n`).join(''));
  const runFile = join(run, 'agent-cd.jsonl');
  fs.writeFileSync(runFile, 'x');
  if (side === 'inside') fs.utimesSync(runFile, NOW_S - 3_600, NOW_S - 3_600);
}

type OnTree = (base: string, slug: string) => void;

/**
 * A watcher over `<base>/projects` that polls `before` times undisturbed, then
 * once with `act` run right before that poll's file call number `n`, then
 * twice more. `plant` lays the tree out. Returns every report, and how many
 * file calls the disturbed poll made.
 */
function pollWith(plant: OnTree, act: OnTree, n: number, before = 0): { reports: AgentsReport[]; calls: number } {
  const base = fs.realpathSync(makeTempDirSync('ai-sm-swap-'));
  const root = join(base, 'projects');
  const slug = join(root, '-slug');
  mock.timers.enable({ apis: ['setInterval'] });
  const watcher = new AgentsWatcher(() => {}, { projectsRoot: root, pollMs: POLL_MS, now: () => NOW_MS });
  try {
    fs.mkdirSync(root);
    plant(base, slug);
    const reports: AgentsReport[] = [];
    watcher.start((_id, report) => reports.push(report));
    watcher.track('sess-1', join(slug, UUID, 'subagents'));
    for (let i = 0; i < before; i++) mock.timers.tick(POLL_MS);
    let calls = 0;
    const hook = (): void => {
      if (++calls !== n) return;
      onFsCall = undefined; // The act's own calls are not the poll's.
      act(base, slug);
      onFsCall = hook;
    };
    onFsCall = hook;
    mock.timers.tick(POLL_MS);
    onFsCall = undefined;
    mock.timers.tick(POLL_MS * 2);
    return { reports, calls };
  } finally {
    onFsCall = undefined;
    watcher.stop();
    mock.timers.reset();
    fs.rmSync(base, { recursive: true, force: true });
  }
}

/** pollWith on the inside tree, with `level` of it swapped for a symlink to its outside twin. */
function pollWithSwap(level: string, n: number): { reports: AgentsReport[]; calls: number } {
  return pollWith(
    (base, slug) => {
      plantTree(slug, 'inside');
      plantTree(join(base, 'outside'), 'outside');
    },
    (base, slug) => {
      fs.renameSync(join(slug, level), join(base, 'moved-away'));
      fs.symlinkSync(join(base, 'outside', level), join(slug, level));
    },
    n,
  );
}

for (const [level, what] of [
  ['.', "the transcript's folder"],
  [UUID, 'the session folder'],
  [join(UUID, 'subagents'), 'the subagents folder'],
  [join(UUID, 'subagents', 'workflows'), 'the workflows folder'],
  [join(UUID, 'subagents', 'workflows', RUN), "the run's folder"],
] as const) {
  test(`watcher: ${what} swapped for a symlink out of the root before ANY file call of a poll is never read through`, () => {
    const untouched = pollWithSwap(level, 0);
    assert.equal(untouched.reports.length, 1, 'the control: no swap, one report');
    assert.equal(untouched.reports[0]?.turn, 'waiting');
    assert.equal(untouched.reports[0]?.agents[0]?.name, 'inside');
    assert.equal(untouched.reports[0]?.agents[0]?.tokens, 1);
    assert.ok(untouched.calls > 10, `the wrap sees the poll's calls; saw ${untouched.calls}`);

    for (let n = 1; n <= untouched.calls; n++) {
      const { reports } = pollWithSwap(level, n);
      const where = `${what} swapped before call ${n}: ${JSON.stringify(reports)}`;
      for (const report of reports) {
        assert.notEqual(report.turn, 'working', where);
        for (const agent of report.agents) {
          assert.notEqual(agent.name, 'outside', where);
          assert.notEqual(agent.tokens, 999, where);
        }
      }
    }
  });
}

test("watcher: the transcript's folder created during a poll never blinks the turn out — it sits at its first prompt before and after", () => {
  const create: OnTree = (_base, slug) => {
    fs.mkdirSync(join(slug, UUID, 'subagents'), { recursive: true });
  };
  const { calls } = pollWith(() => {}, create, 0, 1);
  assert.ok(calls > 2, `the wrap sees the poll's calls; saw ${calls}`);
  for (let n = 1; n <= calls; n++) {
    const { reports } = pollWith(() => {}, create, n, 1);
    assert.deepEqual(reports.map((r) => r.turn), ['waiting'], `created before call ${n}`);
  }
});
