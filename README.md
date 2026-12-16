<img src="src/ui/icon.svg" width="96" height="96" alt="Switchyard icon: a railway turnout with a green signal lamp">

# switchyard

A workspace for Copilot CLI sessions, organised around efforts. It works as one main window, and
any effort, session or add-on can open in a window of its own to sit beside the app it's about,
which suits tiling setups like AeroSpace.

It's built for working on your software factory rather than the software it produces: hand over a
task once, stay out of the loop until there's a result or a real decision, and treat every
intervention as something the factory should learn to prevent.

An **effort** is a piece of work: a folder under `~/src/efforts/`, the sessions working in it, any
issues and PRs linked to it, a **goal** (what it's for and when it's done) and the **decisions** that
shaped it. Every session in the effort is told the goal and the decisions, so you hand over the
outcome once and don't answer the same question twice. **Scratch** always exists for one-off questions, and comes first in the
efforts list. Each effort is one row, with its sessions' lights rolled up and
counts of what they want from you: amber needs you, red failed, green working, blue unread. Only the
effort you're in lists its sessions, one line each: the ones that need you first, then the ones
working, then the rest by when they last did anything. Hover a row to see what that session is doing.
A session another one started shows nested under its creator until the creator is closed. A session
that finished while you were elsewhere stays listed, bold with a blue dot, until you open it. Goals
filed under an area show beneath it while you're in the area or one of its goals, always first and in
the same order, followed by one "N other sessions" row for the area's own sessions; each lists its
sessions indented beneath it while you're in it. Otherwise the area's row carries their status. New sessions start from **New session** at the top of the sidebar (⌘N) and file themselves.

The sidebar is an icon bar with a list beside it. The bar has a button per place: Waiting on you,
Efforts, Automations, Terminals and jobs (only while there are any) and Extensions. The list shows
the lit one's contents; Extensions fills the window with its page instead. A badge on each button counts what wants you
there in the color of the most urgent: amber for questions on Waiting on you, red for a failure, blue
for a result or reply you haven't read. Questions count only on Waiting on you. Going somewhere lights its button,
except that Waiting on you stays lit while you work through its questions. Switching to Waiting on you
opens the oldest question's session, unless the one on screen is asking too; Efforts takes you back. ⌘J opens the next session
that needs you or failed, and ⌘U the next new one.

Drag a bar button with the mouse to put it somewhere else, add-ons and fixed places alike, or focus
it and press ⌥↑ or ⌥↓. On a touchscreen, press and hold a button until it lifts, then slide it;
a quick tap still opens it and a swipe still scrolls. The broker keeps the order, so every window and pop-out on the Mac shows the
same bar and it survives reloads and restarts. A new add-on joins at the end. One you turn off or
remove keeps its slot for when it comes back. **Reset to default** under Icon bar order in Settings
puts everything back.

Each session shows as a row with a signal light, in a shape as well as a colour: a green dot with a
turning arc while it works (still, with Reduce Motion), an amber question mark when it needs you, a
red exclamation mark when it failed, and a plain dot when idle (green) or parked (dim); a cloud while
it waits on a cloud task. Sessions an orchestrator spawns sit under it on the track. A session's
running sub-agents show as "+1 agent" beside it until you open it, then as rows beneath it.

