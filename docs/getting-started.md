# Getting started

Switchyard runs Copilot CLI sessions for you on your Mac and shows them in one list. You hand a
task over once, and it only comes back to you for a real decision or a result. This page gets it
running on a clean Mac and walks through a first task. The [README](../README.md) is the reference.

## Install

1. Install the tools. With [Homebrew](https://brew.sh):

   ```sh
   brew install node gh
   brew install --cask copilot-cli
   xcode-select --install          # command line tools, for the broker's launcher app
   ```

   Switchyard needs Node 24 or newer. It opens its windows in Microsoft Edge, Chrome, Brave or
   Chromium, whichever it finds first (set `SWITCHYARD_BROWSER` to choose).
2. Sign in: run `copilot` once and follow its login, so it also unpacks its SDK under
   `~/.copilot/pkg`. Then run `gh auth login`.
3. Clone and install:

   ```sh
   mkdir -p ~/src ~/.local/bin
   git clone https://github.com/<owner>/switchyard ~/src/<owner>/switchyard
   cd ~/src/<owner>/switchyard
   npm install
   ./bin/switchyard doctor
   ```

   `doctor` lists what's missing and the command that fixes each. Fix anything marked ✗.
4. Start it at login, and put `switchyard` on your PATH:

   ```sh
   ./bin/switchyard install
   ln -s "$PWD/bin/switchyard" ~/.local/bin/switchyard
   switchyard open
   ```

   When macOS asks, allow **Switchyard Broker** on the local network. Also add
   `~/Applications/Switchyard Broker.app` under System Settings › Privacy & Security › Full Disk
   Access, so sessions can use tools like the 1Password CLI. The README's Setup section says why.

Switchyard keeps its own state in `~/.local/state/switchyard` and starts conversations in folders
under `~/src/efforts` (set `SWITCHYARD_SRC` to use another folder than `~/src`).

## A first task

1. Type what you want done in the box at the top of the list, say "Find out why `npm test` is
   slow in ~/src/me/app and fix it", and press Enter. New conversations run in autopilot.
2. The conversation names itself and tags itself with a topic (Work, Home, Switchyard…). You don't
   file anything.
3. It works on its own. A green light means it's working. If it needs a decision, it moves to
   **Needs you** with the question and its choices; click one to answer.
4. Long work reports back without you asking: it can start helper sessions, which show under it,
   and book its own check-backs.
5. Once it's done it shows a check mark, and it leaves the list after a while. Close it any time.
6. Something you ask for again and again, like a daily list or a review board, can be pinned
   above the list as an add-on.

Agents behave better with instructions that match this way of working. Start from
[examples/copilot-instructions.md](../examples/copilot-instructions.md).

## Settings worth a look

Settings is at the foot of the list. A new install starts with these off:

- **Quiet hours**, which keep SketchyBar from showing questions in the evening and at weekends.
- **Keep Claude's cache warm**, which checks back on a waiting Claude session every 4 minutes
  (each check uses a request).
- **Pull updates**, which fast-forwards your clone hourly and restarts onto the new code.
- **Clean up worktrees**, which removes a conversation's worktrees once its PRs are merged.
- **Desktop notifications**. Without them, what needs you shows in the list and in SketchyBar.

## Optional extras

- [AeroSpace](https://github.com/nikitabobko/AeroSpace) places each window on its workspace, and
  [SketchyBar](https://github.com/FelixKratz/SketchyBar) can show which conversations need you.
- [Tailscale](https://tailscale.com) lets you use Switchyard from your phone; see the README's Setup.
- Your own notices, automations, add-ons and themes: copy from [examples/](../examples):

  | Example | Copy to |
  | --- | --- |
  | `notices.d/disk-space`, a sidebar warning when the disk is nearly full | `~/.config/switchyard/notices.d/` |
  | `automations.d/prs-waiting.md`, a weekday-morning list of PRs waiting on you | `~/.config/switchyard/automations.d/` |
  | `addons.d/downloads/`, an add-on listing big files in ~/Downloads | `~/.config/switchyard/addons.d/` |
  | `themes.d/ember.css`, a theme of your own | `~/.config/switchyard/themes.d/` |

## Uninstall

```sh
switchyard stop
launchctl bootout "gui/$(id -u)/local.switchyard"   # or the label `switchyard doctor` shows
rm ~/Library/LaunchAgents/local.switchyard.plist
rm -rf ~/Applications/Switchyard\ Broker.app ~/.local/state/switchyard ~/.local/bin/switchyard
```

Your Copilot sessions stay in `~/.copilot/session-state`, and `~/.config/switchyard` keeps anything
you added there.
