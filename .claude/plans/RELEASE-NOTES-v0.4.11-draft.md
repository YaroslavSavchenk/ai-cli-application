# v0.4.11 — Claude Code always current, a faster start, errors you can find

- **Claude Code stays on the latest version.** The app checks at every start
  and installs a newer one by itself, usually within seconds. A Claude session
  you start meanwhile waits for it, or starts right away with `Start now`. When
  a version comes out while the app is open, you get an `Install` button. This is
  for Claude Code's own (native) install; one from npm is left alone.
- **New models.** Opus 5.6 and Sonnet 5.6; Opus 5.6 is the default. For Codex:
  GPT-6.3 Astra, GPT-6.2 Sol and Astra, GPT-6.1 Sol and Terra, GPT-6 Sol and
  Luna, with the levels Max and Ultra where the model has them. The Codex list
  follows Codex 0.179 and was not tried live.
- **The app opens faster**, about a second in our measurements. A start that
  sometimes hung for 90 seconds and then failed is fixed.
- **Errors are logged in every part of the app**, and `problems.log` holds only
  the warnings and errors. The logs are far smaller.
- **Old versions are cleaned up.** The app keeps the current version and one
  before it, about 190 MB for each one removed.
- **After a restart or update, an idle Claude session says `Waiting for you`
  again** and keeps its status bar.
- **A click on the tab you are already on** gives the keyboard back to the
  terminal.

Verified with Claude Code 2.1.356.
