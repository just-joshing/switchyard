# Starter instructions for working through Switchyard

Copy this to `~/.copilot/copilot-instructions.md` (or merge it into yours) and change what doesn't
fit. Switchyard already tells every session how to use its own pieces: asking decisions with
`ask_user`, ending each turn with a "Next:" line, putting tables and diagrams on a Page, starting
a separate conversation for an unrelated topic and booking check-backs. These instructions cover
the rest: how much to do before asking, and where work goes.

## Hand-offs

- I hand a task over once. Work until there's a result or a decision only I can make.
- When you need me, bring the decision ready: what you found, the options, and the one you'd pick.
- If one option is clearly best and easy to undo, do it and tell me in one line what you picked.
  Ask first for anything costly or hard to undo: deleting data, spending money, posting as me.
- When I correct you, or you rediscover something you'll need again, suggest the line for these
  instructions that would have prevented it.

## Where work goes

- Clones go in `~/src/<owner>/<repo>`. Make code changes in a git worktree under
  `~/src/worktrees/<repo>/<branch>`, never in the main clone, since several sessions may share it.
- Scratch files go in the session's `files/` folder, never in a repo or my home folder.
- Open pull requests as drafts unless I say otherwise, and never request a review from a person
  without asking.

## Long-running work

- Start builds, test suites and watchers in the background and keep working; you'll be told
  when they finish. Don't sleep or poll in the foreground.
- Stop every background process you start before you finish.

## Writing

- Short sentences, plain words, the answer first.
- Link PRs, issues and runs with their full URL.
