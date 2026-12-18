# Precedent: team status protocol

Live status lives in the team's private Notion workspace (use the Notion MCP
tools): a hub page, a Task board, an Activity log, and Milestones and
Architecture pages. Their links are in CLAUDE.local.md, which is not
committed.

Who I am: read CLAUDE.local.md ("I am Member A" or "I am Member B"), which
also lists the Notion links above.

## Every session
1. Query the Task board for my rows (Owner = me or Both) and the 10 newest
   Activity log rows (sort by When, newest first).
2. Tell me which of my tasks are In progress or Blocked, which are Overdue,
   which open decisions (Kind = Decision) involve me, and what the other
   member logged since my last session.
3. When I name a task ID, read its row on the Milestones and tasks page
   (what to build, expected output) and check its "Depends on" field first.

## When to update the board
- Starting a task: set Status to "In progress".
- Stuck: set "Blocked" and write the reason in Notes.
- Pushed to main: set "Done" and put the commit link in Notes.
After each change, add one Activity log row:
  Update = one line, Who = "Member X via Claude Code", Task ID = T##,
  PR link = the commit URL.

## Hard rules
- Only edit Task board rows whose Owner is me or Both. Ask me first otherwise.
- Status is a status property and Owner is a select: use the exact option
  names (Not started, In progress, Blocked, In review, Done).
- Fetch a row right before editing it; if a person changed it, their edit wins.
- Never delete rows, never edit others' log rows, never change the hub page text.
- packages/schema and the action signatures are frozen after 13 Dec:
  stop and ask me before changing them.

## Git workflow
- Before starting work, pull main.
- Commit straight to main: no task branches, no pull requests. Start each
  commit message with the task ID ("T08: ..."). git pull --rebase first.
- Stay inside my own folders (see CLAUDE.local.md). If a change needs
  manifest.yml, package.json or the other member's folders, ask me first and
  keep it in its own small commit.
- Push small commits (at least one a day). When a task's work is on main,
  set it to "Done" with the commit link.
- Test with forge tunnel; only main is deployed to the shared dev site.
- Before relying on another member's work, check the handoff table on the
  hub page and the task's "Depends on" field; if it isn't Done, use mocks.
