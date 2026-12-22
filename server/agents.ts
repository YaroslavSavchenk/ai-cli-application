/**
 * BACKGROUND AGENTS: the subagents Claude Code ran for a session, read out of
 * Claude Code's own transcripts and put into SessionInfo.agents so the browser
 * can draw the "Background agents" table under the terminal (Nocturne B7,
 * .claude/plans/nocturne/PLAN-B7.md).
 *
 * The path the data takes:
 *   1. server/statusline.mjs runs inside the FOREIGN claude process and writes
 *      the payload's `transcript_path` into the B1 snapshot (`transcript`).
 *   2. server/telemetry.ts hands that string to server/index.ts, which asks
 *      subagentsDirFor() below whether it may be used at all.
 *   3. If it may, this watcher polls `<transcript dir>/<session id>/subagents/`
 *      every POLL_MS and folds each `agent-<hex>.jsonl` into one row.
 *   4. Nocturne B11 (.claude/plans/nocturne/PLAN-B11.md): on the same poll it
 *      reads the session's OWN transcript, `<transcript dir>/<session id>.jsonl`
 *      (derived from the tracked directory, never taken from the snapshot
 *      again), and folds its lines into a turn verdict — 'working' or
 *      'waiting' (foldTurnLine()). Same boundary, same open discipline, same
 *      budgets; only its TAIL is read on first sight.
 *   5. Nocturne C2 (.claude/plans/nocturne/PLAN-C2.md): the same fold keeps
 *      the background subagents / workflows the session launched and that
 *      have not reported back. A turn that ENDED reads 'working' while one of
 *      them is alive — launched less than STALE_MS ago, or its files written
 *      less than STALE_MS ago (a subagent: its row here; a workflow run:
 *      server/agents-workflows.ts). A question to the user reads 'waiting'
 *      whatever runs — and since the 2026-09-27 DEV-check fix so does a turn
 *      the transcript says runs while the session's terminal title has been
 *      Claude Code's idle mark for 3 s (a question, a plan approval or a
 *      permission prompt on screen; titleIdleSince, injected). The rule
 *      itself is server/agents-verdict.ts. That one verdict is
 *      SessionInfo.turn, which SessionManager turns into turnEnded (C1).
 *
 * THE PATH IS UNTRUSTED, and so is everything under it. The snapshot lives in
 * the data dir, an ordinary directory any process running as this user can
 * write — and on this WSL setup one the Windows side can reach as well
 * (memory/knowledge/wsl-0600-not-a-boundary.md). A planted snapshot naming
 * `/etc/shadow`, `~/.ssh/id_ed25519`, a FIFO or a symlink into someone else's
 * tree would otherwise turn this module into a file-reading oracle whose
 * output is broadcast to every attached browser. So:
 *   - a transcript path is REFUSED unless it is absolute, already normalised,
 *     control-character free, named `<uuid>.jsonl`, and its real directory
 *     sits inside the realpath of Claude Code's own projects root
 *     (DataPaths.claudeProjectsDir) — see subagentsDirFor();
 *   - and the tracked subagents directory is opened on EVERY poll and refused
 *     the same way by where the OPEN directory lies (holdDir,
 *     server/agents-path.ts), because a symlink can be planted at any moment;
 *     the listing, the stats and the reads all go through that open directory;
 *   - inside that directory only names matching `agent-<hex>.meta.json` /
 *     `agent-<hex>.jsonl` are looked at, and ONLY the hex capture group is
 *     ever joined into a path, so no `..`, no separator and no absolute path
 *     can arrive through a directory listing;
 *   - every read is bounded and O_RDONLY|O_NOFOLLOW|O_NONBLOCK from a REGULAR
 *     file (a symlink is refused instead of followed, a FIFO refused instead
 *     of blocking the main thread forever);
 *   - every string that leaves here is control-stripped and capped like
 *     clean() in server/sanitise.ts, and every number is a finite integer.
 *
 * HONESTY RULE (B1, memory/decisions/pane-status-bar-data-source.md): a value
 * the files did not carry is never invented. A message with no usage adds 0 —
 * a real 0, it cost nothing we could see — but a transcript with no timestamp
 * yet falls back to the meta file's mtime, never to "now".
 *
 * Nothing in here ever throws into a timer or a consumer: a bad file is a
 * skipped file, logged at debug and forgotten.
 *
 * Split by topic (PLAN-RESTRUCTURE O8, 2026-09-23): the transcript-path
 * boundary (subagentsDirFor) lives in server/agents-path.ts; the pure line
 * fold, wire comparisons and turn verdict in server/agents-fold.ts.
 * subagentsDirFor and the agent fold / wire comparisons are re-exported here;
 * the turn fold is not (since C2 its one entry, foldTurnLine, is imported from
 * server/agents-fold.ts directly). C2 (2026-09-26) added
 * server/agents-workflows.ts, a workflow run's liveness, and (2026-09-27)
 * server/agents-verdict.ts, the session verdict and STALE_MS; only this
 * module calls either. Q13 (2026-11-22) moved the main-transcript read
 * (readMain and its folder guard) to server/agents-main.ts.
 */
