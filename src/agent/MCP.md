# Use Lore from Claude Code

Lore's MCP server lets a coding agent check a plan against the team's decisions before it writes code.

## 1. Allow external access (once per site)

You need to be a site or organization admin, and Rovo must be on for the site.

1. Install Lore on the site.
2. Go to [admin.atlassian.com](https://admin.atlassian.com) and choose your organization.
3. Open **Apps > Sites > your site**. In the **Site settings** menu, open **Connected apps > Lore > View app details**, and under **Tools** turn on **Expose tools to MCP-compatible apps**.

Access is off by default. **Reinstalling the app turns it off again.**

## 2. Connect Claude Code

```
claude mcp add --transport http lore https://mcp.atlassian.com/forge/607b1e8b-fd51-4359-8a8d-f3226d31859a
```

Start `claude`, type `/mcp`, choose `lore`, and sign in. Pick the site where Lore is installed.

## 3. Try it

> Check this plan with Lore before I build it: we'll keep user sessions in Postgres, add an index to the session table, and run a nightly cleanup job.

On the seeded demo site, the answer should say that Redis replaced Postgres on 20 November 2026, link the comment on LUMEN-3, and list LUMEN-1 and LUMEN-2 as at risk.

To have this happen without asking, add this to your project's `CLAUDE.md`:

```
Before you plan or build anything that makes a technical choice, check it with
Lore's check-conflicts tool. If it conflicts or is contested, stop and show
me the current decision with its link. If it finds nothing, say Lore couldn't
establish whether the plan follows a recorded decision; that is not approval.
```

When `check-conflicts` finds nothing, its reply carries a `note` saying so. No finding means Lore couldn't tell, not that the plan is fine.

## Tools

| Tool | Input | What it gives you |
| --- | --- | --- |
| `get-current-decision` | `subject` | What stands today, with owner and source |
| `get-decision-history` | `subject` | Every decision on the subject and how each one changed it |
| `check-conflicts` | `plan`, and optionally `subjects` separated by commas | Conflicts, contradictions and work at risk |
| `draft-page-update` | `page` (link or ID) | A suggested correction for an outdated page |

No tool changes anything in Jira or Confluence. In the development environment, tool names end in `_development`.

## If it doesn't work

| What you see | What to do |
| --- | --- |
| The site isn't offered when you sign in | Do step 1, then sign in again |
| Some tools are missing | Turn them on in step 1, then restart Claude Code |
| "Give the Confluence page as a link or a page ID" | Pass `page`; outside Rovo there is no open page to use |
| "The decision ledger could not be read" | Check `forge logs -e development` |