**A new UI is under construction at `/next`** (http://127.0.0.1:7340/next), built from scratch
around conversations rather than efforts. So far it has the box to start work (⌘N) and one list:
Needs you, with each question's choices as buttons in its row, then Finished, Working and a folded
Done. A worker's questions and work show on the conversation it works for. Each row's status line
comes from the broker: what it's doing, or the next thing it waits on (a shell, a PR's checks or
review, a watch's status, the next scheduled check, a cloud task). A conversation stays in Working
while anything it made is still moving or its goal isn't met yet. Once nothing is left and you've
read it, its status line offers **Close** (it and its helpers) or **Keep** (it stays in a Kept
section) for an hour. Ignore that and it folds into Done, and leaves the list a week after you last
looked at it. Today's UI stays at `/` until the new one replaces it. Its source is in `src/next/`.

Opening a row shows the conversation beside the list (`/next/s/<id>`): its messages streaming live,
each run of tool calls folded into one line, and a "▸ 2 helpers working: …" line that opens each
worker or sub-agent. The message box sends, and while the agent works ↵ steers it at its next step
and ⌃↵ queues for after the run; a queued message can be taken back into the box. Paste, drop or
📎-attach pictures, here or in the box that starts a conversation: each shows as a thumbnail with
an × and leaves an `[image: name]` marker in the text, and other files and folders go in as their
path. Pictures you sent show above your message. A file a message names becomes a link that
previews it over the chat (pictures, video, PDFs, web pages, Markdown and text), with Open, Show in
Finder and Copy path; a folder opens in Finder. Questions are
answered in the chat, forms included (Submit waits for the fields marked *, Decline says no), and a Page or Choices board the agent opens comes up beside it. The panel on
the right shows the goal (done-when, steps, decisions) and **Made here**: the PRs and issues (with
their state and next step), docs and threads, Pages, boards and files the conversation and its
helpers made or were handed, from `GET /api/sessions/<id>/made`. A Page or board there opens beside
the chat. The header shows the conversation's topic chip. When a new conversation handed its first
message to this one, a line at the top says "Added to <title> · Keep separate", or "Reopened
<title> · Start fresh" if this one had been closed; either button gives that message its own
conversation again and opens it. Below a full laptop width the panel folds under Details, and at
800 px or less the list and the conversation are separate screens. The button under the message box
names the model, effort and context in use and changes them; the last pick is also what new
conversations start with. Typing `/` lists the slash commands, the session's skills among them,
and past a command's name its choices (for `/model`, the models); ↑↓ move, Tab completes, and Enter
runs a whole one, as in today's UI. A strip under the header lists the conversation's watches and
`/every` or `/after` prompts, each with Stop. Some of today's UI stays out of `/next`, since it
went unused: `!` shell commands, the Shell panel, the list of copilot sessions running in a terminal,
and the Extensions page (add plugins through your layer's `plugins.txt` instead).

**Windows in `/next` are views of topics.** Click a row's topic chip to change its topic (pick one
or type a new one) or to **Open NAS in its own window**. That window (`/next?window=topic-nas`)
shows only NAS conversations; put it on whichever workspace you like, beside the NAS admin tab.
The first window (`/next`, or any other name) shows everything no
open topic window does, and says which topics have windows of their own. With only topic windows
open, the first one opened also shows the rest. Every window shows what needs you, from every
topic, and keeps the conversation you're reading, and any you typed in or started there, until
they're done. Closing a topic window loses nothing: its conversations show in the first window
again, and `switchyard open NAS` (or the chip) brings it back. With one window there are no window
names at all. A link or Sketchybar dot for a conversation goes to the open window
showing its topic, else the window it was started in, else today's main window, else the first
`/next` window (see `owningWindow` in `src/ui/links.ts`).

The foot of the list opens the rest:

- **Search** (⌘K) finds conversations, open and closed, and the PRs, issues, docs, Pages and files
  they made, from `GET /api/search`. Each hit says which conversation it's in. Enter opens it: a
  conversation in `/next`, a Page or board beside the chat that made it
  (`/next/s/<id>?canvas=<instanceId>`), a file's conversation, and anything else in a new tab. With
  nothing typed it lists the newest open conversations.
- **Automations** (`/next/automations`) lists each automation with its trigger, state and last run,
  which opens that run's conversation. Run now, Pause, and its file, prompt and earlier runs are
  there, and the box at the top starts a session to set up a new one.
- **Settings** (`/next/settings`) holds this browser's theme and animation, and the broker's
  switches: quiet hours (Sketchybar holds off its amber), waiting for memory, keeping the Mac awake
  keeping Claude's cache warm, and starting long conversations fresh. They're the same settings today's UI changes. `/next` sends no
  Mac notifications and no phone pushes: what needs you shows in the list, in Sketchybar, and in the
  chime a session plays before an approval prompt.

At the foot's right, a small button shows the Mac's memory as a bar and figure. It turns amber when
memory is tight or a restart waits on a question you haven't answered, says **Update** when this
window has newer files or the broker newer code (it reloads itself once you've been in another
window for a few seconds, unless that would lose an answer, a message on its way, or a picture
too big to keep), and carries ✦ and a count for what's new. It opens memory details, a waiting restart,
the reload, the local servers sessions started, and **What's new** with each change's renders.
Beside it, `! 4` lists the notices from `notices.d` scripts in the worst one's color; one with items
opens its page.

On the phone (over Tailscale) it's one window with everything, and a 1Password value a command waits
for comes up as a card over whatever's showing.

On mornings after a run changed things on its own, such as a nightly self-improvement run, one
**✦ Switchyard got better** row sits under Finished with a count. It opens `/next/better`: each
change with why it was made, its links, and an **Undo** that starts an autopilot session to revert
it (in a worktree, tested, and landed the way that repository takes changes). Once read, the row
moves to the Done fold for a week. A run reports with `POST /api/improvements`:

```json
{ "run": "self-improve nightly 2026-12-17",
  "items": [{ "what": "One line: what changed", "why": "The interventions or evidence behind it",
              "links": [{ "label": "PR", "url": "https://github.com/owner/repo/pull/12" }],
              "undo": "https://github.com/owner/repo/pull/12" }] }
```

`undo` is the GitHub commit or pull request to revert; leave it out when there's nothing to revert.
A run that changed nothing posts nothing, so quiet nights have no row. Reports are kept in
`~/.local/state/switchyard/improvements/`, one file each, until 30 days after they're read.

To find new Copilot features to build on, a run reads `GET /api/copilot`. It gives the newest
installed Copilot CLI (whose bundled SDK Switchyard uses), the one the broker's SDK is linked from,
the runtime's, and the last version reviewed. When the newest hasn't been reviewed, `whatsNew` lists
its release notes since then, fixes left out, and the SDK RPCs, session events and session options
it added, each marked `used` when Switchyard's source seems to use it already. `?since=<version>`
compares against another installed version instead. Once done, the run posts
`{"reviewed": "<version>"}` to `POST /api/copilot`, which keeps that version's SDK API in
`~/.local/state/switchyard/copilot-review.json` to compare the next one against.

Above the list sit **landing spots**: the [add-ons](#add-ons) as small buttons, each with its icon,
name and the number waiting there. One opens full-window at `/next/a/<id>`: a pinned Page, an
add-on's own page, or its list of items with their buttons. Sessions offer to build a landing spot
when you keep asking for the same kind of help, and always ask before one that starts a new kind of
thing, such as tracking a habit.

## Using it

- **Leads**: each goal and area has one lead, the conversation you type to there. Clicking the
  effort opens it, listed first in the effort's sessions with a "lead" mark and the effort's name.
  The lead does small and step-by-step work itself and hands anything longer, or anything that can
  run alongside, to a worker (`create_session`), so it stays free to reply. Workers fold under it
  into one "3 workers" row, lit green while any works; click it to open the list, and open any
  worker to read or type to it. Their questions go to the lead first: it answers the ones the goal,
  decisions or your instructions settle, says what it answered in its chat, and asks you the rest
  itself. When one finishes, the lead checks the result and pastes the worker's reply word for word,
  tables included, with at most one line of its own. An effort
  without a lead gets one from the next message to it: the box on its home ("Message <effort>"),
  or a new session filing itself there. A new lead takes on the effort's open top-level sessions as
  its workers and starts from the effort's goal, steps and decisions. A top-level session moved
  into an effort later works for its lead too, and a goal started with `start_outcome_effort` is led
  by the session it starts. A top-level session the lead missed, such as one left out with `exclude`
  or one whose creator has closed, is taken on at its next turn end or when the broker starts.
  Closing the lead leaves the
  effort without one until you next message it. Scratch and Automation runs have no lead.
  `POST /api/efforts/<id>/lead` with `{prompt}` messages the lead, starting one if needed, and
  returns its id; `exclude` lists session ids the lead doesn't take on yet, and `lead` names an open session
  in the effort to make its lead when it has none.
- **Effort home** (click the effort you're in): a live board of its issues, PRs and sessions, grouped
  into Needs you, Working, Open and Done, with each one's next step, and how much the effort has
  needed you: one-shot tasks and time waiting on you. PRs a session opens are linked automatically.
  An open PR of yours has **Merge when ready**: it starts a session in the effort that uses the
  `ship-pr` skill to fix failing checks, conflicts and review comments it has verified, waits for
  the approvals the repo requires (never asking a person for a review), and merges once CI is green
  and it's approved. Pressing it is your approval to merge that PR only; the session stops and asks
  before a force-push to an approved PR or any other decision. The session doesn't poll: Switchyard
  starts Copilot's own PR watcher on it (the CLI's `/pr auto`), which wakes it when a check fails,
  a review lands or a conflict appears, and Switchyard tells it when the PR is green or the watcher
  is stuck. The watcher stops once the PR is green, which can be before a requested review posts,
  so a new review, comment or commit on a green, unmerged PR starts it again. The PR shows "Merging · watching", "acting" or "blocked: <reason>" while it runs.
- **Goal and decisions** (on the effort home, after agent tools that make goals and
  decisions first-class): the goal says what the effort is for and what has to be true to call it
  done. Set it yourself, or the first session in a goal-less effort sets it from your request. A
  decision is something settled that every session here should follow: your answers to a session's
  questions and plans are recorded on their own (unless your answer asks something back), sessions record what you settle in conversation
  (`record_decision`), and changing the goal records one too. Each session gets the goal and the
  last 15 decisions in its instructions; one that was working while they changed gets what changed
  with its next message. A goal can have steps, a checklist on its home that sessions tick off as
  they go (ticking one isn't a decision); sessions work through them without waiting for you
  between steps, and hand a step that can run alongside to a session of their own. A session marks the goal met (`set_goal`) only once its done-when is
  verified. Decisions and goals a session recorded are marked as such, to it and to other sessions,
  and those check with you before following one that looks out of place. × takes out a decision
  that wasn't one. Scratch and Automation runs keep neither.
- **Areas** ("Make it an area" on a goal-less effort's home): a long-lived effort that holds many
  unrelated topics, like Home or Money. It has no goal, and its home lists recent topics instead.
  A session there sees only the decisions from its own thread (itself, the session that started it
  and the ones it started) plus area-wide ones: those you record on the home page, and any you or a
  session mark Area-wide. When a session there takes on bounded work with a clear done-when, it
  moves itself into a goal of its own (`file_session`), listed under the area in the sidebar.
  `start_outcome_effort` instead hands the work to a new session there. "Give it a goal" turns an
  area back into an ordinary effort.
  Moving a session out of an area takes the decisions it recorded along, except area-wide ones.
  Once an area has a topic (`switchyard migrate`, under Setup), its area-wide decisions also reach
  every conversation tagged with that topic, wherever it's filed, and the helpers working for it:
  in the `set_topic` result when it tags itself, and in its system note each time it starts or resumes.
  Decisions live in `decisions.jsonl` in the state folder, for tooling that mines them.
- **Sessions file themselves**: start every session from "New session" at the top of the sidebar
  (or anywhere else) without picking a place. Once a new session you started knows what it's about,
  it calls `file_session`. When the work serves a goal or area that has a lead, it hands your request
  to the lead and closes, and the window switches to the lead. Otherwise, at the end of its current
  model turn (even while more messages are arriving), it moves under the active goal it serves, a new
  goal it creates under the right area, or an area for an ongoing topic, and becomes that effort's
  lead; a one-off stays in Scratch with no lead. Until it has moved, `set_goal` and `record_decision`
  already act on where it's going.
  It first checks your open sessions and the conversations that finished in the last two weeks: if
  one is already doing the same task it hands your request over to that one and closes, reopening a
  finished one with its history, and if one is on a related topic it reads what that one learned
  before starting. The conversation it went to lists it under `routed`, and
  `POST /api/sessions/<new id>/separate` undoes it (Keep separate, or Start fresh for a reopened
  one): the new conversation takes the task back, and the other drops it, closing again if it was
  reopened for this and you haven't written to it since. Sessions that other sessions or automations start stay where they were put.
  A session keeps to one topic: when you bring up something unrelated mid-thread, it starts a new
  session for it, which files itself the same way, and tells you its name in one line.
- **Topics**: a new conversation you start tags itself with a topic (NAS, Money, Switchyard) with
  `set_topic`, reusing an existing one when the name matches (`nas` lands on `NAS`). Helpers show
  their top conversation's topic. The topics are whatever conversations carry (`GET /api/topics`),
  `PATCH /api/sessions/<id>` with `{topic}` changes one, and `/next` shows it as a chip on the row.
- **Docs and threads** (on the effort home): the Slack threads and Notebook docs the effort lives in,
  so you can find them again. One you paste into a message in the effort's sessions lands there on
  its own, with a link to that session; paste any other link into the card's box, with a name after
  it if you like. ✎ renames one. Sessions get the list in their instructions, and name one they've
  read, or add another the work depends on (`POST /api/efforts/<id>/links` with `{url, title}`).
- **New effort** (at the end of the Efforts list) takes a name, nothing, or issue/PR links. Links name it, get linked, and can start
  a session on the work.
- **⌘K** (or the 🔍 at the foot of the icon bar) finds any effort or session, including closed ones and
  ones running in terminals. **⌘N** does what New session does, from anywhere.
- **⌘/** (or **?** when you aren't typing, or the keyboard button at the foot of the icon bar) lists
  every shortcut. ⌘J opens the next session that needs you and ⌘U the next new one; ⌘' swaps back to
  the session you had open before; ⌘[ and ⌘] step through the sidebar's sessions, ⌘⇧[ and ⌘⇧] or
  ⌘1–⌘9 through its efforts; ⌘I puts the cursor in the message box and ⌘. stops the agent.
  Shortcuts use ⌘ and never ⌥, which AeroSpace takes. They live in `src/ui/keys.ts`, which the list
  reads too.
- « folds the list away and leaves the icon bar (⌘\\, or click the lit button). The list folds by
  itself in narrow windows; a fold you choose sticks until the window crosses that width. With the
  list folded, a button opens its list over the conversation until you pick something, click
  elsewhere or press Escape; » keeps it open.
- Switchyard never deletes or prunes sessions. Closing one only takes it out of the list.
- **Archive** (on an effort's home) hides the effort and parks its sessions. If some of its worktrees
  (from linked PRs or the effort folder's symlinks) belong to PRs that are merged or closed, or to
  branches that never had a PR, it first lists which would be removed and which stay and
  why (uncommitted changes, PR still open, work not on GitHub), then offers to archive and remove
  them or archive only. It never touches session logs, Switchyard's state or the effort's folder.
- **A conversation cleans up its own worktrees.** Once every PR it and its helpers opened is merged
  or closed, and nothing in it is working, Switchyard removes the worktrees of those PRs' branches
  with `git worktree remove` and deletes the local branch. It uses the same checks as Archive and
  adds two: the worktree must be inside `~/src/worktrees/`, and no open session (or terminal
  `copilot`) may work in it. The conversation gets a line like "Cleaned up 2 worktrees; kept 1
  (uncommitted changes)", and the broker log names each one removed or kept and why. A set of PRs
  is tidied once, so a worktree kept for uncommitted changes stays until you deal with it. To turn
  it off, `PATCH /api/settings` with `{"cleanUpWorktrees": false}`.
- **Terminals and jobs**: `copilot` running in iTerm, and scheduled `copilot -p` jobs, show up
  read-only, under the effort whose folder they run in (or "Terminals and jobs", split into terminals
  and background jobs). Ones that ended in the last day sit behind an "ended" row there that you open
  or close. Once you close a terminal session, "Move in" adopts it. A `copilot -p` that another
  copilot session or its script starts isn't listed: it's part of that session's work.
- The ⋯ beside a message you sent offers **Edit from here** (rewind the conversation to it; files stay as
  they are) or **Fork from here** (a new session with the conversation up to it).
- **⋯ menu** on a session: rename, copy a link to it, move to another effort, or open it in a
  terminal (copies `copilot --resume <id>` and parks it here).
- **Links**: `http://127.0.0.1:7340/s/<session id>` opens a session and `/e/<effort id>` an effort's
  home (Copy link on the session's ⋯ menu and the effort's home gives you one). Opened from anywhere
  but a Switchyard window, such as a link in chat, it shows in the window that owns it and focuses
  that window: the session's own window, else its effort's, else the main window, else the window
  you used last. With none open, it opens the main window.
- A session is named after its first message until the agent names it, which it does once the task
  is clear and again if the work moves on. A name you give it with Rename stays.
- Under the message box, each session shows the model, reasoning effort and context size it runs
  with, and changing them applies straight away. A new session starts from the last model picked,
  with the button or `/model`, or from the CLI's own settings the first time.

- `switchyard open` focuses the main window, or opens it if it's closed (bind it to a key, e.g.
  `alt-shift-enter = 'exec-and-forget <clone>/bin/switchyard open'` in AeroSpace). `switchyard open
  NAS` does the same for the NAS topic window in `/next`.
- Switching to an effort returns to the session you last had open there; click the effort again for
  its home and a new session.
- **Open in new window** (on an effort's home, a session's ⋯ menu and an add-on) gives it a window
  of its own, or brings that window forward if it's already open. Tile it beside the app it's about,
  say the dashboard tab on workspace A. A pop-out remembers its workspace: open it again after
  closing it and it goes back there. Links, notifications and Sketchybar dots for what it shows go to
  it while it's open, and back to the main window once it's closed.
- Enter sends. While a session works, Enter delivers your message at its next step without
  stopping it; **Queue** (⌃↵, as in the CLI, or ⌥↵) holds it until the run ends. **Stop** sits beside
  them; in the message box ⌃C stops at once, as in the CLI, and so does Esc twice (an Esc that closes
  a list or menu doesn't count). Unsent text, pictures and pastes are kept per
  session, so switching sessions, reloading or closing the window loses nothing. Messages waiting to arrive show dashed
  in the transcript, steers first; a queued one can be edited or removed, and so can a steer until the agent starts reading it. Paste, drop or 📎-attach images; each leaves an `[image: name]` marker where it was added. Other files and folders put their path at the cursor, as a terminal does for the CLI. The browser never sees a path, so the broker finds the file by name, size and modified time (Spotlight plus Desktop, Downloads and Documents); one it can't pin down goes in by name, with a note. Pasted text of 15 lines or 2,000 characters or more becomes a card above the box with a `[paste #1, 214 lines]` marker where it was pasted; the card shows it in full, ↩ puts it back in the box as text, and sending puts the full text at the marker. A long message in the thread shows its first lines until you click Show all. The mode menu picks Autopilot, Interactive
  or Plan per message. Turns no message started, like a scheduled prompt or a background task's
  notice, run in the mode of your last message, after a resume or restart too.
- Start a message with `!` to run the rest as a shell command on the Mac, in the session's folder,
  without the model, like the CLI's shell mode. It works from any window Switchyard lets in, a remote
  one over the tailnet included, even when the Mac can't reach the Copilot API: say its exit node went
  offline and `!tailscale set --exit-node=` brings it back. The command and its output (the last 500
  lines, and its exit code) show in the transcript and stay in the session's history, so the agent
  sees them later. A command still running after 60 seconds is stopped. When a model call fails
  because the Mac can't connect, the session says so and points at `!`.
- For anything `!` can't do (a prompt like `ssh nas` or `sudo`, `top`, an editor, a command that asks
  y/n, or one that runs longer than a minute) open the **Shell** panel: the terminal button at the
  foot of the icon bar, or ⌘⇧E. It's a real terminal running your login shell (`zsh -l`) on the Mac, in
  the folder of the session you're looking at (or its effort's, or your home folder), and it slides
  in under the conversation; drag its top edge to resize it. The menu in its header switches between
  shells that are running or starts a new one, **End** ends one, and × hides the panel while the shell
  keeps running. Switching sessions keeps the same shell. On a phone it covers the screen, with a
  row of keys the phone keyboard lacks: Esc, Tab, Ctrl (held for the next key, so Ctrl then D is ^D), ^C and the
  arrows, and its button is at the foot of the session list. It needs no model call and loads
  nothing from the internet, so it works when the Mac can't reach the Copilot API or GitHub.
  Reloading the page, closing the window or losing the connection leaves the shell running; the panel
  reattaches to it and gets its screen and scrollback back (5,000 lines), `top` or an editor
  included. Another window, a phone say, can open the same shell from the menu. At most 12 shells run
  at once.

  Shells survive a broker restart, including `switchyard restart --now` and the restarts updates
  cause, because the broker doesn't own them: a small shell server (`src/shells/main.ts`) does, in
  its own process session, the way another Copilot session app runs each terminal under `dtach`. The broker starts it
  the first time a window asks for a shell and finds it again through `~/.local/state/switchyard/shells.json`
  (loopback port plus a random token, readable only by you). Running it under the runtime host
  instead would tie shells to the Copilot CLI's lifetime, and the host is replaced on every CLI or
  host update. `switchyard stop` ends every shell. The shell server exits by itself a minute after
  the last shell ends, which is also when a change to its code takes effect. Its log is
  `~/.local/state/switchyard/shells.log`.

  Who can open a shell: exactly who can use the rest of Switchyard, since `/api/shell` goes through
  the same check as every other request. That's the Mac itself over loopback, and the account that
  owns the Mac in Tailscale, through `tailscale serve` (below). Anyone else on the tailnet, anything
  that comes in through Funnel, and a request naming another host are refused. So is a page from
  another site, since the browser sends that page's `Origin` with the WebSocket upgrade. A shell is a
  full login shell with your permissions, no more than `!` already gives a remote window, and any
  program running as you on the Mac could already drive Switchyard's API.
- Type `/` for the CLI's slash commands and your skills, with each one's arguments as you type. Tab or
  Enter completes, Enter on a whole command runs it, Esc closes the list. Output a command prints (say
  `/usage`) shows above the message box. With macOS Reduce Motion on, animations fade instead of moving;
  Settings (⚙ at the foot of the icon bar) can keep them moving. Settings also picks a theme: Night
  yard, Daylight, Graphite, Moss, Dusk, Sand, Signal box, Blueprint, your own (see
  [Themes](#themes)), or match macOS's light or dark mode. Sessions load what the CLI does:
  installed plugins and their canvases, MCP servers,
  skills from the CLI's `skillDirectories` setting, and the hooks in `~/.copilot/hooks`. When
  instructions in `~/.copilot/instructions`, those skills or those hooks change on disk, open sessions
  load them again once they're idle, for their next turn. A plugin's
  extension asks before it first runs in a session, unless the message is in Autopilot. A hook that fails, refuses a tool call or blocks a step shows
  as a line in the thread; hooks that run cleanly don't.
- **Automations** (↻ in the icon bar) are sessions Switchyard starts by itself: on a
  schedule, when new files land in a folder, or when a GitHub search has new results. Each run is an
  ordinary session in the Automation runs effort (or the one the automation names), so it lights amber
  when it needs you. Its list shows the runs, older read runs folded away, under a row that
  opens the Automations page, and its badge covers the runs and any broken automation. A run for a GitHub PR or issue is
  named after its title, not its address. The page
  shows each automation's next run, its run history, Run now and Pause. Describe a new one there and
  a session writes it (see [Automations](#automations) for the format).
- **Extensions** (the last button in the icon bar) has two tabs. Browse searches GitHub's catalogue of plugins,
  canvases, MCP servers and skills, and **Add** starts a session that installs the one you pick, the
  way your instructions say additions belong. Installed lists plugins (with an on/off switch for new
  sessions), MCP servers and skills.
- **Add-ons** sit in the icon bar below a rule (until you move one in among the fixed places), for things you come back to rather than finish: a
  triage page for pictures, a review queue, a daily list. Each opens full-window from its button. A
  blue dot means it changed since you looked, and a number counts what waits for you there.
  There are two kinds. A **folder** in `addons.d` is a tool of its own: its page, or a list of
  items with buttons, and a script behind them (see [Add-ons](#add-ons) in Setup). Switchyard ships
  none; they come from your own setup. A **pinned Page** is a session's Page put on the bar from the
  pin beside it in the session's ▦ menu, or by the session (`POST /api/addons` with
  `{sessionId, instanceId, icon}`). It stays live as its session updates it, what you send from it
  goes to that session, and the session can set its number (`PATCH /api/addons/<id>` with
  `{count}`). Unpin takes it off the bar and leaves the page with its session.
- **Local servers** at the foot of the icon bar are dev servers sessions started on this Mac, such
  as an app's dev server at `app.localhost`. Each is a dot that's green while the server
  answers and amber when it stops answering; its tooltip names it, and clicking it opens the server. Tools declare their servers (see Setup).
- **Notices** (the ! at the foot of the icon bar, with how many) show news that shouldn't sit in any session's context,
  such as a problem on a home server. They come from scripts you provide (see Setup) and refresh
  every 15 minutes; **Check again** reads them at once. A notice that lists things to go through
  opens its own page, where each item has buttons that run the script's own commands, no session
  involved.
- Questions (`ask_user`), forms and plan approvals appear as cards in the transcript. While a
  question waits, the message box is its answer box: the question and its choices sit in one card
  just above the box, and **Answer** (where Send was) sends what you wrote. Once you start writing,
  the choices stay readable but can't be picked, so a stray tap can't send one; clear the box to pick
  one again. An "A:" or "1." the agent put in front of every choice is dropped, since the keys
  already number them. The choice the agent marks "(Recommended)" carries
  a Recommended tag, keys 1–9 pick a choice, typing starts a written answer, and Esc (or **Ask me
  later**) answers for you: the agent carries on with anything that doesn't depend on the question
  and asks again once that's done. Anything typed in the box goes along as your thinking so far. A
  slash command still runs as one. Pictures you attach go with the answer when the question takes
  them (the runtime says which kinds and sizes); otherwise Send sends them as a message once it's answered. Once you answer a question, your answer stays in the transcript; click its "Answered" line to read the question and its choices again.
- Autopilot approves tool use (shell commands, file edits, URL fetches, MCP tools) automatically.
  Interactive and Plan ask first: each request waits as a card in the transcript with Allow and Deny.
  Deny stops the run, unless you add a note saying what to do instead.
- Click a sub-agent, in the sidebar or the thread, to read its own steps. A session whose turn
  has ended while background sub-agents or shell commands it left running keep going says what it's
  waiting on ("waiting on 2 sub-agents and 1 background command") and names them, rather than
  working; "Thinking…" shows only while a model turn is live, from before its first output, and a
  session still starting says "Starting…". A finished
  sub-agent's last reply shows as a **Report** under its row in the session's thread.
- Claude's prompt cache lapses after 5 minutes idle, and rebuilding it costs about 25 times what
  reading it does. So while a session on a Claude model waits on its own background command or
  sub-agent, Switchyard checks back every 4 minutes (`SWITCHYARD_CHECK_BACK_MINUTES`), for up to an
  hour: a short message the agent answers in one line, without a tool call, since the work wakes it
  when it ends. It stops when the work finishes, and never goes while the session waits on you, has a
  message on its way, or is closed or parked. Models whose cache lasts 30 minutes or more, GPT-6
  among them, don't get check-backs: only model names starting `claude-` do. Detached commands don't
  count, since they're usually servers that never finish. Check-backs show as Switchyard rows in the
  thread and don't count as your messages. **Keep Claude's cache warm** in Settings turns them off.
- A conversation that runs for days would otherwise get compacted again and again, and each
  compaction summarizes away detail. So once its context is 60% full (`SWITCHYARD_FRESH_AT`, a
  share of the window; the runtime starts compacting at 80%), or it has been compacted twice, it
  starts fresh at its next quiet turn boundary: idle, with nothing waiting on you, no message on its
  way, no sub-agent or attached shell running and no move it filed for itself. Switchyard asks the
  agent for a handover (what it was doing, what's next, anything not recorded elsewhere), and the
  agent's `fresh_context` call clears its context in place (`history.clearContext`). The new window
  starts with the handover plus what Switchyard keeps: the goal, its steps and decisions, the topic,
  Made here, the helpers working for it, its schedules and watches. It's the same session, so its row,
  links, lead, helpers' reports, schedules and watches carry on as they were. The earlier messages
  stay readable in `/next` above a "Continued with a fresh context" line. A conversation whose system
  note and tools alone fill the window isn't cleared, since that frees little, and one that doesn't
  hand over when asked is asked again an hour later at most. **Start long conversations fresh** in
  Settings turns it off.
- An idle session still running a detached command says so in its header and thread. When background
  work finishes after an Autopilot run has stopped, the agent doesn't pick it up until your next
  message, so the session's row says "result waiting" and you get one notification. Sessions with
  **Wake when background work finishes** on (⋯ menu; on by default for automation runs) get a
  message from Switchyard instead, once they're idle, asking the agent to pick the result up and
  finish. That happens at most three times an hour, never while the session waits on you or once you've
  closed it, and the message doesn't count as yours.
- While a session has open todos, a track under its header shows each one as a station: done ones
  filled green, the ones in progress lit (pulsing unless Reduce Motion is on), blocked ones red.
  Hover a station for its title. Under the line are how many are done, what it's on now and the next
  one; click it for the whole list. Settings → To-dos can put the list in a column beside the thread
  instead. It needs a window over 1000 px wide, or over 1400 px with a canvas open; narrower,
  the list shows as the track and says why. Past 40 todos it lists the open ones and the latest
  done ones. Its row in the session list gets a ring
  filling as todos get done, and the row's tooltip says what it's on. It updates as each of the
  agent's sql calls and turns end.
- Each message shows when it was sent in a narrow column: right of the agent's replies, left of yours.
  Back-to-back replies in the same minute show it once, and the date shows where the day changes.
- A bare GitHub PR or issue address in a message, or a question choice that is only one, shows as
  the title and `owner/repo#number`, with an icon in its state's colour (open, draft, merged, closed).
  A link with its own words, or to a comment or file, stays as written.
- A local file path in a message, like `/Users/me/report.md` or `~/Downloads/shot.png`, becomes a
  link once the file is there. Clicking it previews the file over the thread: pictures, video, PDFs,
  web pages (sandboxed), Markdown and text. Open hands it to its own app, Show in Finder reveals it,
  and from another device Download fetches it. A folder opens in Finder. A session can only reach
  files its own thread names; ⌘-click opens the raw file in a new tab.
- Once a thread has six or more of your messages and answers, a timeline runs down its left edge
  with a dot for each, placed by where it sits in the whole thread, and a blue band over the part
  on screen. Dots that would touch become thin lines. Rest the pointer on a dot (or focus it) to see
  that message's first line; click it, or press Enter, to scroll there. Tab reaches the timeline,
  and the arrow keys, Home and End move along it. Phones don't show it.
- A scheduled prompt (`/every`, `/after`) shows as one collapsed line rather than as your message,
  and gets no timeline dot. When several scheduled runs follow each other with nothing from you in
  between, only the latest stays open; the earlier ones fold into one "N earlier scheduled runs" row.
- The ⋯ menu's "Move to effort" includes **New effort…**, to split a session out into its own effort.
  A working session moves at the end of its current model turn. A session waiting only on questions
  can move too: Switchyard stops the turn, moves it, and the session asks the same questions again
  in its new effort.
- Canvases open in a panel beside the transcript; the × in its corner hides it. Each session remembers
  whether you hid it and which canvas was in front; a new canvas from the agent shows it again. The ▦ button in the
  session header names the one showing and lists every canvas the session has opened: pick one to
  show it (its link in the thread works too). Each comes back as it was, pick included. Switchyard provides two itself. **Choices**: the
  agent shows a few options (SVG, small HTML, or image files on disk such as renders) side by side,
  with optional previews at small sizes, and your **Pick** arrives in the session as your message. If
  the agent is waiting on a question card, the pick answers that card instead. Answering the card
  with one of the board's options marks it picked on the board too, and once a board has its pick
  the other options can't be picked as well, so it can't be answered twice. The agent can instead
  ask the same question about every option, such as Yes / No / Not sure: each card gets those
  answers as buttons, and **Send** sends all your answers in one message.
  Click an image to enlarge it in the panel; click again for full size, and ← → step to the same
  image in the other options so you can compare them. When an option has several images, the
  numbered buttons beside its name (or keys 1–4) switch between them.
  **Page**: for anything you'd scan rather than read, the agent builds a page from blocks: markdown, a table
  you can sort by any column (and filter, once it's long), a board of cards in lanes, a form, images on disk,
  free HTML with scripts for charts, diagrams and other interactive views, and a live web page such as a
  local dev server, to preview UI as it really renders (never Switchyard's own address). It can replace one block
  as work moves without disturbing the rest, so a half-filled form or a sorted table stays as you left it.
  Form answers arrive as your message. Free HTML runs walled off from Switchyard, with no access to its
  API or storage, but picks up its styles and theme; when it offers to send something, the text waits
  above a **Send** button so nothing goes without you. Switchyard's session note asks agents to be inventive
  with pages and show what would help without being asked, puts bigger tables, status, plans and
  diagrams on a page rather than in chat at a minimum, and keeps questions on question cards.
- Queued messages, and steers the agent hasn't started reading, carry **Edit** and **Remove** right in the bubble.
- **Park** (⋯ menu) stops a session's live work and frees its memory; sending a message resumes it from disk.
  Its `/every` and `/after` schedules pause until then, and it stays parked across a Switchyard restart.
  A session isn't parked while a background command runs, and doesn't park itself while a result
  waits for your message.
- **Cloud sessions.** `/cloud owner/repo <what it should do>`, typed in an effort's message box,
  starts the session in a Copilot cloud sandbox on that repository instead of on this Mac. Without a
  repository it uses the one the effort's linked issues and PRs share. It's listed as starting while
  the sandbox comes up (seconds to a couple of minutes), then reads like any other session: replies,
  tool calls, `ask_user` questions, tool approvals, Stop and the model picker all work. Its light is a
  cloud, and its header links to the task on GitHub. The sandbox clones the repository and has your
  cloud-published skills and instructions, but none of this Mac's files, MCP servers or 1Password.
  Images, slash commands, rewind and fork don't work there yet. Parking a cloud session only lets go
  of it; sending a message connects to the sandbox again. **Closing it deletes the sandbox and the
  task**, so it can't run again, though its transcript stays. Agents start one through the sessions
  API with `"cloud": "owner/repo"`.
- A session's light turns into a small cloud, in the same color, while a command it ran is waiting
  on a Copilot cloud task (one that printed a `https://github.com/copilot/tasks/…` link). Its header
  has a **Cloud** link to each task, marked running or done. Switchyard asks GitHub about each task
  and drops the link to one it doesn't have, such as a URL that only appeared in a diff or a test
  fixture, or a task its command deleted when it finished.
- **Close session** (⋯ menu, or the × on a session's row in the list) or `/exit` (also `/close`) stops and parks a session and takes it out of the list.
  Nothing is deleted: ⌘K still finds it, and a message reopens it.
  Idle sessions park themselves after 30 minutes, unless they have `/every` or `/after` schedules:
  those run only while the session is live, so a Switchyard restart resumes any session that has
  them, unless you parked it. A resume sets each one up again from then: an `/every` restarts its
  interval, and an `/after` keeps the time it had left. Copilot times these only while the Mac is
  awake, so a run the Mac slept through would come late by however long it slept. Instead it runs
  once you're back at the Mac (and the session is idle), and an `/every` restarts its interval from
  then. They're listed under the session header as **Prompt** rows, beside its **Watch** rows, each
  with its next run and a **Stop**. The **⏱ checks** button in the header folds that strip away for
  the session, and turns red if a hidden watch fails. A ⏱ count on the session's row shows it has some; click it, or
  type a bare `/every`, to list and stop them in the message box. Click it again to hide the list.
- Sessions an orchestrator started, and automation runs, work in the background. When one finishes,
  or a background result reaches it, its name turns bold with a dot beside it until you open it; no
  notification, and no amber. They still notify you and light amber when they ask a question, want a
  plan approved or a tool allowed, and notify when they fail. A top-level session finishing notifies
  too, and is marked unread the same way.
- A session hears back from the sessions it started (with `create_session`, or the API with
  `from`) without booking checks: each time one ends a turn, its reply arrives as a message (whole up to
  12,000 characters; `GET /api/sessions/<id>/reply` returns all of it), and when one asks a question, so does the question. That wakes the orchestrator if it had finished.
  A report for an orchestrator still in a turn waits until that turn ends, and it waits on disk, so a broker restart doesn't drop it.
  A reply that says it's waiting on something, while nothing is set to wake that session (no schedule, watch, PR watcher, background command or running session of its own), comes with a note saying so.
  A lead hears from the workers it took on the same way. A worker's `ask_user` question waits for
  its lead first, marked with a grey ? on its row ("asking its lead") and kept out of Waiting on
  you, amber, notifications and the 9:30 AM default. If the lead hasn't answered within 10 minutes,
  or closes or fails, the question reaches you as any other does. You can still open the worker
  and answer it yourself. When the lead asks you about a worker's question in the turn it hears of
  it, its question says "Passed on from" the worker, the worker's open canvases show in the lead's
  canvas pane beside it, and the worker's copy stops counting down to you. Answer it in the worker
  instead and the lead's copy closes, telling the lead it needn't pass anything on. The lead also
  hears what you told the worker directly since it last heard from it, so it can ask with that in
  mind. Workers under a lead don't turn bold or notify when they finish; the lead reports them. It sees the questions its sessions wait on with Switchyard's `child_questions` tool,
  and can answer an `ask_user` question with `answer_child_question` when its task already settles
  it. Only a session that started the asker (directly or through its children) can answer, and you
  still see the question and can answer it first. Forms, plan approvals and tool permissions stay
  yours.
- Sketchybar puts a dot on a workspace's pill: amber when a session there needs you, red when one
  failed, blue when a background result waits for your next message, green when one is running. A
  session counts on the workspace of the window that owns it (its own pop-out, its effort's, its
  topic's window in `/next`, else the main window), and follows that window when you move it. Notifications come from the same
  window.
- **Quiet hours** (Settings; on by default, weekdays 17:30–08:30 and all weekend) stop notifications,
  their sounds and Sketchybar's amber and blue. Sessions keep working and the sidebar still shows what needs
  you. A failure still notifies, silently, and so does a question from a session you messaged in the
  last 10 minutes. When quiet hours end, one notification says how many sessions need you.
- **Push to my phone** (Settings; off by default) sends the same notifications through ntfy
  unless the Mac's keyboard or mouse was used in the last 3 minutes. A secret card goes too
  ("Sync photos asks for Example › Search › API") once it has been open 20 seconds with the Mac
  untouched for 20 seconds, so Touch ID at the Mac usually closes it first. Tapping one opens the
  session at the Mac's Tailscale address. Quiet hours hold them back the same way; a secret card
  still arrives, but buzzes in quiet hours only when you messaged its session in the last 10
  minutes. ntfy.sh is a third party, so pushes carry titles only, never a question's text or a
  secret. The ntfy topic is the credential, so it lives in the login Keychain:
  `security add-generic-password -s switchyard -a ntfy-topic -w` (with `-w` last it reads the topic
  from stdin twice). Delete the Keychain item, or turn it off, to stop them.
- **Waiting on you**, the first button in the icon bar, lists every question a session is waiting on, oldest
  first, until you answer it, so mostly leads' questions and ones from sessions with no lead (a
  worker's question shows only once its lead lets it through): `ask_user` questions, forms, plans and tool permissions. Switching to it
  opens the oldest one's session, unless the session on screen is one of those asking, and
  pressing Efforts takes you back to where you were. Click any other to open its session. Each morning (when quiet hours end, or at 08:30 with them off) one notification
  says how many are waiting, such as "3 questions waiting".
- Copilot doesn't run a session's `/every` or `/after` prompts while it waits on your answer; they
  run once you answer. The question's row and the session header say so: "⏸ hourly check paused behind
  your question", and "overdue since 3:00 AM" once one should have run.
- Switchyard's session note keeps you from having to type "fix it" or "what's next?". It tells agents to
  take an obvious, cheap, easy-to-undo next step (a fix on a branch, a PR, a draft, a follow-up check)
  in the same run instead of offering it. With two good options, they build their pick and ask about the
  other. They still ask before anything costly or hard to undo, and your own instructions win. Each turn
  ends on a line starting "Next:" that names the next step and who takes it.
- A low-stakes question can name its own default: one ending `If no answer by 9:30 AM, I'll go with
  "Skip".` (a clock time, "in 2 hours", or an ISO time, within a week; the answer must be one of
  its choices, or free text if it takes that). The card says when Switchyard will answer, and at
  that time Switchyard answers with the default. The answer row reads "Auto-answered by Switchyard",
  and the agent is told nobody chose it. The deadline survives a Switchyard restart.
- **Watches** are recurring status checks run as scripts instead of as `/every` prompts. A session
  starts one with `POST /api/sessions/<id>/watches` and JSON `{"name", "command", "every": "10m",
  "wake": "change", "until": "<regex>"}` (`wake` "details" ignores changes to the first line alone, and
  "failure" calls it only on a failure; `until` is optional and ends the watch whatever the exit code). Switchyard runs the command with `/bin/sh` in the session's folder (one minute at most,
  at least a minute apart), and the first run must succeed. Each watch's first output line shows
  under the session header as a **Watch** row, rewritten in place, and the model isn't called. The session gets a
  message only when the output changes, the command fails (once per distinct failure), or the output
  matches `until`, which also ends the watch; at most 6 an hour per watch. A parked session resumes
  for it. Watches keep running while a question is open, and then also notify you. **Stop** in the
  strip, `DELETE /api/sessions/<id>/watches/<watch id>`, or closing the session ends them.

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
  of its memory left to hand out before it starts compressing, the test `mem-wait` uses. That covers
  the New session box, the sessions API, `create_session` and automation runs, so an agent doesn't
  need `mem-wait` before starting one. Nothing already running is stopped or paused.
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
- The runtime runs with desktop notifications off; switchyard sends its own.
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
  sidebar shows memory in use (it turns amber when memory is tight, or when a restart waits on a
  question you haven't answered), and clicking it shows the meter: memory in use as
  Activity Monitor counts it, and the footprint of switchyard's own processes and of other Copilot
  processes. It names the Mac's biggest process when memory is tight or one process passes 3 GB;
  for an Edge tab or window, Edge's Task Manager (More tools) matches the pid to a page.
- If the runtime stops answering, it's replaced and sessions resume from disk.
- Only top-level sessions can create sessions (`SWITCHYARD_MAX_DEPTH`, default 1), so one
  orchestrator can't set off a chain of spawns.

See [docs/design.md](docs/design.md) for the design, including why it's built on this stack.

## Setup

Needs macOS on Apple silicon, Node 24+, Copilot CLI (run once so it unpacks its SDK), Microsoft Edge
and `gh`. Aerospace and Sketchybar are optional.

```sh
npm install
./bin/switchyard install       # LaunchAgent: the broker starts at login and restarts if it crashes
ln -s "$PWD/bin/switchyard" ~/.local/bin/switchyard
```

Commands: `switchyard open [window | topic] | serve | status | stop | restart [--runtime] [--now] | install | migrate [--dry-run] [--reverse]`.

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
screen the sidebar gives way to a list button at the start of each header, marked with how many
sessions need you. It opens the sidebar over the whole screen, with the icon bar along the bottom;
picking a session, ×, or the phone's Back gesture closes it. On a touchscreen, buttons and rows are at least 44px tall. Enter adds a line there; Send sends. A canvas waits in the
▦ menu and shows in place of the thread. A Page's live view of a page on the Mac (a url block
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
reference, gets a 404. A secrets wrapper opens a card every time it asks 1Password, and takes
whichever answers first.

**What's new** (in the status button at the foot of the sidebar) lists Switchyard's commits since you last looked in this browser,
newest first: each one's subject and first paragraph, and any before and after renders of it side
by side (click one to enlarge). A ✦ button with a count shows once there's something new, after an update is pulled or
the broker restarts onto new code; after you've read them, the status button's popup still opens it with the newest few. If this window
hasn't reloaded onto the new version yet, the panel says so and offers the reload. Agents that land a UI change save its renders as images in
`~/.local/state/switchyard/changes/<full commit sha>/`, outside the repo; names like
`1-before.png` and `2-after.png` set the order and the caption.

Updates mostly apply themselves. The broker pulls its clone's upstream when it starts and then
hourly, fast-forwarding only, and skipping a clone with uncommitted changes or commits of its own. Each time, and before
the broker starts, it runs `npm install` if `package-lock.json` changed since the last install that succeeded, so one that
failed offline is retried. When files under `src/ui/` change (say, after a pull), each
window reloads itself once you've been in another window or app for a few seconds, so you come back to the new
version. It holds off while a reload would lose something: text typed outside a message box (a canvas form
included), an open dialog, a thread scrolled back from its end, or a message still on its way. Until then the status
button shows an Update mark that offers the reload and says what's holding it off; reloading (or ⌘R) keeps unsent text and pictures. When `src/broker/` changes,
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
A handover needs memory to spare (Switchyard's own memory check, the same 30% `mem-wait` wants) and the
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
into Done; the main window's record becomes `all`, the first `/next` window. Scratch, Automation
runs, efforts, goals, leads and `decisions.jsonl` stay as they are. `--dry-run` prints every change
and writes nothing. A real run first copies `state.json` and `decisions.jsonl` into
`migrations/topics-<time>/` in the state folder, with the list of changes, and writes `state.json`
atomically; with the broker running, it restarts the broker (sessions keep running) and the new
broker migrates before it loads the state. A second run does nothing. `--reverse` undoes the changes
it recorded, leaving any you made since, and the backup copies stay for a full restore by hand.

Every message you send is recorded in `~/.local/state/switchyard/interventions.jsonl` (task, steer,
queued, follow-up, answer, plus time spent waiting on you; an orchestrator's answer to its session's question is `agent-answer` and doesn't count as yours), so tooling that improves your setup can find what needed you most.
`node scripts/screenshot.mjs <url> <out.png>` captures the UI with headless Edge.
`node scripts/perf.mjs <session-id> [app.ts]` times opening a session and each streamed token in
headless Edge, and checks the thread stays pinned and live updates still show. Given an `app.ts`, it
runs that instead of the live UI. Measure a speed change with it, before and after, on a long session;
keep the change only if the gain is worth its code.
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
line. Give it `items`, and its title in the sidebar opens a page with each item, a before and after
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
seconds. A `<layer>--` prefix on the folder's name, as a sync tool adds, is dropped from its id.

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
- `addon`: an executable for the add-on's work. Without an `index.html`, `addon items` prints notices
  with items in the format above, and Switchyard shows them as the add-on's page; its buttons run
  `addon act <action> [<item>]`. Pictures in its rows are files in `$SWITCHYARD_ADDON_FILES`. It's read
  when the page opens, after each button and every 15 minutes.
  With `"count": true`, `addon count` prints the number on the button, every 5 minutes.

Every run gets `$SWITCHYARD_ADDON_STATE` (the state file, which a script or job may rewrite whole),
`$SWITCHYARD_ADDON_FILES` and `$SWITCHYARD_URL`, and runs one at a time per add-on, in its folder.
The number on the button is `addon count`, else the state's `count`, else how many items there are.
Something outside can change the state with `PATCH /api/addons/<id>/state` and `{"patch": {…}}`.

Turn off, in an add-on's header, stops it on this Mac without removing it: its button stays on the
bar, grey and struck through, with no count, and Switchyard runs none of its commands (no `count`,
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
`SWITCHYARD_QUESTION_MOVE_MINUTES`, `SWITCHYARD_MEMORY_GATE`, `SWITCHYARD_FRESH_AT`.
