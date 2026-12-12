# Demo data

`seed.ts` fills an Atlassian site with a made-up online shop, Lumen Market: the Confluence space `LUMENENG` and the Jira project `LUMEN`. The content is in `story.json`: 30 decisions from September to December 2026, plus a few items that only look like decisions.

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
