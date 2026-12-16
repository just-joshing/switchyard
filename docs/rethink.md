# From classic to next

Switchyard has had two interfaces. The first, now called **classic**, was organized around
efforts. The second, the one you're running, is organized around conversations. The `classic`
tag holds the last version with both: classic at `/` and the new one at `/next`. This page says
what changed between them and why.

## What classic was

Classic was a workspace you navigated:

- **Efforts were the unit.** Each was a folder under `~/src/efforts/` with its sessions, linked
  issues and PRs, a goal and its decisions. The efforts list showed one row per effort, and only
  the effort you were in listed its sessions.
- **A sidebar icon bar** had a button per place: Waiting on you, Efforts, Automations, Terminals
  and jobs, and Extensions, each with a badge. You could drag the buttons into your own order.
- **New sessions filed themselves** into an effort, and Scratch held one-off questions.
- **Each effort had a home page**, and any effort, session or add-on could open in a window of
  its own.
- **A Shell panel** ran real terminals in the browser (node-pty and xterm) for anything `!`
  couldn't do.

## What didn't work

The aim never changed: hand a task over once, and hear back only for a result or a real
decision. Classic got in the way of that:

- **You still had to find things.** Work lived inside an effort, so seeing what needed you meant
  going to the right place: the Waiting on you button, then the effort, then the session.
- **Old work stayed on screen.** Efforts and their sessions stayed listed until you archived them,
  so the list grew with finished work.
- **Filing was the user's model, not the user's need.** Efforts, areas and Scratch were
  categories you had to understand before you could tell where a session went.
- **Workers cluttered the list.** A session that another one started showed as its own row, so a
  lead running four workers took five rows.
- **Windows were per thing** (an effort, a session, an add-on), which made a lot of windows to
  place.

## What next changed

The new interface was built from scratch at `/next` while classic kept running at `/`, then
replaced it.

| Classic | Next |
| --- | --- |
| Efforts list, then that effort's sessions | One list of conversations, grouped by what wants you: Needs you, Finished, Working, Kept, Done |
| You pick where a session goes, or it files itself into an effort | It tags itself with a topic, and a new message joins the conversation already on that task |
| An icon bar of places, each with a badge | One box at the top, the list, and Search, Automations and Settings at its foot |
| A question means opening the session | A question's choices are buttons in its row |
| Workers are rows of their own | Helpers stay inside their conversation, as a "▸ 2 helpers working" line |
| Finished work stays until archived | A conversation stays while anything it made is still moving, then offers Close or Keep, folds into Done and leaves after a week |
| Windows for efforts, sessions and add-ons | Windows are views of topics: the list window and one window per topic you choose |
| Shell panel terminals | Gone, along with node-pty and xterm. Sessions run commands themselves |

Efforts, goals, leads and decisions are still there underneath. They're now machinery the agents
use, not something you manage: a conversation's goal and its lead come from what you asked, and
decisions record themselves.

## Why

Each change answers one question: what does the user have to do that the factory could do
instead?

- **Grouping by what wants you** puts the only thing that needs a person at the top, wherever the
  work lives.
- **Topics instead of filing** keep the grouping without asking anyone to choose a folder.
- **Conversations that leave on their own** mean the list shows live work only.
- **Helpers inside their conversation** keep one row per task you handed over, however the agent
  splits it up.
- **Topic windows** fit a tiling window manager like AeroSpace: put each topic on its own space,
  or keep one window with everything.

Classic stays in the history for anyone who wants to see the other approach, or to borrow from it.
