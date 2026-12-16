# switchyard: design

Status: v1 is built and in daily use. This began as the proposal, so some sections still describe
plans rather than what was built. Claims marked (verified) were read in the SDK bundled with
Copilot CLI 1.0.111-0 at `~/.copilot/pkg/darwin-arm64/1.0.111-0/copilot-sdk/`. Claims marked
(unverified) need a spike.

## What it's for

North star: work on the software factory, not the software it produces. You hand over a task
once and stays out of the loop until there's a result or a real decision. Switchyard's job is to
make the agents, their sessions and the work they track cheap to oversee, and to measure how often
you still have to step in, so the rest of the factory (instructions, skills, scripts) can remove
those interventions.

One window per task, each on its own Aerospace workspace. Each window shows that task's
sessions as a tree: an orchestrator session, the sessions it spawned, and the sub-agents inside
each. You can see at a glance what's running, what's waiting on you, and what's done. Sessions
outlive the window, the terminal and app restarts.

## The unit: an effort

- An effort is a folder (`~/src/efforts/<slug>/`, the sessions' working directory), its
  sessions, and the issues and PRs linked to it. Links are many-to-many: an effort can have
  zero, one or several issues, and PRs attach on their own when a session in the effort pushes
  their branch.
- An effort has a **goal** and a log of **decisions** (`src/broker/goals.ts`), borrowed from
  agent tools where goals are first-class and each change to one is a decision.
  Here an effort was only a grouping of sessions, so each new session had to be told what the work
  was for, and asked again what another session had already settled. The goal sits on the effort in
  `state.json`; decisions go in `decisions.jsonl`, append-only, with a drop line for one taken out.
  Sessions get both in their system note when they start or resume. Since a live session's system
  note can't change, one that was running while they changed gets the difference appended to its
  next message (`effortSeenAt` on the session record says what it last heard), leaving out what it
  did itself. The user's answers to `ask_user` and plan approvals record themselves; sessions use
  `set_goal` and `record_decision` for the rest. Scratch and Automation runs hold unrelated one-off
  work, so they keep neither.
- Creating one takes a name, or nothing at all (it starts as "untitled" and you rename it
  later). A permanent **Scratch** effort always exists. A scratch session can be moved into a
  new or existing effort once it turns out to matter.
- **Archive** hides an effort and parks its sessions; they stay resumable from ⌘K. It also offers
  to remove the effort's worktrees whose PRs are done (see below). The `.code-workspace` that the
  `effort` command writes isn't touched.

### Removing an archived effort's worktrees

An effort's worktrees are the ones checked out on the head branch of a PR linked to it, plus the
ones its folder symlinks to (the `effort` command links each worktree there). For each linked PR,
the broker reads its state, head branch and merge commit with `gh pr view`, finds the repo's main
clone under `~/src/<owner>/<repo>` (one whose `origin`, or failing that another remote, is that
GitHub repo), and looks the branch up in `git worktree list`. For a symlinked worktree it takes the
clone from git and the newest PR from that branch from `gh pr list --head`. A branch that never
had a PR is treated like a closed one. If that lookup fails, the worktree is left out.

Clicking Archive asks the broker for a dry run first (`GET /api/efforts/<id>/cleanup`). With
nothing to remove, archiving works as before. Otherwise a dialog lists what would be removed and
what stays, with why, and offers "Archive and remove N worktrees", "Archive only" or Cancel. A
worktree goes only when all of these hold:

- its PR is merged or closed (an open one keeps it; a symlinked worktree whose branch never had
  a PR counts as closed);
- no session in the effort is mid-turn;
- it's on the PR's branch, not detached, with nothing uncommitted or untracked;
- its work is on GitHub: HEAD is in a remote branch, or the PR's merge commit is on `origin/HEAD`
  and HEAD is no newer than the PR's last pushed commit (so a squash merge counts, but commits
  made after it don't).

Removing (`POST /api/efforts/<id>/cleanup`, only once the effort is archived) checks every
condition again, since state may have changed since the dialog, and only for the worktrees the
user confirmed. Then it runs `git worktree unlock`, `git worktree remove` (without `--force`, so
git itself refuses a worktree that changed in between) and `git branch -D`. A short note says what
was removed and what was kept.

**Hard limits.** Cleanup runs those three git commands and nothing else, and `guard()` in
`src/broker/cleanup.ts` refuses any path that isn't a linked worktree listed by
`git worktree list` for that clone on that branch, that is the main clone, or that sits in,
equals or contains `~/.copilot` (session state, `events.jsonl`, `files/`), Switchyard's state
folder (`state.json`, `interventions.jsonl`, canvases), the efforts folder, the effort's own
folder or the clone, or that contains the home or source folder. A self-improvement job mines past
sessions' logs and `interventions.jsonl` for friction, so those must never be cleaned up, and an
archived session needs its effort folder to resume. A worker whose own folder was a removed
worktree resumes in the effort folder instead.

## Windows

- Every window can see every effort. The sidebar lists them all, with live status.
- Each effort has one **home** window: the one it was created in. A window shows its home
  efforts pinned at the top. "Send to window" changes an effort's home.
- Selecting an effort that lives elsewhere shows it in place (a peek). A modifier-click jumps
  to its home window's workspace instead.
- In practice a window is one Aerospace workspace, so Sketchybar can show each workspace's
  efforts and their status.

## Sessions and orchestration

- Peer sessions report `state` (idle/busy) and `parentSessionId` (verified:
  `generated/rpc.d.ts:20848`). So the project tree draws itself from runtime data, not from
  bookkeeping we invent.
- When an orchestrator calls `create_session`, the runtime can ask the host to create the child
  (`SessionManagementCreateHostRequest`, verified: `generated/rpc.d.ts:32766`). That's the hook
  for "the orchestrator spawned a worker, and it shows up as a new tab in this window".
- Sub-agents inside a session arrive as `subagent.started/completed/failed` events (verified:
  `generated/session-events.d.ts`). They render as child rows, so you don't need `/tasks`.
- Sessions can message and steer each other (`send_session_message`, part of
  `sessionManagementTools`; another Copilot session app uses it). The tree can show those messages as
  edges between sessions.
- Attention states come from `user_input.requested`, `elicitation.requested`,
  `permission.requested`, `exit_plan_mode.requested`, `assistant.idle` and
  `session.task_complete`.

## Keeping sessions alive (pain points 1 and 3)

Earlier sessions found that a long-running iTerm2 gets stuck denying
`~/Documents`, probably whenever another app is granted a new privacy permission. Only
relaunching iTerm2 clears it, and Terminal.app isn't affected. So the process that runs the
sessions must not be the UI process, and the UI must be cheap to restart.

Two candidate session hosts:

1. **Agent Host Protocol (AHP)** (verified to exist: `/ahp start|attach|connect`, SDK
   `client.startAhpHost()` in `host.d.ts`). A long-running host owns the sessions, and terminals
   and the app attach to them. Unverified: whether a TUI attached with `/ahp attach` behaves like
   a normal session, and whether host restarts are graceful.
2. **dtach per session plus a tracker extension.** Another Copilot session app uses this already: each session
   is a real `copilot` under dtach, and an extension reports status. It's lower risk but needs
   more glue.

Either way, launch the host from a LaunchAgent, not from the app. Then it doesn't share the UI
process's macOS permission state (unverified; it rests on sketchybar-under-launchd keeping its
own grant). Repos have since moved to `~/src`, which macOS doesn't gate, and Sketchybar and Aerospace configs no
longer live under `~/Documents`.

