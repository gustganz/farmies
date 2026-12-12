# Farmies

Electron desktop app (Windows via WSL, macOS): pixel farm animals walk along the bottom of the screen
and show speech bubbles when a Claude Code session needs the user. Owner: Gust (German speaking).
User-facing text (UI, README) is German; code, comments and commit messages are English.
Short user README (German, pictures from `scripts/readme-shots.js`, invented session names only);
developer and release notes: docs/entwicklung.md.

## How it fits together

- `hook/farmies-hook.sh`: Claude Code hook (sh, runs in WSL/macOS). Writes one JSON state file per
  session into `~/.farmies/sessions/` (under WSL: the *Windows* home, path from `~/.farmies/config`).
  Also detects the terminal/editor of the session and marks Windows Terminal tab titles.
- `hook/farmies-hook.ps1`: the same for Claude Code on Windows itself (started in PowerShell, cmd,
  Windows Terminal, an editor; "native" sessions, state files without `distro`). Windows PowerShell 5.1,
  ASCII only. Its command in the Windows `~/.claude/settings.json` must work in Git Bash *and* PowerShell
  (Claude uses PowerShell when Git Bash is missing): no `|| true`, the script itself always exits 0.
  Native sessions record `cpid`/`cstart` (FILETIME) and `hwnd`; a click attaches to Claude's console
  (`src/focus-console.ps1`): classic console window directly, Windows Terminal tab via a brief title marker.
- `src/main.js`: Electron main process: transparent always-on-top window, tray menu (same menu on
  right click on the animal), IPC. `src/renderer/`: behaviour (walk, sleep, drag & drop, swing),
  bubbles, hover panel.
- `src/sessions.js`: reads the state files → states error/attention/question/done/working/idle.
  A question counts as handled once the session transcript changed after it (cancelling fires no hook),
  done/error once the transcript has a new message after it (the user went on, e.g. a slash command),
  working ends on an Esc marker in the transcript. Background subagents count only while their own
  transcripts change (Claude Code may list finished ones as running). State table: docs/entwicklung.md.
  `src/alive.js`: sessions that ended without SessionEnd (tab closed, WSL shut down) are found by
  Claude's pid + start time (`cpid`/`cstart` from the hook, `ps` via `wsl.exe`) and their files removed.
  Linux start time = ticks since boot from /proc, never `ps lstart` (moves when WSL sets its clock).
  `src/seen-by-focus.js`: a bubble is seen when the user stays in the session's WT tab / editor terminal
  (5 s, also if the focus was there all along). Only done/error/overdue: questions and permission requests
  stay until answered or cancelled in Claude (a click only focuses; the menu "Alle als gesehen" clears).
- `src/hooks.js` + `src/hook-settings.js`: on every start, installs hook.sh and adds/updates the hooks in
  `~/.claude/settings.json` (WSL default distro via `\\wsl.localhost`); on Windows also hook.ps1 and the
  hooks in the Windows `~/.claude/settings.json` (WSL is optional). sh hook commands end in `|| true`:
  a hook must never block Claude (exit code 2 blocks prompts).
- `src/focus.js`, `*.ps1`, `src/wt-tabs.js`, `extension/`: clicking a bubble focuses the session's
  window/tab (Windows Terminal tab via UI Automation, VS Code/Cursor/Windsurf terminal via the companion
  extension, macOS via AppleScript).
- `src/animals.js` (+ `src/poses.js`, lying poses and the chicken's front view as palette rows): builds
  every pose from the LPC walk sheets in pure JS. `src/bubbles.js`: bubble glyphs and arc layout. Both
  are UMD (renderer + node).
- `src/meadow.js`: the seasonal meadow at the bottom of the hover panel (props per month, visiting
  animals); UMD like `animals.js`. The hook stores short context (prompt, last tool step, result) for it.
- `src/updater.js` + `src/releases.js`: GitHub Releases updater (hourly + menu "Nach Updates suchen").
- `src/pixoo.js` (16x16 heads, scenes per state, Divoom protocol) + `src/pixoo-device.js` (connection):
  Divoom Pixoo 16x16 over Bluetooth serial. Windows: `src/pixoo.ps1` finds the paired Pixoo's COM port
  and writes the packets; macOS: `/dev/cu.*Pixoo*`. Tested on Pascal's Pixoo (Windows).

## Working without Windows, Mac or a display

- `npm ci && npm test`: unit tests (node:test, `test/`), run anywhere.
- Look at graphics as PNGs: `node scripts/preview-animals.js out.png`, `node scripts/preview-bubbles.js 3u out.png`,
  `node scripts/preview-pixoo.js out.png`.
  Check every visual change this way before calling it done.
- Real app runs only in CI: `.github/workflows/ci.yml` builds and start-tests the packaged app on macOS
  and Windows on every push (`scripts/smoke.js`). The snapshot PNGs are force-pushed to the
  branches `ci-snapshot-macos` and `ci-snapshot-windows` (latest push only):
  `git fetch origin ci-snapshot-windows && git show FETCH_HEAD --stat`. Push your branch and check
  the run when you changed app code.
- `scripts/run-windows.sh` only works on Gust's WSL machine.

## Releases

Bump `version` in package.json, commit, push to main: that is the release. `release.yml` sees a version
without a release, builds, start-tests and publishes; the release (and the tag vX.Y.Z) is created on
GitHub with the workflow token, so no tag push is needed (cloud sessions get 403 on tag pushes).
Pushing a matching tag by hand still works. Installed apps update themselves. Publishing is public:
only bump the version on main after Gust's OK for the release.

## Rules learned the hard way

- **GitHub Actions must not use the Actions storage** (its quota is limited): no
  `actions/upload-artifact`, no `actions/cache`, no `cache:` option of a `setup-*` action, no
  `gradle/actions/setup-gradle`, no uv/pip cache. Every run builds from scratch. Files someone
  needs go into a GitHub release (`gh release upload --clobber`) or are force-pushed to a
  separate branch, never into an artifact.
- A release must be complete when it becomes public: `release.yml` creates it as a draft and publishes
  it only after all files are uploaded (installed apps update the moment they see it).
- Never rename release assets (`Farmies-<v>-portable.exe`, `Farmies-<v>-mac-<arch>.zip`): installed
  versions look for these names. Keep the updater able to update from older versions.
- Every file the app loads must be in `build.files` (package.json); a test checks relative requires.
  PowerShell scripts must stay in `asarUnpack`.
- Shell scripts need LF line ends (`.gitattributes`; CRLF hooks broke all Claude sessions once).
- Windows: a detached PowerShell has no console and silently does nothing; start it via `cmd /c start`.
  Hidden tray menu items still take space: leave them out instead.
- Assets: only the LPC farm animals (CC-BY 3.0, credits in `assets/CREDITS.md` and the About dialog)
  and OFL fonts. Do not add assets whose license forbids redistribution in a public repo.
- Keep it minimal: no frameworks, no new dependencies without a reason.

## Commits

`[TASK] short lowercase description` (or `[BUGFIX]`), blank line, short English explanation. No ticket
number, no Co-Authored-By trailer. Commit and push only when asked.
Always develop on a work branch, never directly on main. Push the branch (CI start tests), then
merge it into main without a pull request after Gust's OK. No pull requests.

## Open points

- macOS beyond the start test is untested by hand (click focusing, autostart, update swap, Pixoo).
- Claude Code *plugin panel* in Cursor/VS Code: bubbles should work, a click only brings the window
  (the companion extension only knows terminals). Gust has neither a Mac nor the plugin to test.