import {
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
} from 'node:fs';
import { join } from 'node:path';
import type { SessionAgent, SessionTurn } from '../shared/protocol.ts';
import { closeQuietly } from './config.ts';
import { describeError, oneLine, scoped, type Logger } from './config-log.ts';
import { isUnder } from './fsbrowse.ts';
import { clean, plainObject } from './sanitise.ts';
import {
  AGENT_HEX,
  foldLine,
  isoOf,
  newFold,
  sameReport,
  type AgentFold,
  type AgentsReport,
} from './agents-fold.ts';
import { MAX_READ_PER_POLL, newTurnState, readMain, splitLines, type MainReadContext, type TurnState } from './agents-main.ts';
import { holdDir, type HeldDir } from './agents-path.ts';
import { STALE_MS, sessionTurn } from './agents-verdict.ts';
import { checkWorkflows } from './agents-workflows.ts';

// Split out by PLAN-RESTRUCTURE O8 (2026-09-23) and re-exported so every importer
// of this module keeps its surface. (C2 made turnOfLine private to the fold:
// foldTurnLine is its one entry, imported from server/agents-fold.ts.)
export {
  foldLine,
  newFold,
  sameAgents,
  sameReport,
  type AgentsReport,
} from './agents-fold.ts';
export { subagentsDirFor } from './agents-path.ts';

/** Poll interval per session. Same rate as the telemetry fallback poll. */
const POLL_MS = 2_000;

/**
 * Most bytes read across ALL sessions and ALL files in ONE tick. The per-file
 * cap alone is not a bound on a tick: the first poll after a session with 30
 * agents is tracked would parse 30 x 1.4 MB of JSON in one go, on the SAME
 * thread that pumps every PTY — the terminals would visibly stall. With a
 * global budget a big backlog is spread over a few ticks instead; every file
 * keeps its offset, so nothing is lost and nothing is read twice, and the only
 * cost is that a row can appear a tick or two late on first sight.
 */
const MAX_READ_PER_TICK = 16 * 1024 * 1024;

/** A `.meta.json` is ~200 bytes; anything past this is not one. */
const MAX_META_BYTES = 8 * 1024;

/** Most agents tracked per session, newest `.meta.json` by mtime winning. */
const MAX_AGENTS = 64;

/**
 * Most RUNNING rows on the wire (B11 (d), user 2026-09-22). The rows are the
 * running agents oldest first, the first 4, then — only when fewer than 4 run —
 * the ONE most recently finished; the frontend draws `+N working` /
 * `+N finished` from AgentsReport.counts. The counts cover every TRACKED agent
 * (≤ MAX_AGENTS): a 65th agent is beyond both the list and the count.
 */
