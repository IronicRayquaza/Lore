# Lore

**Know which team decision still stands.**

Teams change their minds in Jira comments while the old Confluence page stays online. Lore is an Atlassian Forge app that finds the decisions in your pages and comments, works out when a newer one replaces an older one, and warns people, Rovo and coding agents before they build on a decision that no longer holds.

Built for [Codegeist 2026](https://codegeist.devpost.com/) (Apps for Software Teams).

- Website: https://lore-decisions.vercel.app
- Try it in your browser, no install: https://lore-decisions.vercel.app/playground
- How it works and setup guide: https://lore-decisions.vercel.app/how-it-works

## What it does

| Where | What you see |
| --- | --- |
| **Confluence page** | A label under the title says whether the page's decisions still stand: Current, Superseded, Contested or In review. Click it to see what replaced a decision, who decided and where. |
| **Jira work item** | A Decisions panel lists the decisions the ticket depends on and flags any that were replaced. Open it from the apps button under the title. |
| **Decision Map** | A full page in Confluence (Apps > Decision Map): every subject, its history, the work at risk from each overturned decision, and a review queue. |
| **Rovo** | The Lore agent answers "what did we decide about X, and who changed it?" with links to the source page or comment. |
| **Coding agents** | Through the Atlassian MCP server, an agent can check a plan against the team's decisions before it writes code. |

Lore never edits your pages. When it is unsure, or two decisions disagree, it asks a person on the Decision Map. It can draft a note for an out-of-date page, and that note is posted as a comment only when someone clicks a second time.

## How it works

```
Confluence page edits ─┐
                       ├─> prefilter ─> extract ─> resolve subject ─> reconcile ─> ledger ─> label, panel, map, Rovo, MCP
Jira comments ─────────┘    (free)      (LLM)      (aliases + LLM)   (per subject) (Forge SQL)
                                                                                     │
                                                         Teamwork Graph ─> work at risk (as the viewer)
```

1. **Capture.** Product triggers and an async queue pick up page edits and new Jira comments. An hourly backfill can also walk one space and one project.
2. **Extract.** A free rule-based prefilter skips text with no decision in it. The rest goes to Forge LLMs (Claude Haiku), which return a schema-checked decision: subject, choice, rationale, owner, date and the exact quote.
3. **Resolve and reconcile.** Each decision is matched to a subject (known aliases, word match, then one consolidation call). A serial reconcile job per subject compares it with the current decisions and labels the link SUPERSEDES, REFINES, REAFFIRMS or CONTRADICTS.
4. **Ledger.** Decisions and their typed links live in Forge SQL as a small temporal graph. Nothing is deleted: a supersession closes the older decision's validity.
5. **Blast radius.** For an overturned decision, Lore asks the Teamwork Graph for linked Jira work items, page owners, contributors and their teams, as the signed-in user, so people only see what they're allowed to see.
6. **Surfaces.** One shared action layer (`src/actions`) serves the UI Kit label and panel, the Custom UI Decision Map, the Rovo agent and skill, and the MCP tools.

Lore runs entirely on Atlassian's platform, with no server of its own. Its answers leave Atlassian only if a site admin turns on MCP access so a coding agent can ask for them.

Measured on the labelled demo set (30 decisions, 5 non-decisions): extraction 94% precision and 100% recall, all 6 supersessions found, no reaffirmation mislabelled, and all 30 dates right (`npm run eval`).

## For Codegeist judges

Install Lore from the private installation link in our Devpost submission. That is our running copy, so there is nothing to build or configure: it reads the real ledger, and Forge LLM use is billed to us, capped at 200,000 tokens per site per day.

- You need an Atlassian Cloud site with Confluence, Jira and Rovo where you can install apps, and permission to create a Confluence space and a Jira project for the demo content.
- Add Lore to Confluence first, then Jira, so pages and Jira comments share one ledger.
- Then follow [Try it on your site](#try-it-on-your-site) below.

The rest of this section is for running your own copy from the source code, for example after judging.

## Run it yourself

### What you need

- Node.js 22.23.4 or later
- The Forge CLI: `npm install -g @forge/cli`, then `forge login`
- An Atlassian Cloud site with Confluence, Jira and Rovo, where you can install apps. A [Forge demo site](https://developer.atlassian.com/platform/forge/) works well; free developer sites don't have Rovo.

### Deploy

```bash
git clone https://github.com/IronicRayquaza/Lore.git
cd Lore
npm ci                      # installs packages and builds the Decision Map page
forge register              # gives the app your own ID in manifest.yml
forge deploy -e development
forge install -e development --site your-site.atlassian.net --product confluence
forge install -e development --site your-site.atlassian.net --product jira
```

Install Confluence first: it is the required product, and Jira joins the same installation, so pages and comments share one ledger.

After changing the Decision Map (`static/decision-map`), run `npm run build` before `forge deploy`, or Forge deploys the old page.

### Settings (Forge variables)

Set them with `forge variables set -e development <NAME> <value>`, then deploy again so the app picks them up.

| Variable | Default | What it does |
| --- | --- | --- |
| `LEDGER_SOURCE` | sample data | Set to `real` to read the ledger. Otherwise every surface shows built-in sample decisions. |
| `LLM_ENABLED` | off | Set to `true` to let Lore find decisions with Forge LLMs. While it's off, nothing new is extracted. |
| `LLM_DAILY_TOKEN_CAP` | `200000` | Most tokens Lore may use per site per day (UTC). |
| `TWG_PAGE_ISSUES_QUERY_KEY` | none | Key of the persisted Teamwork Graph query that finds Jira work items linked from a page (see below). Without it, work at risk still lists owners, contributors and teams, but not linked work items. |
| `BACKFILL_SPACE_KEY`, `BACKFILL_PROJECT_KEY` | none | One Confluence space and one Jira project to read from the start, one page an hour. Without them, Lore reads only Confluence pages created or edited, and Jira comments posted, after install. Edits to an existing Jira comment are not read. |
| `ADMIN_ACTION` | none | Maintenance, for development: `export:<id>`, `reset:<id>`, `relabel:<id>` or `reopen:<id>`. Runs once on the next five-minute check. See `src/ledger/admin.ts`. |

**Cost.** Atlassian bills Forge LLM use to the app's developer, so keep `LLM_ENABLED` off until you need it. Loading the demo content uses about 60,000 to 80,000 tokens.

**Teamwork Graph query.** Persisted query keys belong to one app, so register this Cypher query for your app and put its key in `TWG_PAGE_ISSUES_QUERY_KEY`:

```
MATCH (page:ConfluencePage {ari: $id})-[:content_entity_links_entity]->(item:JiraWorkItem) RETURN item
```

How we registered it:

1. Get your app's ID from `manifest.yml` after `forge register` (`app.id`, in the form `ari:cloud:ecosystem::app/<uuid>`).
2. Open the [Teamwork Graph Query Builder](https://teamwork-graph.atlassian.com/query-builder), signed in to the Atlassian account that owns the app, and build a new query with the Cypher above.
3. Add one parameter, `id`, of type ARI (it receives the Confluence page's ARI), and save the query for your app ID.
4. The saved query's ID is the key: it is the last part of the saved query's URL (`.../query-builder/saved-queries/<key>`). Set it with `forge variables set -e development TWG_PAGE_ISSUES_QUERY_KEY <key>` and deploy again.

You can also register it with the API: `POST https://<your-site>.atlassian.net/gateway/api/twg/cypher-queries` with `appId`, `name`, `cypher` and `paramsSchema` (one `id` parameter of type ARI) returns the `queryKey`; sending the same query again returns the same key. See [Persisted Cypher queries](https://developer.atlassian.com/platform/teamwork-graph/persisted-cypher-queries/). Lore runs it with `customQuery(queryKey, queryParams: { id: <page ARI> }, first: 25)`.

Teamwork Graph calls run only as the signed-in user, so work at risk is looked up when someone opens it, not in the background.

**When the Teamwork Graph is briefly unavailable.** The Teamwork Graph sometimes answers "Permission checks are temporarily unavailable" for a few minutes (seen on 14 and 16 Dec 2026, on every site and for every caller). Lore retries briefly, then shows the last good list of linked Jira work items, saved for up to a week, with the time it is from. Each saved work item is shown only to someone Jira says can open it, and nothing saved is shown after the graph refuses access. Page people and teams are never saved, so during an outage they are missing until the graph answers again. With no saved result, the Map says "Couldn't check linked work right now" and a plan check says "Lore couldn't check all linked work just now"; nothing is shown as safe. Reload or ask again a few minutes later.

To check the key works on your app: deploy after setting it, load the demo content, open the Decision Map, pick "Session store" and open the superseded Postgres decision. Work at risk should list LUMEN-1 and LUMEN-2. Without a working key it lists only people and teams, and a plan check says linked work items weren't checked.

### Try it on your site

1. In Confluence, open **Apps > Decision Map**. While the Map has no decisions it offers **Load demo content**, which creates the "Lumen Market Engineering" space (LUMENENG) and the LUMEN Jira project as you, with 30 decisions over three months. Keep the page open while it creates them. If the site already has a LUMEN project or a LUMENENG space, nothing is created: Lore never changes existing projects or spaces.
2. Wait while Lore reads the new pages and comments. Creating the content takes a few minutes; reading it and working out which decisions replaced which takes longer, because links between decisions are worked out a minute or so after the decisions themselves. The Map updates by itself for ten minutes; after that, reload it.
3. Open "ADR-001: Where we store user sessions": the label under the title says Superseded, because Redis replaced Postgres in a comment on LUMEN-3. Click it for the comment.
4. Open LUMEN-1 in Jira and open the Decisions panel from the apps button under the title. (A Jira admin can choose "Show for all work items" in the panel's menu.)
5. On the Decision Map, "Session store" shows work at risk: LUMEN-1 and LUMEN-2. "Public API rate limit" waits for review, because two decisions disagree.
6. Ask the Lore agent in Rovo: "What's our call on session storage, and who changed it?"

To use Lore from a coding agent, see [`src/agent/MCP.md`](src/agent/MCP.md). The reusable agent skill is [`skills/lore/SKILL.md`](skills/lore/SKILL.md).

## Develop

```bash
npm run typecheck   # tsc --noEmit
npm run lint        # eslint, then forge lint
npm test            # vitest, over 330 tests, no network and no LLM calls
npm run eval        # scores seed/recorded/ledger.json against seed/expected.json
```

Tests never call the real Forge LLM: `test/setup.ts` replaces it with a stub that throws. The eval scores a recorded ledger, because the engine's LLM runs only inside Forge. To record a new one, use `ADMIN_ACTION=export:<id>`, then `scripts/fetch-ledger.mjs`. The demo data and the eval are described in [`seed/README.md`](seed/README.md).

CI runs the typecheck, lint, tests and eval on every push to main.

### Layout

| Path | What's there |
| --- | --- |
| `manifest.yml` | Forge modules and scopes. Module keys still say `precedent-*`, the app's first name, because renaming a key breaks installed sites. |
| `packages/schema` | zod contract shared by every part: decisions, links, action inputs and outputs |
| `src/ingest` | product events, backfill, the queue consumer and pipeline |
| `src/extract` | prefilter, LLM extraction, token budget |
| `src/resolve` | subject matching, consolidation, supersession and reconcile |
| `src/ledger` | Forge SQL repository, migrations, admin actions |
| `src/graph` | Teamwork Graph blast radius, with retries and a last-good fallback for outages |
| `src/actions` | the shared action layer: current decision, history, plan check, review, page drafts |
| `src/ui` | Confluence label, Jira panel, Decision Map backend, demo loader |
| `static/decision-map` | Decision Map page (React, Atlassian Design System, Custom UI) |
| `src/agent` | Rovo agent and MCP handlers, sample-data mock |
| `skills/lore` | open agent skill describing when and how to use Lore's tools |
| `seed` | Lumen Market demo data, expected answers, eval |
| `test` | vitest suites |

### Why "Precedent" still appears

Lore was called Precedent during the first days of the build. The old name is kept in exactly two places, on purpose:

- **Forge module keys** in `manifest.yml` (`precedent-llm`, `precedent-agent`, `precedent-skill`, `precedent-mcp`). Forge identifies a module by its key, so renaming one would break sites that already have Lore installed. Users never see these keys.
- **The old demo marker** in `seed/content.ts`. Demo spaces and projects made before the rename carry the text "Demo data made by the Precedent seed script.", and Lore still recognises it so it never mistakes that demo content for a site's own.

Everything else, including the app name, package name, code and docs, says Lore.

## Team

Satyam Singh and Pratham Singh, for Codegeist 2026. Lumen Market and everyone in it are made up. Lore is not an Atlassian product.

## License

Lore is released under the [MIT License](LICENSE). Copyright (c) 2026 Satyam Singh and Pratham Singh.

Third-party packages keep their own licences. The `@forge/*` packages are provided by Atlassian under the [Atlassian Developer Terms](https://developer.atlassian.com/platform/marketplace/atlassian-developer-terms/) and are installed from npm, not copied into this repository.
