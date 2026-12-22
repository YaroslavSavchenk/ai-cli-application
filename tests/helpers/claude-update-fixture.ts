/**
 * A native Claude Code install in a temp HOME, and the release host that names
 * the latest version — what the Quality Q18 tests need instead of the real
 * ones (`.claude/plans/quality/PLAN-Q18.md` § Test gate: no test reaches the
 * network or the user's own Claude Code).
 *
 * The `claude` double is one sh script per version under
 * `<home>/.local/share/claude/versions/<v>`, with `<home>/.local/bin/claude`
 * linked to one of them, as the native installer lays it out. `--version`
 * runs the `versionPlan`, if there is one, and answers the file's own name;
 * every other call appends its argv to
 * `installs` and then runs the test's `plan` — a shell fragment that can call
 * `install_version <v>`, which does what a real install does: a new file and
 * the link moved over in one rename.
 */
import { createServer, type RequestListener } from 'node:http';
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

const DOUBLE = `#!/bin/sh
self="$(readlink -f "$0")"
if [ "$1" = "--version" ]; then
  echo probe >> "$HOME/probes"
  if [ -e "$HOME/version-plan" ]; then . "$HOME/version-plan"; fi
  echo "$(basename "$self") (Claude Code)"
  exit 0
fi
printf '%s|' "$#" "$@" >> "$HOME/installs"
printf '\\n' >> "$HOME/installs"
echo "$$" > "$HOME/installer.pid"
env > "$HOME/installer.env"
pwd > "$HOME/installer.cwd"
install_version() {
  cp "$self" "$HOME/.local/share/claude/versions/$1.new"
  mv "$HOME/.local/share/claude/versions/$1.new" "$HOME/.local/share/claude/versions/$1"
  ln -s "$HOME/.local/share/claude/versions/$1" "$HOME/.local/bin/claude.new"
  mv -T "$HOME/.local/bin/claude.new" "$HOME/.local/bin/claude"
}
. "$HOME/plan"
`;

/**
 * What the real installer prints and how it exits, captured 2026-12-22 from
 * `claude install latest` of 2.1.356 in a scratch HOME, as plans for the
 * double. The offline text is from a machine without network: the line before
 * the last one is the reason, the last one is advice to type a flag.
 */
export const OFFLINE_REASON =
  'Failed to fetch version from https://downloads.claude.ai/claude-code-releases/latest after 3 attempt(s): connect ECONNREFUSED 127.0.0.1:9';
export const REAL_OFFLINE = `cat <<'TEXT'
✘ Couldn't install Claude Code
${OFFLINE_REASON}
Try running with --force to override checks
TEXT
exit 1`;
export const REAL_SUCCESS_TEXT = `cat <<'TEXT'
Checking installation…
Installing Claude Code native build latest…
Setting up launcher and shell integration…
✔ Claude Code successfully installed!
Version: 2.1.356
Location: ~/.local/bin/claude
Next: Run claude to get started
TEXT`;

export interface NativeClaude {
  home: string;
  /** HOME and PATH as a session would get them. */
  env: { HOME: string; PATH: string };
  /** What the next `claude install` does (a shell fragment). */
  plan: (script: string) => void;
  /** What `claude --version` does first (a shell fragment that may `exit`); null = nothing. */
  versionPlan: (script: string | null) => void;
  /** The argv of every install so far, each as `<argc>|<arg>|<arg>|`. */
  installs: () => string[];
  /** How many times `claude --version` ran. */
  probes: () => number;
  /** A file the double wrote (`installer.env`, `installer.pid` …), or '' when it is not there. */
  read: (name: string) => string;
}

/** Lay out a native install of `version` under `home`. The default plan fails the install. */
export function nativeClaude(home: string, version: string): NativeClaude {
  const versions = join(home, '.local', 'share', 'claude', 'versions');
  const bin = join(home, '.local', 'bin');
  mkdirSync(versions, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const file = join(versions, version);
  writeFileSync(file, DOUBLE);
  chmodSync(file, 0o755);
  symlinkSync(file, join(bin, 'claude'));
  const plan = (script: string): void => writeFileSync(join(home, 'plan'), `${script}\n`);
  plan('exit 97');
  const read = (name: string): string => {
    try {
      return readFileSync(join(home, name), 'utf8');
    } catch {
      return '';
    }
  };
  const lines = (name: string): string[] => read(name).split('\n').filter((line) => line !== '');
  return {
    home,
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` },
    plan,
    versionPlan: (script) => {
      const file = join(home, 'version-plan');
      if (script === null) rmSync(file, { force: true });
      else writeFileSync(file, `${script}\n`);
    },
    installs: () => lines('installs'),
    probes: () => lines('probes').length,
    read,
  };
}

export interface ReleaseHost {
  /** The loopback origin AI_SM_CLAUDE_RELEASES_BASE takes. */
  base: string;
  /** `<method> <url>` of every request, and its headers. */
  requests: { line: string; headers: Record<string, string | string[] | undefined> }[];
  /** Replace the answer (a version as text, or a whole handler). */
  answer: (next: string | RequestListener) => void;
  stop: () => Promise<void>;
}

/** A loopback stand-in for downloads.claude.ai. */
export async function releaseHost(first: string | RequestListener): Promise<ReleaseHost> {
  const requests: ReleaseHost['requests'] = [];
  let handler: RequestListener;
  const answer = (next: string | RequestListener): void => {
    handler = typeof next === 'string' ? (_req, res) => void res.end(next) : next;
  };
  answer(first);
  const server = createServer((req, res) => {
    requests.push({ line: `${req.method} ${req.url}`, headers: req.headers });
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    answer,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** Is this pid a running process? A zombie counts as gone. */
export function isRunning(pid: number): boolean {
  try {
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'));
  } catch {
    return false;
  }
}