const MAX_RUNNING_ROWS = 4;

/**
 * Most matching filenames a single poll will stat. A directory with a million
 * planted `agent-*.meta.json` entries must not turn one tick into a million
 * syscalls; 1024 is 16x the number of agents we would ever keep.
 */
const MAX_META_SCAN = 1024;

/** Caps on the two sourced strings, per the frozen SessionAgent contract. */
const MAX_NAME = 64;
const MAX_TASK = 120;

/**
 * The two filenames Claude Code writes per subagent. The capture group is the
 * ONLY thing ever joined into a path — AGENT_HEX (server/agents-fold.ts, the
 * id shape's one home) cannot express `..`, a separator or an absolute path.
 */
const META_FILE = new RegExp(`^agent-(${AGENT_HEX})\\.meta\\.json$`);

// ---------------------------------------------------------------------------
// The watcher
// ---------------------------------------------------------------------------

interface AgentsWatcherOptions {
  /** Realpath'd lazily; default `paths.claudeProjectsDir`. Tests point it at a temp dir. */
  projectsRoot: string;
  pollMs?: number;
  now?: () => number;
  /** Bytes all transcripts together may cost one tick; default MAX_READ_PER_TICK. */
  readBudgetBytes?: number;
  /**
   * C2 DEV-check fix: when session `id`'s terminal title last turned idle, on
   * the `now` clock (SessionManager.titleIdleSince); absent = the title is
   * never consulted and the verdict is the transcript's alone.
   */
  titleIdleSince?: (id: string) => number | undefined;
}

/** Per-transcript read state: where we stopped, and what we made of it. */
interface FileState {
  /** Bytes already parsed. Only ever moves forward, except on a shrink. */
  offset: number;
  /** The trailing partial line, as BYTES — a UTF-8 sequence can straddle a read. */
  carry: Buffer;
  /** True while we are discarding the remainder of an over-long line. */
  resyncing: boolean;
  fold: AgentFold;
  /** mtimeMs of the last stat: the agent's last sign of life (STALE_MS). */
  mtimeMs: number;
}

interface TrackedAgent {
  id: string;
  /** mtimeMs of the meta file when we last read it; -1 = never read it. */
  metaMtimeMs: number;
  /** Size of the meta file when we last read it; -1 = never read it (Q3). */
  metaSize: number;
  /** mtimeMs of the meta file as last stat'ed — the startedAt fallback. */
  metaAtMs: number;
  name: string;
  task: string;
  file: FileState | undefined;
}

interface TrackedSession {
  dir: string;
  agents: Map<string, TrackedAgent>;
  /** The last report delivered to onChange; undefined = nothing delivered yet. */
  last: AgentsReport | undefined;
  /** The session's own transcript (B11). */
  main: TurnState;
  /**
   * True once the "resolves outside the projects root" refusal has been
   * logged for THIS directory. The check runs on every 2 s poll and would
   * otherwise write the same line 30 times a minute for the life of the
   * session, burying everything else in server.log. Cleared again when a poll
   * finally resolves inside the root, so a fix is visible too.
   */
  refusalLogged: boolean;
  /** Same once-only rule for a refused main transcript (B11). */
  mainRefusalLogged: boolean;
  /** Same once-only rule for a refused workflow run directory (C2). */
  workflowRefusalLogged: boolean;
}

/**
 * Poll every tracked session's subagents directory and report every changed
 * list.
 *
 * WHY POLLING and not fs.watch: `~/.claude/projects/<slug>/<session-id>/` does
 * not exist until Claude Code writes its first subagent, and fs.watch on a
 * missing directory throws — a watcher would need a retry path for the normal
 * case. One unref'd 2 s interval for ALL sessions costs a readdir and a few
 * stats per session and needs no recovery path at all. Unref'd for the same
 * reason the telemetry timers are: this table must never be why the process
 * lives on.
 */
