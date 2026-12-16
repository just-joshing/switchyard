<img src="src/ui/icon.svg" width="96" height="96" alt="Switchyard icon: a railway turnout with a green signal lamp">

# switchyard

A workspace for Copilot CLI sessions, built around conversations. Each piece of work is one
conversation, from a quick question to a two-week NAS move. You say what you want in one box, and
there's nothing to name, file or tidy: Switchyard tags each conversation with a topic, lists them
by what wants you, and lets finished ones leave on their own.

It's built for working on your software factory rather than the software it produces: hand over a
task once, stay out of the loop until there's a result or a real decision, and treat every
intervention as something the factory should learn to prevent.

## Using it

### The list

The window is one list with the open conversation beside it.

- **The box at the top** ("What do you want done?", ⌘N) starts a conversation. Enter sends, and
  pictures can be pasted, dropped or 📎-attached. The model, effort and context last picked under
  any message box are what it starts with.
- **The list** groups conversations by what wants you: **Needs you** (a question's choices are
  buttons right in its row, so most answers are one click), **Finished** (bold with a blue dot
  until you open it), **Working**, **Kept** and a folded **Done**. Each row has a signal light, its
  title, its topic chip and a status line from the broker: what it's doing, or the next thing it
  waits on (a shell, a PR's checks or review, a watch, the next scheduled check, a cloud task, memory).
- **A conversation stays live while anything it made is still moving**: an open PR, a deploy, its
  goal not yet met. Once nothing is left and you've read it, its row offers **Close** (it and its
  helpers) or **Keep** (it moves to Kept) for an hour. Ignore that and it folds into Done, and
  leaves the list a week after you last looked at it. Nothing is deleted: ⌘K still finds it, and a
  message reopens it. Idle conversations park themselves after 30 minutes and resume from disk on
  their next message.
- **Helpers stay inside their conversation.** Workers a lead starts and sessions a conversation
  starts with `create_session` don't get rows of their own. Their questions and status show on the
  conversation they work for, and a "▸ 2 helpers working" line in its chat opens each one.