### What was built: a runtime host apart from the broker (2026-12-01)

Neither candidate above was needed. The broker owned its runtime directly until 2026-12-01, so
every broker update waited for all sessions to go idle, once for about 1.5 hours behind one long
orchestrator session. A colleague suggested the dtach/tmux idea: keep what runs the sessions alive while
the app restarts. Switchyard now does that for the runtime's JSON-RPC connection rather than for a
terminal.

- **Why a host is needed at all.** The runtime ends a session as soon as the connection that opened
  it closes (spike 5): `copilot --headless --port` with a broker connected over TCP shut the session
  down within 70 ms of the broker dying. Another connection staying open didn't help, and an
  `ask_user` question open on the dying connection failed with "The user was unable to respond".
- **The host** (`src/host/main.ts`) runs `copilot --headless --stdio` as its child, so the runtime
  only ever has one connection. It serves one broker at a time on a loopback port with a random token,
  recorded in `runtime.json` in the state folder (mode 600). It starts in its own session
  (`detached`), so launchd stopping the broker's process group leaves it running.
- **The relay** (`src/host/relay.ts`) passes messages through, with four exceptions. The broker's
  request ids are renumbered, so a new broker's can't collide with replies still on their way to an
  old one. `connect` and `plugins.builtin.set` reach the runtime once; later brokers get the first
  reply, since the runtime refuses to set built-in plugins again while sessions are open. Requests
  the runtime makes of the broker (`userInput.request`, plan approval) and events asking it to act
  (`permission.requested`, `elicitation.requested`) stay open until answered, and go again to a new
  broker once it resumes that session. And notifications go nowhere while no broker is attached; a
  broker rebuilds what it missed from `events.jsonl`.
- **Reattaching.** The broker records which sessions it has open (`attached` in `state.json`). A
  broker that finds a host it can talk to resumes each of them with `suppressResumeEvent`. Resuming an
  open session doesn't interrupt its turn. Its transcript is replayed from the log as it stands,
  mid-turn included, and `metadata.isProcessing` says whether it's still working.
