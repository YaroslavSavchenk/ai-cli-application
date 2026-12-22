#!/usr/bin/env bash
# start-backend.sh - start the AI CLI Session Manager backend DETACHED.
#
# Invoked by launch.ps1 as:  wsl.exe -d <distro> -- bash -lc "<repo>/launcher/start-backend.sh <datadir>"
# ($1 arrives already tilde-expanded by that shell, i.e. absolute.)
#
# Lives on the Linux side so no nontrivial shell code has to survive the
# PowerShell -> wsl.exe -> default-shell quoting gauntlet.
#
# Responsibilities:
#   - pick the runtime: an INSTALLED bundle ships its own Node next to this
#     script ($REPO/node/bin/node) and that one always wins, no version probe
#     -- the bundle was built and smoke-tested against exactly it. A developer
#     clone has no such directory and falls back to resolving a Node >= 24 from
#     PATH: nvm installs are invisible to non-interactive login shells
#     (~/.bashrc returns before the nvm lines), so when the PATH node is
#     missing or too old, source nvm.sh explicitly;
#   - start the server in a NEW SESSION (setsid) with stdin/stdout on
#     /dev/null and stderr in a file, and not end before it IS in that
#     session, so it survives wsl.exe (and this shell) exiting - the backend
#     must never die with the launcher console. (Its lifetime is bound to UI
#     presence instead: it shuts itself down after the last window closes; see
#     memory/decisions/lifecycle-bound-backend.md.)
#     The server logs to $AI_SM_DATA_DIR/server.log itself;
#   - keep what the server says on stderr (Q20): a backend that dies before its
#     own logger exists, or in native code, says why nowhere else. It goes to
#     $AI_SM_DATA_DIR/backend-stderr.log (0600), normally empty. What a previous
#     run left there is first renamed to backend-stderr.prev.log, which the
#     server reads and removes at boot. Best effort: when the file cannot be
#     made, stderr goes to /dev/null and the backend starts all the same.
#
# Exit codes (mapped to messages in launch.ps1):
#   0  started, in its own session (launcher polls runtime.json + /health for truth)
#   10 repo dir missing / cd failed
#   11 no usable node found (PATH and nvm both checked; an installed bundle
#      never gets here -- it carries its own node)
#   12 node found but older than 24 (same: bundled node is never probed)
#   13 data dir argument not absolute after shell expansion
#   14 the server's process ended, or hung, before it was in its own session

DATADIR="${1:-$HOME/.ai-session-manager}"
case "$DATADIR" in
  /*) ;;
  *)
    echo "start-backend.sh: data dir must be absolute after expansion, got: $DATADIR" >&2
    exit 13
    ;;
esac

# -P/pwd -P: the PHYSICAL directory. Installed, this script is started through
# <app>/current/launcher/start-backend.sh, and `current` is a symlink that the
# next update moves to another version dir. Node resolves its own path to a real
# path at import time, so the cwd must be the same version dir, not the moving
# symlink -- otherwise a running server would be half in one version and half in
# the next.
REPO="$(cd -P "$(dirname "$0")/.." >/dev/null 2>&1 && pwd -P)" || exit 10
cd "$REPO" || exit 10

get_major() {
  command -v node >/dev/null 2>&1 || return 0
  node -p 'parseInt(process.versions.node, 10)' 2>/dev/null
}

# The bundled runtime wins outright: it is part of the same versioned tree as
# the server code beside it, and node-pty in ../node_modules was compiled
# against its ABI. Probing it, or preferring a newer PATH node, could only pick
# a runtime this bundle was never tested with.
if [ -x "$REPO/node/bin/node" ]; then
  NODE="$REPO/node/bin/node"
else
  MAJOR="$(get_major)"
  case "$MAJOR" in '' | *[!0-9]*) MAJOR=0 ;; esac
  if [ "$MAJOR" -lt 24 ]; then
    export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
    if [ -s "$NVM_DIR/nvm.sh" ]; then
      # shellcheck disable=SC1091
      . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
    fi
    MAJOR="$(get_major)"
    case "$MAJOR" in '' | *[!0-9]*) MAJOR=0 ;; esac
  fi
  [ "$MAJOR" -gt 0 ] || exit 11
  [ "$MAJOR" -ge 24 ] || exit 12
  NODE=node
fi

# Opens fd 3 on a fresh backend-stderr.log, or fails (then nothing is open).
# Runs in this shell, so it puts umask and noclobber back: the server inherits
# the umask. The name has to be free before the open: noclobber refuses an
# existing regular file and opens a free name with O_EXCL (so never through a
# dangling symlink), but it OPENS any other thing it finds there - and opening
# a FIFO nobody reads waits forever.
open_stderr_file() {
  local file="$DATADIR/backend-stderr.log" mask opened=1
  mask="$(umask)"
  umask 077
  [ -d "$DATADIR" ] || mkdir -p -- "$DATADIR"
  if [ -f "$file" ] && [ ! -L "$file" ] && [ -s "$file" ]; then
    # -T: a directory at the .prev name is an error, not a place to move into.
    # When this fails the old file stays, and nothing is opened below.
    mv -f -T -- "$file" "$DATADIR/backend-stderr.prev.log"
  else
    # Empty, or not a plain file: removes the name itself, never a link's target.
    rm -f -- "$file"
  fi
  # -L besides -e: a symlink to nothing does not "exist".
  if [ ! -e "$file" ] && [ ! -L "$file" ]; then
    set -C
    exec 3>"$file"
    opened=$?
    set +C
  fi
  umask "$mask"
  return "$opened"
}
open_stderr_file 2>/dev/null || exec 3>/dev/null

export AI_SM_DATA_DIR="$DATADIR"
# The backend must be out of this script's session before the script ends.
# wsl.exe gives the script a terminal and makes it the session leader; when it
# exits, the kernel sends SIGHUP to its process group. `setsid --fork` returns
# as soon as it has forked, so its child could still be in that group: killed
# before its own setsid(), with exit code 0 here and no trace anywhere (measured
# 2026-12-22, a few in a hundred starts, more on a busy machine; most likely
# also what killed `setsid nohup ... &` in 2026-07). Two guards:
#   - HUP is ignored from before the fork, and a child inherits that;
#   - the child says "up" through a pipe once it runs, which is after its
#     setsid(), and this script waits for that word. Its end of the pipe closes
#     when it becomes the server (stdout to /dev/null). When it dies first, read
#     sees the end of the pipe at once; when it hangs, read gives up after 20 s
#     and the child ends on its late "up" (nobody reads it any more), so no
#     backend comes up behind an error message.
trap '' HUP
up=''
read -r -t 20 up < <(
  exec setsid --fork /bin/sh -c 'echo up && exec nohup "$@" >/dev/null' sh \
    "$NODE" server/index.ts </dev/null 2>&3 3>&-
)
[ "$up" = up ] || exit 14
exit 0
