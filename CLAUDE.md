# Precedent: team status protocol

Live status lives in Notion (use the Notion MCP tools):
- Hub page: https://app.notion.com/p/433aa578a79081f99240dd3df4f2d18d
- Task board data source: collection://433aa578-a790-8100-9119-000b5f631453
- Activity log data source: collection://433aa578-a790-81dd-996e-000b516ef600
- Milestones and tasks page: https://app.notion.com/p/433aa578a7908120b496d95123b133bc
- Architecture page: https://app.notion.com/p/433aa578a79081ea806affd9b7fcefd9
Offline copies of the plan: docs/plan/*.md in this repo.

Who I am: read CLAUDE.local.md ("I am Member A" or "I am Member B").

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
- PR opened: set "In review" and put the PR link in Notes.
- Merged to main: set "Done".
After each change, add one Activity log row:
  Update = one line, Who = "Member X via Claude Code", Task ID = T##,
  PR link = the PR URL if there is one.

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
- Work on a branch named after the task (t08-extract). Never commit to main.
- Stay inside my own folders (see CLAUDE.local.md). If a change needs
  manifest.yml, package.json or the other member's folders, ask me first and
  keep it in its own small PR.
- Open small PRs (at least one a day). When I open one, set the task to
  "In review" with the PR link; when it merges, set "Done".
- Test with forge tunnel; don't deploy to the shared dev site from a branch.
- Before relying on another member's work, check the handoff table on the
  hub page and the task's "Depends on" field; if it isn't Done, use mocks.