- **Landing spots** sit above the list: the [add-ons](#add-ons), each a small button with its icon,
  name and the number waiting there. One opens full-window at `/a/<id>`: a pinned Page, an add-on's
  own page, or its list of items with their buttons. Sessions offer to build a landing spot when you
  keep asking for the same kind of help, and ask first before one that starts a new kind of thing,
  such as tracking a habit.
- **✦ Switchyard got better**: on mornings after a run changed things on its own, such as the
  nightly self-improvement run, one row sits under Finished with a count. It opens `/better`: each
  change with why it was made, its links, and an **Undo** that starts an autopilot session to revert
  it. Once read, the row moves to Done for a week. Quiet nights have no row (see
  [Improvements](#improvements) for how a run reports).

The foot of the list opens **Search** (⌘K), **Automations** and **Settings**. Search finds
conversations, open and closed, and the PRs, issues, docs, Pages and files they made; each hit says
which conversation it's in, and Enter opens it there. Settings holds this browser's theme and
animation, and the broker's switches: quiet hours, waiting for memory, keeping the Mac awake,
keeping Claude's cache warm, starting long conversations fresh, pulling updates, cleaning up
worktrees and desktop notifications. A new install starts with quiet hours, cache warming, pulling
updates, worktree clean-up and notifications off; one from before those defaults keeps what it had. At the
foot's right, a small button shows the Mac's memory as a bar, turns amber when memory is tight or a
restart waits on an unanswered question, says **Update** when this window has newer files, and
carries ✦ and a count for [What's new](#whats-new). Beside it, `! 4` lists the notices from
`notices.d` scripts in the worst one's colour.

### A conversation

Opening a row shows the conversation at `/s/<id>`.

- **The chat** streams live, with each run of tool calls folded into one line you can open. A
  conversation that started fresh (below) shows its earlier messages above a "Continued with a fresh
  context" line.
- **The message box** sends. While the agent works, ↵ steers it at its next step and ⌃↵ queues for
  after the run, and **Stop** stops it. Messages on their way show dashed, and
  one queued can be taken back into the box. Pictures go in as thumbnails with an `[image: name]`
  marker; other files and folders go in as their path, which the broker finds by name, size and
  modified time. Unsent text and pictures are kept per conversation. The button under the box
  names the model, effort and context in use and changes them.
- **Slash commands**: typing `/` lists the CLI's commands and your skills, and past a command's
  name its choices; ↑↓ move, Tab completes, Enter runs a whole one. Switchyard adds `/exit` (or
  `/close`), `/restart`, and `/every` and `/after` for scheduled prompts.
- **Questions** (`ask_user`), forms, plan approvals and tool permissions are answered in the chat,
  or from the row in the list. The "(Recommended)" choice is marked, and a form's Submit waits for
  its required fields. A low-stakes question can name its own default: one ending `If no answer by
  9:30 AM, I'll go with "Skip".` (a clock time, "in 2 hours", or an ISO time, within a week; the
  answer one of its choices) is answered with it at that time, marked "Auto-answered by Switchyard",
  and the agent is told nobody chose it.
- **Autopilot** approves tool use by itself; Interactive and Plan ask first, as a card with Allow and
  Deny (a note with Deny says what to do instead).
- **Canvases** open beside the chat. **Choices** shows a few options side by side (SVG, small HTML or
  images on disk) and your pick arrives as your message, answering the open question when there is
  one; it can also ask the same thing of every option (Yes / No / Not sure) and send all your answers
  at once. **Page** builds a page from blocks: markdown, a sortable table, a board, a form, images,
  free HTML with scripts for charts and diagrams, and a live local page. Its free HTML runs walled
  off from Switchyard's API. The session note asks agents to put tables, plans, status and diagrams
  on a Page rather than in chat.
- **The panel on the right** shows the goal (its done-when, steps and decisions) and **Made here**:
  the PRs and issues (with their state and next step), docs and threads, Pages, boards and files the
  conversation and its helpers made or were handed. Below a full laptop width the panel folds under
  Details, and at 800 px or less the list and the conversation are separate screens.
- **Files**: a local path in a message becomes a link once the file is there, and opens a preview
  over the chat (pictures, video, PDFs, web pages, Markdown and text) with Open, Show in Finder and
  Copy path. A conversation reaches only files its own messages name.
- A strip under the header lists the conversation's watches and `/every` or `/after` prompts, each
  with **Stop**.

### Topics and windows

- **Topics**: a new conversation tags itself (NAS, Money, Switchyard) with `set_topic`, reusing an
  existing topic when the name matches (`nas` lands on `NAS`). Helpers show their conversation's
  topic. Click a chip to change the topic, or to **Open NAS in its own window**. `GET /api/topics`
  lists them, and `PATCH /api/sessions/<id>` with `{topic}` changes one.
- **A new message finds its conversation.** Before answering, a new conversation checks the open
  ones and those that finished in the last two weeks. If one is doing the same task it hands your
  message over (`file_session`'s `continueIn`) and closes, reopening a finished one with its history.
  The conversation it went to shows "Added to <title> · Keep separate", or "Reopened <title> · Start
  fresh"; either button gives the message its own conversation again
  (`POST /api/sessions/<new id>/separate`). Otherwise it files itself under the active goal it
  serves (handing the task to that goal's lead if it has one), starts a new goal for bounded work, or
  stays loose for a quick question or ongoing work its topic covers.
- **Windows are views of topics.** The list window (`?window=all`, and any name that isn't a topic
  window's) shows everything no open topic window does. A topic window (`?window=topic-nas`) shows
  only that topic; put it on whichever AeroSpace space you like. Every window shows what needs you,
  from every topic, and keeps the conversation you're reading, and any you started there, until
  they're done. Closing a window loses nothing: its conversations show in the list window again.
  With only topic windows open, the first one opened shows the rest.
- **Links**: `http://127.0.0.1:7340/s/<id>` opens a conversation. Opened outside a Switchyard
  window, say from a link in chat, it shows in the window showing its topic, else the one it was
  started in, else the list window, and focuses it (`owningWindow` in `src/ui/links.ts`); with none
  open it opens a list window. `/next/...` addresses from before redirect to the same place, and
  `/e/<effort id>` opens the effort lead's conversation.
- `switchyard open` focuses the list window, or opens it (bind it to a key, e.g.
  `alt-shift-enter = 'exec-and-forget <clone>/bin/switchyard open'` in AeroSpace). `switchyard open
  NAS` does the same for the NAS topic window.
- **Sketchybar** puts a dot on a workspace's pill: amber when a conversation there needs you, red
  when one failed, blue when a background result waits for your next message, green when one is
  running. A conversation counts on the workspace of the window that owns it, and follows that window
  when you move it.
- **Quiet hours** (Settings; weekdays 17:30–08:30 and all weekend once you turn them on) keep Sketchybar
  from showing amber and blue, except for a conversation you messaged in the last 10 minutes.
  Switchyard sends no desktop notifications unless you turn them on in Settings: what needs you shows
  in the list and in Sketchybar.
- **On the phone** (over Tailscale, see [Setup](#setup)) it's one window with everything, and a
  1Password value a command waits for comes up as a card over whatever's showing.

### What runs underneath

- **Goals, leads and decisions** are machinery you don't manage. A goal says what a piece of work is
  for and when it's done, with steps that sessions tick off without waiting for you between them. Its
  lead is the conversation you type to; it does small work itself and hands anything longer, or
  anything that can run alongside, to workers (`create_session`). Workers' questions go to the lead
  first: it answers what the goal, decisions or your instructions settle and asks you the rest, and
  a question it leaves reaches you after 10 minutes. When a worker finishes, the lead checks the
  result and pastes its reply word for word. A decision is something settled that every session on
  the goal should follow: your answers to questions and plans are recorded by themselves, and
  sessions record what you settle in conversation (`record_decision`). Each session gets the goal
  and the last 15 decisions in its instructions, and one that was working while they changed hears
  what changed with its next message. Decisions live in `decisions.jsonl` in the state folder. An
  effort from before topics that held many unrelated conversations keeps its decisions to each
  conversation's thread, except ones marked as reaching its whole topic.
- **Sessions report back by themselves.** A session hears from the ones it started each time one
  ends a turn (its reply, whole up to 12,000 characters; `GET /api/sessions/<id>/reply` returns all
  of it) and when one asks a question, without booking checks. A report for a session still in a
  turn waits on disk until the turn ends. `child_questions` and `answer_child_question` let it
  answer a question its task already settles; you still see the question and can answer it first.
- **The next cheap step**: the session note tells agents to take an obvious, cheap, easy-to-undo next
  step (a fix on a branch, a PR, a draft, a follow-up check) in the same run instead of offering it,
  to build their pick of two good options and ask about the other, and to end each turn on a "Next:"
  line. They still ask before anything costly or hard to undo.
- **Waiting for memory**: starting or resuming a session waits while memory is tight, so the Mac
  never runs out (see [How it works](#how-it-works)). A held start shows
  as "queued for memory" and goes by itself once there's room.
- **Fresh contexts**: a conversation that runs for days would otherwise be compacted again and again,
  losing detail each time. Once its context is 60% full (`SWITCHYARD_FRESH_AT`), or it has been
  compacted twice, it starts fresh at its next quiet moment: the agent writes a handover, its
  `fresh_context` call clears the context in place, and the new window starts with the handover plus
  the goal, steps, decisions, topic, Made here, helpers, schedules and watches. It's the same session,
  so links and reports carry on.
- **Background work**: a session whose turn ended while its sub-agents or shell commands still run
  says what it's waiting on. When background work finishes after the run, the row says the result is
  waiting; a conversation set to wake (automation runs are) gets a message from Switchyard instead, at
  most three times an hour. While a Claude session waits on its own background work, Switchyard
  checks back every 4 minutes (`SWITCHYARD_CHECK_BACK_MINUTES`) for up to an hour, so its prompt cache
  doesn't lapse. Models whose cache lasts 30 minutes or more don't get check-backs.
- **Schedules and watches**: `/every 15m <prompt>` and `/after` run while the session is live, so a
  restart resumes any session that has them, and a run the Mac slept through goes once you're back. A
  **watch** is a status check run as a script instead: `POST /api/sessions/<id>/watches` with
  `{"name", "command", "every": "10m", "wake": "change", "until": "<regex>"}` (`wake` "details"
  ignores changes to the first line alone, and "failure" wakes only on a failure). Its first output
  line shows under the header, the model isn't called, and the session gets a message only when the
  output changes, the command fails, or it matches `until`, which ends the watch.
- **Worktrees can clean themselves up** (Settings, Clean up worktrees). Once every PR a conversation and its helpers opened is merged or
  closed and nothing in it is working, Switchyard removes those PRs' worktrees with `git worktree
  remove` and deletes the local branch. It keeps any with uncommitted changes, work not on GitHub,
  commits past the PR, or a session working in it, and only touches worktrees inside
  `~/src/worktrees/`. The conversation gets a line like "Cleaned up 2 worktrees; kept 1 (uncommitted
  changes)".
- **Automations** are sessions Switchyard starts by itself: on a schedule, when new files land in a
  folder, or when a GitHub search has new results. Each run is an ordinary conversation, so it shows
  under Needs you when it asks something. The Automations page lists each one with its trigger,
  state, next run and history, with Run now and Pause, and describing a new one there starts a session
  that writes it (see [Automations](#automations)).
- **Cloud sessions**: `"cloud": "owner/repo"` in the sessions API starts a session in a Copilot cloud
  sandbox on that repository instead of on this Mac. It reads like any other conversation, and its
  header links to the task on GitHub. The sandbox has your cloud-published skills and instructions
  but none of this Mac's files, MCP servers or 1Password, and closing the conversation deletes it.
- Sessions load what the CLI does: plugins and their canvases, MCP servers, skills and hooks. When
  instructions, skills or hooks change on disk, open sessions load them again once they're idle.

### Improvements

A run reports what it changed with `POST /api/improvements`:

```json
{ "run": "self-improve nightly 2026-12-17",
  "items": [{ "what": "One line: what changed", "why": "The interventions or evidence behind it",
              "links": [{ "label": "PR", "url": "https://github.com/owner/repo/pull/12" }],
              "undo": "https://github.com/owner/repo/pull/12" }] }
```

`undo` is the GitHub commit or pull request to revert; leave it out when there's nothing to revert.
A run that changed nothing posts nothing. Reports are kept in
`~/.local/state/switchyard/improvements/`, one file each, until 30 days after they're read.

To find new Copilot features to build on, a run reads `GET /api/copilot`. It gives the newest
installed Copilot CLI (whose bundled SDK Switchyard uses), the one the broker's SDK is linked from,
the runtime's, and the last version reviewed. When the newest hasn't been reviewed, `whatsNew` lists
its release notes since then, fixes left out, and the SDK RPCs, session events and session options
it added, each marked `used` when Switchyard's source seems to use it already. `?since=<version>`
compares against another installed version instead. Once done, the run posts
`{"reviewed": "<version>"}` to `POST /api/copilot`, which keeps that version's SDK API in
`~/.local/state/switchyard/copilot-review.json` to compare the next one against.

## How it works

`switchyard serve` is a broker: a Node process that serves the UI on `http://127.0.0.1:7340` and
runs every session through the Copilot SDK bundled with the CLI. The sessions themselves live in a
single Copilot runtime (`copilot --headless`) that a separate, long-lived process owns: the runtime
host (`src/host/`). Windows are Edge app windows. Closing a window ends nothing.

The broker can restart without ending sessions or cutting off their turns. The runtime ends a session
once the connection that opened it closes, so the host holds that one connection for as long as the
runtime lives and passes it through to whichever broker is attached, on a loopback port with a token.
When a broker restarts:

1. The old broker exits. The host keeps the runtime and every session running, mid-turn or not, and
   holds anything they ask meanwhile: an `ask_user` question, a plan to approve, a permission request.
2. The new broker finds the host through `runtime.json` in the state folder and attaches to it.
3. It resumes each session the last broker had open. Resuming an open session doesn't interrupt it.
   The session's view is rebuilt from its `events.jsonl`, and the host passes on whatever is still
   waiting for an answer, so the question card shows again and can be answered.

Sessions the runtime doesn't have open resume from Copilot's own session store when they're next used.

A cloud session runs in a GitHub-hosted sandbox, not in the local runtime. The runtime reaches it over
the Mission Control relay (its experimental `remoteHosts` API, which speaks the Agent Host Protocol),
and `src/broker/remote.ts` turns the sandbox's events into the session events the rest of Switchyard
reads. The SDK's own `createSession({ cloud })` can't be used: it needs a remote session manager
that only the terminal CLI sets up. The broker keeps a cloud session's history in `remote/<id>.jsonl`
in the state folder. Reconnecting after a restart or a park replays the sandbox's history, and events
already in that file are skipped.

The broker keeps a list of what each conversation made, including its helpers' work (sessions it
started, and for a lead, the ones it took on): PRs and issues it opened, PRs, issues, Slack threads
and Notebook docs you pasted into it, its effort's links, its Pages and Choices boards, and files it
created outside `~/src` or kept in its session's `files/` folder. It reads only new history every
minute, and keeps where it got to in `made.json` in the state folder. `GET /api/sessions/<id>/made`
lists them, with each PR's and issue's state and each open PR's checks and next step, and each
session's summary carries `made`, the count. A Page or Choices board comes with the `instanceId`
that `POST /api/sessions/<id>/canvas-reopen` takes. `GET /api/search?q=` finds conversations, open
and closed, and anything they made, by title, URL or PR number (`123`, `#123`, `repo#123`). Each
hit names the conversation it belongs to.

The broker is careful with memory, since it shares the Mac with other sessions, calls and browsers:

- Starting or resuming a session waits while memory pressure isn't normal or the Mac has under 30%
  of its memory left to hand out before it starts compressing. That covers the box above the list, the
  sessions API, `create_session` and automation runs, so an agent doesn't need its own memory check
  before starting one. Nothing already running is stopped or paused.
  - A held start is queued, not refused. One asked for with a prompt is listed straight away, its
    row marked "queued" (`queued` in its summary, with the memory reading when it was
    held), and the request returns. One `create_session` asked for holds that call until it starts.
  - Held starts go in the order they were asked for, each after two good readings in a row (5
    seconds apart), so one start shows what it costs before the next goes. The broker log has a line
    for every hold and start.
  - After 30 minutes in the queue, the session that asked for it hears why, once, and the start keeps
    waiting.
  - To turn the gate off, `PATCH /api/settings` with `{"memoryGate": false}`, or start the broker
    with `SWITCHYARD_MEMORY_GATE=off`. Held starts then go at once.
- The runtime host doesn't outlive its use: with no broker attached for 10 minutes
  (`SWITCHYARD_HOST_IDLE_MINUTES`) and no session working, or for 12 hours whatever is working, it
  stops the runtime and exits. A session that's only waiting on your answer doesn't count as working.
- A broker that starts attaches to the host it finds, and replaces it only if it doesn't answer at
  all; one that answers with an error is left alone, with its sessions. Anything else the broker
  starts is killed with it.
- While any session works (a turn, a sub-agent, an automation run or a background command), it holds
  `caffeinate -i`, so the Mac doesn't idle-sleep; the display still can. It lets go 5 minutes after
  the last work stops, and never holds while nothing runs. A broker that restarts while sessions work
  leaves a 2-minute `caffeinate` behind to cover the gap until the next broker holds its own.
  **Keep the Mac awake** in Settings turns it off.
- The runtime runs with desktop notifications off; Switchyard's list shows what needs you.
- The runtime runs from its own copy of the copilot executable, in `copilot-bin/` in the state
  folder. Copilot updates itself by rewriting that file, and Computer Use's helper rejects a
  runtime whose file has changed under it.
- Sessions use Computer Use through a `computer_use` tool, and their own Computer Use tools are
  hidden. The helper treats a copilot started with `--headless` as a relay for another program and
  trusts it only under a GitHub- or Microsoft-signed parent. Otherwise it asks you to approve
  `node` in a macOS dialog, and forgets that once it idles out. So `computer_use` hands each task
  to a `copilot -p` run that has only the Computer Use tools; the helper trusts that run as
  GitHub-signed copilot, with no dialog, and node gets no trust. Each session's calls resume one
  inner session on the session's model, so a later task remembers earlier ones (window bindings
  don't survive, so it finds windows again), and the tool card shows each step as it runs.
- While memory is tight it parks the session idle longest. The status button at the foot of the
  list shows memory in use (it turns amber when memory is tight, or when a restart waits on a
  question you haven't answered), and clicking it shows the meter: memory in use as
  Activity Monitor counts it, and the footprint of switchyard's own processes and of other Copilot
  processes. It names the Mac's biggest process when memory is tight or one process passes 3 GB;
  for an Edge tab or window, Edge's Task Manager (More tools) matches the pid to a page.
- If the runtime stops answering, it's replaced and sessions resume from disk.
- Only top-level sessions can create sessions (`SWITCHYARD_MAX_DEPTH`, default 1), so one
  orchestrator can't set off a chain of spawns.

See [docs/design.md](docs/design.md) for the design, including why it's built on this stack.

[docs/rethink.md](docs/rethink.md) says how Switchyard moved from its first, effort-based interface
(tagged `classic`) to this one, and why.

## Setup

New to Switchyard? [docs/getting-started.md](docs/getting-started.md) installs it on a clean Mac, walks
through a first task and points to starter files in [examples/](examples).

Needs macOS, Node 24+, Copilot CLI (run once so it unpacks its SDK), Microsoft Edge
(or Chrome, Brave or Chromium; set `SWITCHYARD_BROWSER` to pick one) and `gh`. Aerospace and Sketchybar are optional.

```sh
npm install
./bin/switchyard doctor        # checks Node, the Copilot CLI and SDK, gh, a browser; says how to fix what's missing
./bin/switchyard install       # LaunchAgent: the broker starts at login and restarts if it crashes
ln -s "$PWD/bin/switchyard" ~/.local/bin/switchyard
```

Commands: `switchyard open [window | topic] | serve | status | stop | restart [--runtime] [--now] | install | doctor | migrate [--dry-run] [--reverse]`.

`install` also builds `~/Applications/Switchyard Broker.app` (needs Xcode's command line tools) and
the LaunchAgent starts the broker through it. macOS only lets a process reach the local network if
the app responsible for it is allowed to, and without this launcher that's Homebrew's `node`, which
macOS can't ask about. So Homebrew tools in sessions got `No route to host` for LAN addresses while
Apple's `/usr/bin` tools worked. Allow Switchyard Broker when macOS asks, or under System Settings ›
Privacy & Security › Local Network. The grant lasts only while the launcher runs, so it restarts the
broker itself rather than leaving that to launchd.

Switchyard Broker also needs Full Disk Access: System Settings › Privacy & Security › Full Disk Access,
then +, ⌘⇧G and `~/Applications/Switchyard Broker.app`. Without it macOS blocks sessions from reading
other apps' data folders. `op` (1Password CLI) then fails with `No accounts configured for use with
1Password CLI` even with the 1Password app's CLI integration on, and `op account list --debug` shows
`settings.json: operation not permitted`. The grant takes effect straight away, with no restart.

Both grants belong to this exact build of the app. When `install` rebuilds it (after a change to
`launcher/`), allow it again in both lists. Its icon is `launcher/Broker.icns`, made by
`scripts/build-launcher-icon.sh` from `src/ui/icon.svg` and `launcher/badge.svg`.

To give windows a title bar in the theme's colour, install Switchyard as an Edge app once: open
`http://127.0.0.1:7340/` in a normal Edge tab and pick ⋯ › Apps › Install Switchyard (a Switchyard
window hides Edge's Install button). From then on Switchyard opens its windows as that app. Windows opened
before the install keep Edge's grey bar until you reopen them.

To use Switchyard from your phone, put both devices on your tailnet and run
`tailscale serve --bg 7340` on the Mac once (the first time, Tailscale gives a link to turn Serve on for
the tailnet). If your tailnet policy limits what devices may reach, add a grant from your devices to
the Mac's tailnet address on `tcp:443`; without one Tailscale drops the connection and the phone shows
`ERR_CONNECTION_REFUSED`. Then open `https://<mac>.<tailnet>.ts.net/` on the phone. Nothing opens on the
router, and the broker still listens on loopback only: Serve forwards to it. The broker takes that
address only from the account that owns the Mac in Tailscale. It reads the Mac's tailnet name and
owner from `tailscale status`, and checks the `Tailscale-User-Login` header Serve sets on each request.
Anyone else on the tailnet, or anything that comes in through Funnel, is turned away. On a phone-width
screen the list and the conversation are separate screens, and the phone's Back gesture goes back to
the list. On a touchscreen Enter adds a line; Send sends. A Page's live view of a page on the Mac (a url block
for `127.0.0.1` or `localhost`) reaches the phone through a relay in the broker, on port
`SWITCHYARD_PORT + 1`, served from a second HTTPS port so the relayed page can't act as Switchyard:
run `tailscale serve --bg --https=8443 7341` once, and let your tailnet policy allow `tcp:8443` to
the Mac as well. The relay only opens addresses a Page shows, each under a random link. A page opened this way isn't one of the Mac's windows, so
it doesn't take links or follow workspaces.

**Secrets from the phone.** A command on the Mac that needs a password nobody may be there to
approve can ask Switchyard for it: `POST /api/secret-requests` with `{"ref": "op://vault/item/field",
"sessionId": "<the asking session, if any>", "label": {"vault": "…", "item": "…", "field": "…"}}` on
loopback, the label optional. Only a command can ask, not a page or another device. Each window on another device,
the phone's over Tailscale, shows a card over everything that names the session and the reference
(with the label's names, when given, above it), with a password field. Windows on the Mac itself
show no card, since 1Password asks there. Fill it (a password manager's autofill keeps it off the
clipboard) and press Send value, or Decline. The value goes back only in the waiting command's HTTP
response: it isn't stored, logged, broadcast or added to any session. The card is for one
reference, takes one answer and expires after 5 minutes; a second answer, or one for another
reference, gets a 404. A wrapper around `op` can open a card every time it asks 1Password and take
whichever answers first.

### What's new

**What's new** (✦ in the status button at the foot of the list) lists Switchyard's commits since you last looked in this browser,
newest first: each one's subject and first paragraph, and any before and after renders of it side
by side (click one to enlarge). A ✦ button with a count shows once there's something new, after an update is pulled or
the broker restarts onto new code; after you've read them, the status button's popup still opens it with the newest few. If this window
hasn't reloaded onto the new version yet, the panel says so and offers the reload. Agents that land a UI change save its renders as images in
`~/.local/state/switchyard/changes/<full commit sha>/`, outside the repo; names like
`1-before.png` and `2-after.png` set the order and the caption.

Updates mostly apply themselves. With Pull updates on in Settings (off for a new install, on for one from before the
setting existed), the broker pulls its clone's upstream when it starts and then hourly, fast-forwarding only, and skipping a clone with uncommitted changes or commits of its own. Each time, and before
the broker starts, it runs `npm install` if `package-lock.json` changed since the last install that succeeded, so one that
failed offline is retried. When files under `src/ui/` change (say, after a pull), each
window reloads itself once you've been in another window or app for a few seconds, so you come back to the new
version. It holds off while a reload would lose something: text typed outside a message box or a question's answer (a canvas form
included), an open dialog, a thread scrolled back from its end, or a message still on its way. Until then the status
button shows an Update mark that offers the reload and says what's holding it off; reloading (or ⌘R) keeps unsent text, half-typed answers and pictures. When `src/broker/` changes,
the broker restarts straight away, waiting only for sessions being started or messages on their way;
running sessions carry on and windows reconnect. The broker compares file contents, so a `touch` doesn't restart it.
To see whether a broker update is live, `switchyard status` (and `commit` in `/api/state`) names the commit checked out when
the broker started, as does its `serving` line in the log. A `src/ui/`-only update doesn't restart the broker, so that can trail `HEAD`. When a newer Copilot CLI is installed or `src/host/`
changes, a second runtime starts beside the first, on the new CLI and host code, and the broker
restarts onto it. New sessions, and idle ones resumed by a message, start there. Sessions still
busy in the old runtime finish there; each one moves over (parked in the old, resumed in the new
from its history, its schedules set up again) once it's idle, and the old runtime stops once it
holds none. A detached command a session started keeps running when the session moves and when the old
runtime stops (a runtime started before Switchyard could spare them stays until they finish). A session that has waited 30 minutes on a question in an old runtime
(`SWITCHYARD_QUESTION_MOVE_MINUTES`) moves anyway: Switchyard stops the turn, moves it, and has the
agent ask the same question again. Another update can hand over while earlier runtimes are still
retiring, so several can run at once. `/api/state` lists them, and what's left in each, as `oldRuntimes`.
A handover needs memory to spare (the same 30% check) and the
same SDK protocol in the new CLI and every runtime still running; otherwise the runtime
restart waits until no session is working, waiting on a question, or 20 seconds past a sub-agent
finishing, trying again each minute in case memory frees up. The status button says what it's
waiting for, and idle sessions resume from disk on their next message.
`switchyard restart` (or `/restart` in a session) restarts the broker the same way by hand;
`--runtime` restarts the runtime too, once nothing is working; `--now` restarts both at once and
cuts off whatever is running. `switchyard stop` stops the runtime with the broker. `npm run check`
type-checks and `npm test` runs the unit tests.

`switchyard migrate` moves existing state to topics, once, and never runs by itself. Each area
becomes a topic (an existing topic that fits its name, else the area's name) and every open
top-level conversation in it, or in a goal under it, is tagged with it; a goal with no area gets a
topic that fits its name, if any does. A conversation that already has a topic keeps it, and helpers
show their conversation's. Open conversations in met or dropped goals are marked read, so they fold
into Done; the main window's record becomes `all`, the list window's. Scratch, Automation
runs, efforts, goals, leads and `decisions.jsonl` stay as they are. `--dry-run` prints every change
and writes nothing. A real run first copies `state.json` and `decisions.jsonl` into
`migrations/topics-<time>/` in the state folder, with the list of changes, and writes `state.json`
atomically; with the broker running, it restarts the broker (sessions keep running) and the new
broker migrates before it loads the state. A second run does nothing. `--reverse` undoes the changes
it recorded, leaving any you made since, and the backup copies stay for a full restore by hand.

Every message you send is recorded in `~/.local/state/switchyard/interventions.jsonl` (task, steer,
queued, follow-up, answer, plus time spent waiting on you; an orchestrator's answer to its session's question is `agent-answer` and doesn't count as yours), so tooling that improves your setup can find what needed you most.
`node scripts/screenshot.mjs <url> <out.png>` captures the UI with headless Edge; with
`SWITCHYARD_UI=<worktree>/src/ui` it shows that worktree's UI on the running broker's data, and
`SWITCHYARD_ADDON=<id>=<folder>` shows that copy of an add-on's page on its real state; a trailing
`frame-eval=<js>` runs a script inside the add-on's page, which `eval=` can't reach. Add
`?window=all` to a conversation's address, or it shows the page that hands it to your own window.
Before landing a UI change, look at it at half- and third-screen widths, tab through it with the
keyboard, and keep text at 4.5:1 contrast and field borders and status lights at 3:1.

Notices come from each executable in `~/.config/switchyard/notices.d` (or `SWITCHYARD_NOTICES`).
A script prints a JSON array, empty when there's nothing to say:

```json
[{ "severity": "error", "title": "Backup job failed", "detail": "since Nov 26", "url": "https://…" }]
```

`severity` is `error`, `warning` or `info`; `detail` and `url` are optional. A script that fails,
takes over 30 seconds or prints anything else shows as a warning of its own.

A notice can bring its own page, for news that's a list of things to go through rather than one
line. Give it `items`, and its title in the notices list opens a page with each item, a before and after
row for each thing that changed, and the item's buttons:

```json
[{ "severity": "info", "title": "Photos: 2 albums differ from the backup",
   "columns": ["Backup", "Library now"],
   "actions": [{ "id": "rescan", "label": "Compare again" }],
   "items": [{ "id": "album-123", "title": "Summer 2019", "detail": "Albums", "url": "https://…",
               "rows": [{ "label": "cover", "before": { "image": "album-123/cover-saved.jpg" }, "after": { "image": "album-123/cover-current.jpg" } },
                        { "label": "labels", "before": "shared", "after": "shared, favorites" }],
               "actions": [{ "id": "expected", "label": "Expected", "tone": "primary" },
                           { "id": "revert", "label": "Revert", "confirm": "Put the backup back into the library?" }] }] }]
```

A button runs the same script as `<script> act <action id> <item id>` (no item id for the page's own
`actions`), with up to 10 minutes to finish and one action at a time per script. A page action with
`"selected": true` puts a tick box on each item that has a button with the same id, and runs
`<script> act <action id> <item id> <item id>…` once for all the ticked items. It can print
`{"message": "…"}` to say what it did, and a failure shows its last line of stderr beside the
button. Switchyard then reads that script again, so an item it no longer lists leaves the page. Only
buttons the script's latest notices offer can run. `tone` is `primary` or `danger`, `confirm`
asks before running, and `busy` is the button's label while it runs (`"Saving"` shows "Saving…").
A handled item stays in place with a tick and the message for 2 seconds before it leaves. A row's `before` or `after` is text, or a picture the script saved into the
folder `$SWITCHYARD_NOTICE_FILES` names (a png, jpg, gif or webp, by its path inside that folder).

A tool that starts a long-running local server can list it under Local servers by writing a JSON
file to `~/.local/state/switchyard/servers` (or `SWITCHYARD_SERVERS`) and deleting it when the
server stops:

```json
{ "name": "app.localhost", "url": "http://app.localhost", "check": "http://app.localhost/status", "session": "<session id>", "detail": "on a0a7d0d" }
```

Only `url` is required. Switchyard reads the folder when it changes and every 10 seconds, and
requests `check` (or `url`) each time: a 2xx or 3xx shows the server as running. `session` is the
Switchyard session that started it, and `detail` is a short note shown beside it.

### Themes

Settings lists every theme in `/ui/theme.css`, which the broker builds from `src/ui/theme.css`, the
built-in themes in `src/ui/themes/`, and your own: one CSS file each in `~/.config/switchyard/themes.d`
(or `SWITCHYARD_THEMES`). A file's name is its theme's id, without a `<layer>--` prefix as with
add-ons, and one with a built-in theme's id (say `daylight.css`) replaces it. Open windows reload when
a file there changes; after making the folder, `/restart` once so the broker watches it. Add-on and canvas pages load the same `theme.css`, so they wear your theme too.

Copy a built-in theme to start one. A theme is one rule for `[data-theme="<id>"]` that sets the
variables below. Anything it leaves out comes from Night yard (`night.css`), which also sits on
`:root`, so a light theme has to set every colour.

- `--theme-name`: what Settings calls it, in quotes.
- Surfaces: `--bg0` behind the conversation, `--panel0` behind the side lists, `--panel2` for
  buttons and cards, `--line` for borders, `--field` for the borders of text boxes, and `--sel` for
  the selected row.
- Text: `--text`, `--muted` for quieter text, `--dim` for parked sessions and off icons, and `--quote`
  for quotes in your messages.
- Signals: `--green` for working, `--amber` for waiting on you, `--red` for failed, `--idle` for an
  idle session's light, `--blue` for links, focus rings and the accent, and `--purple` for merged
  PRs and done issues.
- Tints: `--accent-bg` and `--accent-line` for your messages and a menu's current item, `--peer-bg`
  for messages from other sessions, `--warn-bg` and `--err-bg`.
- Buttons: `--primary` and `--primary-line` for the main button, `--stop` for an armed Stop, and
  `--on-solid` for the text on both.
- `--shadow` under menus and popups, and `--scrim` behind dialogs.
- Optional: `color-scheme: light` for a light theme, fonts (`--font`, `--font-head` for headings,
  `--font-mono`), corner radii (`--r1` to `--r3`), `--glow: 0` for signal lights that don't glow,
  and `--backdrop`, a background image behind the conversation.

### Add-ons

An add-on is a folder in `~/.config/switchyard/addons.d` (or `SWITCHYARD_ADDONS`), read every 30
seconds. A `<layer>--` prefix on the folder's name, as a tool that syncs several setup repos might add, is dropped from its id.

- `addon.json` (optional): `{"name": "Clutter", "icon": "🧹", "description": "…", "count": true}`.
  The icon is one emoji or a letter or two; without one the button shows the name's first letter.
- `index.html`: the add-on's own page. It's served from the folder with an origin of its own, so
  it can't reach Switchyard's API or storage, and it gets the theme's CSS variables and a small
  `switchyard` helper (`src/ui/addon-client.js`):
  - `await switchyard.state()` and `await switchyard.save({key: value})` read and change the add-on's state, a
    JSON object of up to 5 MB kept by the broker, so picks survive reloads and other devices see them.
    Each key replaces the old one and `null` removes it.
  - `switchyard.onState(fn)` hears every change, whoever made it.
  - `await switchyard.run(action, data)` runs `addon run <action>` with `data` as JSON on stdin and
    resolves to the JSON it prints.
  - `await switchyard.ask(text)` offers to start a session with that text, and resolves to whether you agreed.
  - `switchyard.file(path)` is the address of a file the script put in `$SWITCHYARD_ADDON_FILES`.
  Other files in the folder load by their relative paths.
  It also gets `src/ui/addon.css`, classes that look like the session list, so a page can match the
  app without copying its CSS. Each starts with `sy-` and does nothing until the page uses it:
  - `sy-label` for a section heading, with its count in a `.n` span.
  - `sy-tabs` around filter buttons, whose `aria-pressed="true"` marks the one picked.
  - `sy-list` and `sy-row` for rows. A row holds a `sy-light` and a `sy-text` with a `sy-title`
    and a `sy-line`. `sy-needs` puts the amber border on a row that waits on you.
  - `sy-light` for a state light, with `ok`, `needs`, `bad` or `info` (none is the quiet one).
    Give it `role="img"` and an `aria-label`.
  - `sy-chip` for a small tag, with `needs` or `bad`.
  - `sy-acts` around secondary actions, shown as quiet text with a dot between, like Close · Keep.
  - `sy-rec` on the button we'd pick, with a green border. `sy-clamp` cuts text to two lines.

  Amber means it waits on you, as it does in the list. Keep it off ordinary warnings.
- `addon`: an executable for the add-on's work. Without an `index.html`, `addon items` prints notices
  with items in the format above, and Switchyard shows them as the add-on's page; its buttons run
  `addon act <action> [<item>]`. Pictures in its rows are files in `$SWITCHYARD_ADDON_FILES`. It's read
  when the page opens, after each button and every 15 minutes.
  With `"count": true`, `addon count` prints the number on the button, every 5 minutes.

Every run gets `$SWITCHYARD_ADDON_STATE` (the state file, which a script or job may rewrite whole),
`$SWITCHYARD_ADDON_FILES` and `$SWITCHYARD_URL`, and runs one at a time per add-on, in its folder.
The number on the button is `addon count`, else the state's `count`, else how many items there are.
Something outside can change the state with `PATCH /api/addons/<id>/state` and `{"patch": {…}}`.

Turn off, in an add-on's header, stops it on this Mac without removing it: its landing spot stays
above the list, greyed out, with no count, and Switchyard runs none of its commands (no `count`,
`items`, `act` or `run`) until you turn it on again there, which reads its items and count straight
away. Its state is left as it is, and its folder is untouched; the setting lives in
`~/.local/state/switchyard/addons/.disabled.json` (or `PATCH /api/addons/<id>` with
`{"disabled": true}`). A job or automation that writes its state keeps running; pause that on the
Automations page.

### Automations

Each automation is a Markdown file in `~/.config/switchyard/automations.d` (or
`SWITCHYARD_AUTOMATIONS`): settings between `---` lines, then the prompt the run starts with.
Switchyard reads the folder every 30 seconds, so new and changed files apply without a restart.

```markdown
---
name: PRs waiting on me
cron: 0 9 * * 1-5
---
List the PRs where my review is requested, oldest first, with one line on each.
```

Give at most one trigger:

| Setting | Runs |
| --- | --- |
| `cron: 0 9 * * 1` | at those times, in local time (minute hour day-of-month month day-of-week) |
| `every: 6h` | that long after the last time (`m`, `h` or `d`; at least `5m`) |
| `watch: ~/Inbox` | when new files or folders appear at the top of that folder, listing them in the prompt |
| `github: is:pr review-requested:@me` | when a GitHub issue and PR search has new results, listing them |
| `run: ~/bin/slack-threads --unread` | when that command prints items it hasn't printed before, listing them |
| none | only with Run now |

Also optional:

- `effort`: the id of the effort runs go in; default `automations`, made when first needed.
  `effort: linked` puts each item's run in the open effort that links its URL, and anything else
  in `automations`. It needs `each: true` to matter.
- `each: true` (with `watch`, `github` or `run`): a run, and a session, for each new item instead of
  one for all of them. The prompt ends with "This run is for:" and the item; the session is named
  after it. New items from one check that share a `url` (two events on one PR, say) go to one run
  that lists them all.
- `notes: true`: every run is told to read and update
  `~/.local/state/switchyard/automations/<id>/notes.md`, so it can pick up where the last one left
  off (say, the last Slack message it scanned).
- `check: 15m` (with `run`): how often the command runs; default `5m`, at least `1m`.
- `limit: 10/day`: the most runs it starts in a day, by local time. Run now still works past it,
  and its runs count. Automations with `each: true` default to `30/day`; others have no limit unless they
  set one. Once it's reached, scheduled times are skipped and new files or results wait unseen, and
  the page says "Daily limit reached (n runs); resumes tomorrow". The next day's first check runs
  what waited.
- `model`, `reasoning` (effort level) and `mode` (`autopilot`, the default, `interactive` or `plan`).

A `run` command goes to `/bin/sh -c` in your home folder, with a minute to finish. It gets
`SWITCHYARD=1`, `SWITCHYARD_AUTOMATION` (the id) and `SWITCHYARD_AUTOMATION_STATE` (a private folder
it can keep state in). It prints a JSON array. Each item is a string, or
`{ "key": "...", "text": "...", "url": "..." }` where `key` says whether it's new, `text` goes in
the prompt (default: the key) and `url` is optional. The text lands in an autopilot prompt, so print
only text you trust, the way the `github` trigger lists only URLs. A command that fails, takes too
long or prints anything else shows its first line of errors on the page and runs again at the next
check.

- A run starts at most once per trigger. If Switchyard was stopped or the Mac asleep when a schedule
  came round, it runs once when it's back. A run that can't start shows on the page; files or
  results it was for are tried again 15 minutes later.
- While an automation's last run is still working or waiting on you, it doesn't start another;
  scheduled times in between are skipped, and new files or results wait for the next run. A `cron`
  schedule doesn't wait on runs that are only asking you something: its next time starts a new
  run, and the old ones stay open with their questions. Run now still waits for them. With
  `each: true`, runs for separate items don't wait for each other.
- With `each: true`, a run's session closes (as Close session does) an hour after it finishes, unless
  you've sent it a message of your own; answering its questions doesn't count. One that failed, waits on you or has a message queued stays in the list.
- At most 2 automation runs work at once (`SWITCHYARD_AUTOMATION_SLOTS`), and each waits for memory
  like any new session. A run waiting on you, or done, doesn't count. Items with no free slot wait
  for the next check.
- A new watched folder, search or command starts from what's there now. A new file waits one check (30
  seconds) before it counts, so a copy has time to finish. Searches run every 5 minutes and see the
  newest 100 results.
- Pause holds an automation on this Mac only; the file is unchanged.

Hooks run with `SWITCHYARD=1` in their environment. A hook that only brings the agent outside news
(say, a `sessionStart` hook adding server problems as context) can print `{}` when it sees that, and
leave the news to a notices script instead.

Settings are environment variables: `SWITCHYARD_PORT`, `SWITCHYARD_STATE` (default
`~/.local/state/switchyard`), `SWITCHYARD_SRC` (default `~/src`), `SWITCHYARD_MODEL`,
`SWITCHYARD_PARK_MINUTES`, `SWITCHYARD_MAX_DEPTH`, `SWITCHYARD_NOTICES`, `SWITCHYARD_AUTOMATIONS`,
`SWITCHYARD_AUTOMATION_SLOTS`, `SWITCHYARD_HOST_IDLE_MINUTES`, `SWITCHYARD_CHECK_BACK_MINUTES`,
`SWITCHYARD_QUESTION_MOVE_MINUTES`, `SWITCHYARD_MEMORY_GATE`, `SWITCHYARD_FRESH_AT`, `SWITCHYARD_COPILOT` (the
`copilot` to run), `SWITCHYARD_BROWSER` and `SWITCHYARD_LABEL` (the LaunchAgent's label, default `local.switchyard`).