export class AgentsWatcher {
  readonly #log: Logger;
  readonly #projectsRoot: string;
  readonly #pollMs: number;
  readonly #now: () => number;
  readonly #readBudget: number;
  readonly #titleIdleSince: ((id: string) => number | undefined) | undefined;
  readonly #sessions = new Map<string, TrackedSession>();
  #timer: NodeJS.Timeout | undefined;
  /** Ticks so far: which session a sweep starts at (round robin, B11 F2). */
  #tick = 0;
  #onChange: ((id: string, report: AgentsReport) => void) | undefined;
  #stopped = false;
  /** What the main-transcript read reaches (server/agents-main.ts). */
  readonly #mainCtx: MainReadContext;

  constructor(log: Logger, options: AgentsWatcherOptions) {
    this.#log = scoped(log, 'agents');
    this.#projectsRoot = options.projectsRoot;
    this.#pollMs = options.pollMs ?? POLL_MS;
    this.#now = options.now ?? Date.now;
    this.#readBudget = options.readBudgetBytes ?? MAX_READ_PER_TICK;
    this.#titleIdleSince = options.titleIdleSince;
    this.#mainCtx = { log: this.#log, now: this.#now };
  }

  /**
   * Start (idempotent) and hand every changed report to `onChange` — also a
   * report with no agents but a turn (B11), and an empty one once something
   * was delivered and is no longer there.
   */
  start(onChange: (id: string, report: AgentsReport) => void): void {
    this.#onChange = onChange;
    this.#stopped = false;
    if (this.#timer !== undefined) return;
    this.#timer = setInterval(() => this.#pollAll(), this.#pollMs);
    this.#timer.unref();
    this.#log('debug', `polling subagent directories every ${this.#pollMs}ms`);
  }

  /**
   * Watch this session's directory from now on. A second call with the same
   * path is a no-op (the status line reports the same transcript on every
   * turn); with ANOTHER path it replaces the state completely — a resumed
   * session reports a different Claude session id, and carrying the old
   * offsets into a different directory would fold two agents into one.
   */
  track(id: string, subagentsDir: string): void {
    if (this.#stopped) return;
    const existing = this.#sessions.get(id);
    if (existing !== undefined && existing.dir === subagentsDir) return;
    // A fresh record, so the refusal log starts over for the new directory.
    this.#sessions.set(id, {
      dir: subagentsDir,
      agents: new Map(),
      last: undefined,
      main: newTurnState(),
      refusalLogged: false,
      mainRefusalLogged: false,
      workflowRefusalLogged: false,
    });
    // oneLine: the path came from a snapshot file and names directories this
    // process did not create — a newline in it would forge a whole log line.
    this.#log('debug', `${id} tracking ${oneLine(subagentsDir)}`);
  }

