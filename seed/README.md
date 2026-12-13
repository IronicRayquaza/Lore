# Demo data

`seed.ts` fills an Atlassian site with a made-up online shop, Lumen Market: the Confluence space `LUMENENG` and the Jira project `LUMEN`. The content is in `story.json` and the right answers are in `expected.json`: 30 decisions from September to December 2026, plus a few items that only look like decisions.

Two ways to load it:

- **From the app:** open the Decision Map on a site with no decisions and press **Load demo content**. No token needed. You need permission to create Jira projects and Confluence spaces (`src/ui/demo.ts`).
- **With the script:** the steps below. Use it when you need `--reset` or the IDs for the eval.

## Set up once

1. Create an API token **without scopes** at https://id.atlassian.com/manage-profile/security/api-tokens. Your account needs permission to create Jira projects and Confluence spaces on the site.
2. Make a file called `.env.seed` in the repo root. Git ignores it.

   ```
   SEED_SITE=https://my-site.atlassian.net
   SEED_EMAIL=you@example.com
   SEED_API_TOKEN=your-token
   ```

## Run

From the repo root:

| Command | What it does |
| --- | --- |
| `node seed/seed.ts --dry-run` | Lists what would be created. Contacts nothing. |
| `node seed/seed.ts` | Creates the space and project. Stops if they already exist. |
| `node seed/seed.ts --reset` | **Permanently deletes** the earlier seed, then creates it again. |

`--reset` only deletes a space or project that this script made. If a run stops halfway, use `--reset` to start over.

## Good to know

- Jira and Confluence show today's date on everything. The real date and owner are in the text of each page and comment.
- Install Precedent first if you want it to pick up the content as it is created.
- The IDs of everything created are saved in `seed/out/`, which git ignores. The eval (T13) uses them.

## Eval

`node seed/eval.ts` scores the engine against `expected.json`: how many decisions it found (M2), whether related decisions share a subject, and whether each link has the right type (M3). It lists every mistake.

It needs two files in `seed/recorded/`:

| File | What it is |
| --- | --- |
| `ledger.json` | The ledger after the engine has processed the demo data: `{ "decisions": [...], "edges": [...] }`, in the shapes from `packages/schema`. |
| `ids.json` | A copy of the `seed/out/` file from the same seed run. |

To score other files, run `node seed/eval.ts ledger.json ids.json`. With `--strict` it fails when a target is missed: 80% extraction precision, every supersession found, and no reaffirmation mislabelled.

The engine's LLM only runs inside Forge, so the eval can't run the engine itself. After changing a prompt, record a new `ledger.json`.
