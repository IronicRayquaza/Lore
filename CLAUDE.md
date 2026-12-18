# Lore: notes for coding agents

Lore is an Atlassian Forge app (Confluence + Jira) that records team decisions,
works out which newer decision replaced an older one, and shows what still
stands. Read README.md first: it covers what Lore does, how to deploy your own
copy, the Forge variables and the folder layout. This file adds the rules that
keep a change from breaking something.

## Commands

```bash
npm ci              # install; also builds the Decision Map page
npm run typecheck   # tsc --noEmit
npm run lint        # eslint, then forge lint
npm test            # vitest; no network, no LLM calls
npm run eval        # scores the recorded ledger against seed/expected.json
npm run build       # rebuild static/decision-map before any forge deploy
```

Run typecheck, lint and tests before you commit. CI runs the same, plus the eval.

## Deploying your own copy

- Run `forge register` first, so `manifest.yml` gets your own app ID. Never deploy
  under the original app ID.
- Deploy to `development` and test there (`forge deploy -e development`, or
  `forge tunnel` while you work). Treat `production` as live for real users.
- Install Confluence before Jira, so both share one installation and one ledger.
- After changing `static/decision-map`, run `npm run build` before deploying, or
  Forge ships the old page.
- On Windows, run the Forge CLI from PowerShell or cmd. In Git Bash it can lose
  the saved login.

## Costs

Forge LLM use is billed to the app's developer. `LLM_ENABLED` is off by default:
keep it off unless you need new decisions extracted, and keep a
`LLM_DAILY_TOKEN_CAP`. Loading the demo content uses about 60,000 to 80,000
tokens. Tests and the eval never call the LLM (`test/setup.ts` stubs it).

## Rules for changes

- **Shared contract.** `packages/schema` and the action inputs and outputs in
  `src/actions` are used by every surface: the Confluence label, Jira panel,
  Decision Map, Rovo agent and MCP tools. Change them only on purpose, update
  every caller, and keep `skills/lore/SKILL.md` and `src/agent/MCP.md` in step.
- **Module keys.** Keys in `manifest.yml` still say `precedent-*` (the app's
  first name). Don't rename them: a new key breaks installed sites.
- **Migrations.** Forge SQL migrations in `src/ledger` only ever get added. Never
  edit or reorder one that has shipped.
- **Never claim more than Lore knows.** A decision in review is not current; a
  plan check with no finding is not approval; incomplete work at risk is never
  shown as "nothing at risk". Keep this true in UI text, agent notes and the skill.
- **Permissions.** Teamwork Graph and source checks run as the signed-in user.
  Don't move them to `asApp` or into queues to make them faster: people would see
  work they can't open.
- **Lore never edits pages.** It may only post a drafted comment after a second,
  explicit click.
- **Forge handlers.** Forge calls a handler with `(payload, context)`. Don't give
  a handler a second parameter of your own: Forge's context will fill it.
- **Tests.** A bug fix comes with a test that fails without the fix. Sample mode
  (the default `LEDGER_SOURCE`) uses `src/agent/mock`; keep it consistent with
  the engine's rules.

## Secrets and private data

Never commit `.env`, Forge or Atlassian API tokens, installation links, or site
URLs and user data from a real site. `CLAUDE.local.md` and
`.claude/settings.local.json` are for personal notes and are git-ignored.

## Copy

User-facing text is plain English: short sentences, no jargon, say what the
person can do next. Lumen Market and its people are made up; keep demo data that
way.