- **Restarts.** A broker update restarts the broker at once, waiting only for sessions being created
  or resumed and messages being sent. A new Copilot CLI or a change to `src/host/` hands over to a
  new runtime instead of waiting for every session to be idle (Hub.handover):
  1. The broker starts a second host, on the newest CLI and the host code on disk, records the
     current one in `runtime-old.json` and the new one in `runtime.json`, then restarts. Each host
     pins its runtime with `--prefer-version`, so the version it records is the one it runs.
  2. The next broker links the new CLI's SDK (`scripts/link-sdk.sh` follows `runtime.json`), attaches
     to both hosts, and reattaches each session in the runtime it's in (`onOldRuntime` in
     `state.json` says which). One SDK drives both runtimes, so this needs both CLIs to speak the
     same SDK protocol (checked; 1.0.119-3's SDK drove a 1.0.119-2 runtime in the spike).
  3. New sessions, and parked ones resumed by a message, go to the new runtime.
  4. Every 5 seconds, each session in the old runtime that's idle is parked there and resumed in the
     new one from `events.jsonl`, schedules included; one idle past the park time is only parked.
     The lock files the old runtime holds keep the new one from opening a session twice.
  5. The old host stops once it holds no sessions, or straight away if it stops answering, its
     sessions then resuming from disk.
  A second runtime costs about 200 MB before any session moves to it, plus each session's MCP
  servers as it does, while the old one gives those back. So the handover starts only when
  Switchyard's memory check passes; otherwise the runtime restart waits until no session is busy,
  as before, and tries the handover again each minute.
- **Not leaking.** The host stops its runtime and exits after 10 minutes with no broker attached and
  no session working, a session only waiting on an answer not counting, or after 12 hours with no
  broker whatever is running. A broker replaces a host only if it can't reach it; one that answers
  with an error keeps its sessions, and that broker start fails instead.

## Canvas

Canvases are declared by extensions with `createCanvas({ id, open, actions })`. `open` returns
`{ url, title, status }` (verified: `canvas.d.ts`, `CanvasProviderOpenResult` in
`generated/rpc.d.ts:11562`). A host that advertises `capabilities.canvases` renders the URL in a
web view, and `session.canvas.opened/closed` events tell it when. So the app needs a web view
pane per session, and we can write our own canvases (PR status board, eval diff viewer,
architecture diagram) as extensions. The whole canvas API is marked experimental.

## Glanceable status outside the app

Sketchybar workspace labels show each project's rollup: `3 ●2` means running with 2 sub-agents,
`3 ?` means waiting on you, `3 ✓` means done and unread. Clicking one focuses that workspace.

## Windows and Aerospace

There's one window per project, titled `Copilot · <project>`. The app remembers the
project → workspace mapping and moves new windows with
`aerospace move-node-to-workspace --window-id`. Another Copilot session app we looked at
is single-window by construction. That one difference
is why it's worth building our own instead of adopting it.

The UI never calls the browser's `confirm()`, `prompt()` or `alert()`. In an Edge app window they
open as a separate OS window that can land behind the app or on another AeroSpace workspace, so a
button looks like it did nothing. Ask with `askOk` and `askText` from `src/ui/dialog.ts`, which draw
in the page, or show a notice with `tell`.

## Stack

TypeScript on Node 24, with no build step. A broker runs as a LaunchAgent, owns the SDK client, and
serves the UI; the sessions live in a runtime that the runtime host keeps (see "What was built" above). Each window is an Edge app window, which Aerospace tiles like any
other. The broker strips the types from `src/ui/*.ts` as it serves them, and the browser loads the
libraries as ES modules through the import map in `src/ui/index.html`, so editing a file and
pressing ⌘R is the whole loop. Canvases are URLs in iframes. A web UI could also reach a phone over Tailscale, but that isn't
built: the broker listens on loopback only and refuses any Host but `127.0.0.1` or `localhost`.

Skipping the build is why the UI uses Preact and htm rather than React and JSX. Preact ships as an
ES module the browser loads as is, and htm writes components as template strings, so nothing needs
compiling. Preact has React's components and hooks. What it leaves out, such as concurrent
rendering and most of React's ecosystem, doesn't matter for a local, single-user app. State
libraries such as Redux and Zustand run on Preact through `preact/compat`, and `@preact/signals` suits streamed text
better than either. Markdown goes through marked and DOMPurify.

The cost of no build is that `tsc` can't check props passed inside htm templates, so a few
components take `any`. JSX compiled by esbuild would fix that and stay on Preact; add it if those
props start causing bugs. Measure speed changes with `scripts/perf.mjs` (see the README).

On 2026-11-22 the broker's footprint was about 90 MB at under 1% CPU, and each window's Edge
renderer about 75 MB, or 110 MB with a 600-item thread open. The Copilot runtime
(1.5 GB that day) dwarfs both, and a front end that hosts sessions in the same runtime pays
for it too.

Swift was the other option: best native feel and lowest memory, and another Copilot session app
is Swift. It lost because there's no Swift SDK, the broker has to exist anyway, and canvases,
Markdown and forms are all web-native. Tauri (the system WebKit in a native shell) stays an
option if Edge app windows stop fitting.

## Resources

Several agent sessions share one Mac, and on 2026-11-20 it ran out of memory and had to be
hard-restarted. Two orphaned test `copilot` TUIs (full MCP config) were still running from a spike
when it happened, alongside the user's own sessions and a video call. Switchyard has to make that
impossible for anything it starts, and visible for everything else.

- **Nothing it starts can outlive its use.** The runtime outlives the broker on purpose, inside
  the runtime host, which stops it once no broker has come back for a while (see "What was built"
  above); its PID and start time are recorded, so a broker never kills a process that only reused
  the PID. Anything else the broker starts dies with it, with SIGKILL after a grace period: copilot
  ignores SIGHUP while an AHP relay is reconnecting.
- **Memory is shown and budgeted.** The broker samples `memory_pressure` and each session's
  resident memory (runtime plus its MCP servers) every few seconds. It shows them on each
  session row and in Sketchybar, and warns before the Mac is in trouble, not after.
- **Admission control.** When pressure is at warning level, or the number of local runtimes
  reaches a cap (default 4), new sessions wait in a queue or are offered to the cloud instead of
  starting. Idle sessions are parked (runtime stopped, resumed from disk when opened; spike 3
  showed resume keeps history) before anything is refused.
- **Share what can be shared.** Prefer several sessions in one runtime over one runtime per
  session, and share MCP servers through a proxy so each server runs once.
  Unverified: whether MCP servers are per runtime or per session in the SDK.
- **One source of notifications.** Runtimes the broker starts get
  `COPILOT_DISABLE_DESKTOP_NOTIFICATIONS=1`. Switchyard sends its own, at most one per session
  state change, and none from test or background sessions.
- **Cloud as overflow.** `/cloud owner/repo` starts a session in a Copilot cloud sandbox instead
  of the local runtime (built 2026-12-05; see "How it works" in the README). A session can also be
  sent to Copilot cloud agent (`/delegate` creates a PR from it). The cloud agent works from the repository and whatever the repo configures. It
  won't have the user's personal instructions and skills, local MCP servers (a Slack or database
  server, say), local clones or 1Password. Switchyard marks a task cloud-eligible only when it's a
  self-contained change to one repo, and says why when it isn't.

## Iconography

Rail-yard imagery, used where it carries meaning rather than as decoration:

- **Signal lights for session state:** green means running, amber means waiting on you, red
  means failed, and dim means idle or done. Each state also has its own shape (a turning arc, a
  question mark, an exclamation mark, a plain dot), so a light reads without telling colours apart.
  They read at a glance in the sidebar and in Sketchybar.
- **Tracks for the session tree:** an effort is a track, and the orchestrator branches into
  child sessions and sub-agents at switch points. Messages between sessions draw as links along
  the track.
- **Points (a track switch) for the app icon:** two rails splitting from one.
- **Turntable or roundhouse for parked sessions,** and a **departure board** for the "Today"
  pane (PRs, reviews, digest).

## Later ideas

- An issue and PR board per effort (Pull Requests lanes).
- A daily Slack digest from a scheduled session, shown in a "Today" pane.

## Plan

0. **Spikes:** done. Child sessions, canvases, session resume,
   AHP-attached TUIs and MCP sign-in all work. Servers that need a sign-in need a button for it.
1. **v1 (built, 2026-11-20):** broker with the Resources guarantees above, windows with home
   efforts, session tree with signal lights and child rollup, switchyard's own chat view
   (streaming transcript, Queue/Steer/Stop, Autopilot/Interactive/Plan per message), cards for
   `ask_user`, forms and plan approval, canvas pane, MCP sign-in button, parking, Sketchybar
   borders and notifications. The real `copilot` TUI over AHP is deferred: the chat view covers
   v1, and AHP is experimental.
2. **v1.1 (built, 2026-11-20):** intervention metrics (#5), terminal sessions read-only with
   adoption (#3), effort home with a live PR/issue board and auto-linked PRs (#1), efforts from
   issue links (#4), pressure parking (#2), session menu, model picker, archive, ⌘K finder,
   runtime health restart, unit tests.
3. **Not built yet:** memory per switchyard session (MCP servers run under the shared runtime and
   can't be attributed to a session; would need a runtime per effort), an embedded `copilot` TUI
   over AHP, behavioral evals.
4. **Later:** orchestration niceties: "fan out these issues" spawns children into the tree, and
   handoff/compact buttons.