  /** Stop polling this session; its last list stands wherever it was delivered. */
  untrack(id: string): void {
    if (this.#sessions.delete(id)) this.#log('debug', `${id} untracked`);
  }

  /** Stop polling everything and forget every offset. Idempotent. */
  stop(): void {
    this.#stopped = true;
    this.#onChange = undefined;
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    this.#sessions.clear();
  }

  /** Sessions currently polled. Read by tests; a number, never a path. */
  get trackedCount(): number {
    return this.#sessions.size;
  }

  /** One sweep over every tracked session. Never throws into the interval. */
  #pollAll(): void {
    if (this.#stopped) return;
    // One budget for the whole sweep, handed down and spent as files are read.
    const budget = { left: this.#readBudget };
    // The projects root, realpath'd ONCE per sweep (Q12: it was twice per
    // session per tick); every session's boundary is still checked against it
    // on every tick. null = no projects root: nothing may be read.
    let realRoot: string | null;
    try {
      realRoot = realpathSync(this.#projectsRoot);
    } catch {
      realRoot = null;
    }
    // ROUND ROBIN (B11 F2): the budget is spent in sweep order, so a fixed
    // order would let a few busy sessions early in the Map starve every later
    // session's turn and agents on every tick. Each tick starts one session
    // further on; every cap stays as it is.
    const entries = [...this.#sessions];
    const start = entries.length === 0 ? 0 : this.#tick % entries.length;
    this.#tick = (this.#tick + 1) % Number.MAX_SAFE_INTEGER;
    for (let i = 0; i < entries.length; i++) {
      const [id, session] = entries[(start + i) % entries.length] as [string, TrackedSession];
      // The list is a snapshot: a session untracked (or replaced) by a consumer
      // earlier in this sweep is not polled on stale state.
      if (this.#stopped || this.#sessions.get(id) !== session) continue;
      try {
        this.#pollSession(id, session, budget, realRoot);
      } catch (err) {
        // A directory that vanished mid-sweep, a permission change, anything:
        // one session's bad tick must not stop the others or kill the timer.
        this.#log('debug', `${id}: poll failed: ${describeError(err)}`);
      }
    }
  }

  #pollSession(id: string, session: TrackedSession, budget: { left: number }, realRoot: string | null): void {
    // B11: the session's own transcript first. It does not depend on the
    // subagents directory existing (it usually does not: most sessions never
    // spawn a subagent), and it shares this tick's byte budget.
    readMain(this.#mainCtx, id, session, budget, realRoot);
    const dir = this.#pollAgents(id, session, budget, realRoot);

    const report = this.#report(id, session, dir);
    if (session.last === undefined && report.agents.length === 0 && report.turn === undefined) {
      return; // Nothing to say yet.
    }
    if (sameReport(session.last, report)) return;
    session.last = report;
    const onChange = this.#onChange;
    if (onChange === undefined) return;
    try {
      onChange(id, report);
    } catch (err) {
      // A throwing consumer must not take the watcher down with it.
      this.#log('warn', `${id}: agents consumer threw: ${describeError(err)}`);
    }
  }

  /**
   * Refresh the tracked agents from the subagents directory, when it may be
   * read. Returns where that directory lies as judged on THIS poll (C2's
   * workflow liveness looks under it), or null when it may not be read.
   */
  #pollAgents(id: string, session: TrackedSession, budget: { left: number }, realRoot: string | null): string | null {
    // THE BOUNDARY, RE-CHECKED EVERY TICK. subagentsDirFor() only realpath'd
    // the transcript's own directory; the `<uuid>` and `subagents` components
    // were appended AFTER that, and every lookup follows every directory
    // component (O_NOFOLLOW protects the final file only). So a symlink at
    // `<slug>/<uuid>` pointing anywhere would hand this watcher a directory
    // outside Claude Code's tree — and its contents to every attached
    // browser. Judged per tick on the directory that was OPENED, and read
    // through that open directory, because the symlink can be planted at any
    // moment — also between a check and the open that follows it.
    const dir = this.#holdUnderRoot(id, session, realRoot);
    if (dir === null) return null;
    try {
      this.#refreshAgents(session, dir.at, budget);
      return dir.real;
    } finally {
      closeQuietly(dir.fd);
    }
  }

  /** Bring the tracked agents up to date with a subagents directory held open; `dir` is its HeldDir path. */
  #refreshAgents(session: TrackedSession, dir: string, budget: { left: number }): void {
    const metas = this.#listMetas(session, dir);
    if (metas === null) return; // It could not be listed: the rows we have stand.

    // Newest meta files win when there are more agents than we will track.
    metas.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.id < b.id ? -1 : 1));
    const keep = metas.slice(0, MAX_AGENTS);
    const present = new Set(keep.map((m) => m.id));
    for (const agentId of session.agents.keys()) {
      if (!present.has(agentId)) session.agents.delete(agentId);
    }

    for (const meta of keep) {
      let agent = session.agents.get(meta.id);
      if (agent === undefined) {
        agent = {
          id: meta.id,
          metaMtimeMs: -1,
          metaSize: -1,
          metaAtMs: meta.mtimeMs,
          name: 'agent',
          task: '',
          file: undefined,
        };
        session.agents.set(meta.id, agent);
      }
      agent.metaAtMs = meta.mtimeMs;
      // Re-read only when it changed: the meta is written once at spawn, so
      // this is one stat per agent per poll and no read at all in steady state.
      // "Changed" is mtime OR size (Q3, .claude/plans/PLAN-QUALITY.md): a poll
      // can land between the file's creation (empty) and its write, and the
      // write often keeps the SAME mtime (the kernel stamps at tick
      // granularity), so an mtime-only check never read it again and the row
      // kept `agent` for good. The write always changes the size (0 -> ~200
      // bytes, or a partial write -> the whole). A file that stays broken
      // keeps its stamp and is never re-read — no retry loop, no spin, and
      // its debug line is logged once per change as before.
      if (agent.metaMtimeMs !== meta.mtimeMs || agent.metaSize !== meta.size) {
        agent.metaMtimeMs = meta.mtimeMs;
        agent.metaSize = meta.size;
        this.#readMeta(dir, agent);
      }
      this.#readTranscript(dir, agent, budget);
    }
  }

  /**
   * The tracked directory, held open, or null when it may not be read. The
   * caller closes it.
   *
   * Two different nulls, and only one of them is worth a word: a directory
   * that is not there yet is the ORDINARY state (Claude Code creates it with
   * the first subagent), while a directory that resolves OUTSIDE the projects
   * root is someone redirecting us and is logged. `realRoot` is the sweep's
   * realpath of the projects root (null: there is none).
   */
  #holdUnderRoot(id: string, session: TrackedSession, realRoot: string | null): HeldDir | null {
    const dir = session.dir;
    if (realRoot === null) return null; // No projects root at all.
    const held = holdDir(dir);
    if (held === null) return null; // Not created yet, or gone.
    if (!isUnder(held.real, realRoot)) {
      closeQuietly(held.fd);
      // Once per tracked directory, not once per poll (see refusalLogged).
      if (!session.refusalLogged) {
        session.refusalLogged = true;
        this.#log('debug', `${id}: ${oneLine(dir)} resolves outside the projects root, refused`);
      }
      return null;
    }
    if (session.refusalLogged) {
      session.refusalLogged = false;
      this.#log('debug', `${id}: ${oneLine(dir)} now inside the projects root, reading it again`);
    }
    return held;
  }

  /**
   * Every `agent-<hex>.meta.json` in the directory, with its mtime and size.
   * null means the directory could not be listed.
   */
  #listMetas(session: TrackedSession, dir: string): { id: string; mtimeMs: number; size: number }[] | null {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return null;
    }
    const metas: { id: string; mtimeMs: number; size: number }[] = [];
    let scanned = 0;
    for (const name of names) {
      const match = META_FILE.exec(name);
      if (match === null) continue; // Not a name we know: never joined into a path.
      if (++scanned > MAX_META_SCAN) {
        this.#log('debug', `${oneLine(session.dir)}: more than ${MAX_META_SCAN} agent metas, rest ignored`);
        break;
      }
      let stat;
      try {
        stat = lstatSync(join(dir, name)); // Never followed: a link is dated by itself.
      } catch {
        continue; // Vanished between readdir and stat.
      }
      // A directory or FIFO wearing the name. A symlink makes a row, and
      // #readMeta refuses to open it: the row keeps its honest placeholder.
      if (!stat.isFile() && !stat.isSymbolicLink()) continue;
      metas.push({ id: match[1] as string, mtimeMs: stat.mtimeMs, size: stat.size });
    }
    return metas;
  }

  /** Read one meta file and take `agentType`/`description` from it. */
  #readMeta(dir: string, agent: TrackedAgent): void {
    // One byte past the cap, so a file over it is refused, never truncated.
    const read = this.#readAt(join(dir, `agent-${agent.id}.meta.json`), 0, MAX_META_BYTES + 1);
    if (read === undefined || read.length > MAX_META_BYTES) {
      this.#log('debug', `agent ${agent.id}: meta unreadable, keeping ${JSON.stringify(agent.name)}`);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(read.toString('utf8'));
    } catch {
      this.#log('debug', `agent ${agent.id}: meta is not JSON, ignored`);
      return;
    }
    const raw = plainObject(parsed);
    if (raw === undefined) return;
    const name = clean(raw['agentType'], MAX_NAME);
    // '' is not a name to draw, so the row keeps the honest placeholder.
    agent.name = name === '' ? 'agent' : name;
    agent.task = clean(raw['description'], MAX_TASK);
  }

  /**
   * Read whatever was appended to this agent's transcript since the last poll
   * and fold it. A missing transcript is normal: Claude Code writes the meta
   * at spawn and the first line only once the agent speaks.
   */
  #readTranscript(dir: string, agent: TrackedAgent, budget: { left: number }): void {
    const file = join(dir, `agent-${agent.id}.jsonl`);
    let stat;
    try {
      stat = lstatSync(file);
    } catch {
      return; // No transcript yet (or gone): the meta alone still makes a row.
    }
    if (!stat.isFile()) return; // A symlink or FIFO wearing the name says nothing.

    let state = agent.file;
    if (state === undefined) {
      state = { offset: 0, carry: Buffer.alloc(0), resyncing: false, fold: newFold(), mtimeMs: stat.mtimeMs };
      agent.file = state;
    }
    state.mtimeMs = stat.mtimeMs;

    if (stat.size < state.offset) {
      // Truncated or replaced: what we folded describes a file that no longer
      // exists, so the counters go back to zero rather than double-count.
      this.#log('debug', `agent ${agent.id}: transcript shrank, re-reading from 0`);
      state.offset = 0;
      state.carry = Buffer.alloc(0);
      state.resyncing = false;
      state.fold = newFold();
    }
    if (stat.size === state.offset) return;

    // The tick's remaining budget bounds this read as hard as the per-file cap
    // does. Nothing is lost by stopping here: the offset stands and the rest is
    // read on the next tick.
    const want = Math.min(stat.size - state.offset, MAX_READ_PER_POLL, budget.left);
    if (want <= 0) return;
    const chunk = this.#readAt(file, state.offset, want);
    if (chunk === undefined) return;
    budget.left -= chunk.length;
    state.offset += chunk.length;
    this.#foldChunk(state, chunk);
  }

  /** Split a chunk on newlines, carrying the trailing partial line. */
  #foldChunk(state: FileState, chunk: Buffer): void {
    splitLines(state, chunk, (line) => foldLine(state.fold, line.toString('utf8')));
  }

  /**
   * The report this session makes: the rows (B11 (d) list rule), the totals
   * over every tracked agent, and the session verdict (C2, #sessionTurn).
   * `dir` is where the subagents directory was judged to lie on this poll, or null.
   */
  #report(id: string, session: TrackedSession, dir: string | null): AgentsReport {
    const now = this.#now();
    const running: SessionAgent[] = [];
    const finished: SessionAgent[] = [];
    for (const agent of session.agents.values()) {
      const row = this.#row(agent, now);
      (row.state === 'running' ? running : finished).push(row);
    }
    // Running oldest-first (the one that has been going longest is the one the
    // user is waiting on), finished newest-first (the freshest result).
    running.sort((a, b) => cmp(a.startedAt, b.startedAt) || cmp(a.id, b.id));
    finished.sort(
      (a, b) => cmp(b.endedAt ?? b.startedAt, a.endedAt ?? a.startedAt) || cmp(a.id, b.id),
    );
    const agents = running.slice(0, MAX_RUNNING_ROWS);
    // One finished row, the most recent, and only while there is room.
    const newest = finished[0];
    if (running.length < MAX_RUNNING_ROWS && newest !== undefined) agents.push(newest);
    const report: AgentsReport = {
      agents,
      counts: { running: running.length, finished: finished.length },
    };
    const turn = this.#sessionTurn(id, session, dir, running, finished, now);
    if (turn !== undefined) report.turn = turn;
    return report;
  }

  /**
   * The session verdict (server/agents-verdict.ts, sessionTurn) for this poll:
   * the fold and when its turn was read starting (TurnState.workingSince),
   * plus two inputs from outside the transcript — the session's title stamp,
   * and the workflow check against where the subagents directory was judged to
   * lie on this poll (null: no workflow can be looked at).
   */
  #sessionTurn(
    id: string,
    session: TrackedSession,
    dir: string | null,
    running: readonly SessionAgent[],
    finished: readonly SessionAgent[],
    now: number,
  ): SessionTurn | undefined {
    return sessionTurn({
      fold: session.main.fold,
      running,
      finished,
      now,
      titleIdleSince: this.#titleIdleSince?.(id),
      workingSince: session.main.workingSince,
      workflowsAlive: (runs) => {
        if (dir === null) return false;
        const check = checkWorkflows(dir, runs, now - STALE_MS);
        if (check === 'refused' && !session.workflowRefusalLogged) {
          session.workflowRefusalLogged = true;
          this.#log('debug', `${id}: a workflow run directory resolves elsewhere, refused`);
        }
        return check === 'alive';
      },
    });
  }

  /** One agent's row: only what its two files said. */
  #row(agent: TrackedAgent, now: number): SessionAgent {
    const fold = agent.file?.fold;
    // No line yet -> the meta's mtime, which is when Claude Code spawned it.
    // Never "now": that would make every row a second old forever.
    const startedAt = fold !== undefined && fold.firstAt !== '' ? fold.firstAt : isoOf(agent.metaAtMs);
    const tokens = fold?.tokens ?? 0;

    if (fold !== undefined && fold.finished) {
      return {
        id: agent.id,
        name: agent.name,
        task: agent.task,
        startedAt,
        endedAt: fold.endedAt !== '' ? fold.endedAt : startedAt,
        tokens,
        state: 'finished',
      };
    }

    // No end marker. A transcript (or a meta with no transcript) untouched for
    // STALE_MS belongs to an agent that was killed: the file's own last sign of
    // life becomes its end, never the current clock.
    const activityMs = agent.file?.mtimeMs ?? agent.metaAtMs;
    if (now - activityMs > STALE_MS) {
      const lastAt = fold !== undefined && fold.lastAt !== '' ? fold.lastAt : isoOf(activityMs);
      return {
        id: agent.id,
        name: agent.name,
        task: agent.task,
        startedAt,
        endedAt: lastAt,
        tokens,
        state: 'finished',
      };
    }

    return { id: agent.id, name: agent.name, task: agent.task, startedAt, tokens, state: 'running' };
  }

  /**
   * Bounded read of `length` bytes at `position`: a REGULAR file only, never a
   * symlink (O_NOFOLLOW), never a FIFO (O_NONBLOCK + isFile(), because opening
   * a FIFO for reading blocks until a writer appears and this runs on the main
   * thread) — the open discipline of config.ts `readSmallRegularFile`.
   */
  #readAt(file: string, position: number, length: number): Buffer | undefined {
    if (length <= 0) return undefined;
    let fd: number;
    try {
      fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    } catch {
      return undefined;
    }
    try {
      if (!fstatSync(fd).isFile()) return undefined;
      const buffer = Buffer.allocUnsafe(length);
      const read = readSync(fd, buffer, 0, length, position);
      return buffer.subarray(0, read);
    } catch {
      return undefined;
    } finally {
      closeQuietly(fd);
    }
  }
}

/** Compare two ISO stamps (or ids) as plain strings — ISO-8601 sorts lexically. */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
