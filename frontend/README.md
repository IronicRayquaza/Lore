# Precedent website

The public site: a landing page, a playground with sample decisions, and a setup guide. Next.js, Tailwind and Framer Motion. It stands on its own and doesn't call Atlassian or any other service.

| Command | What it does |
| --- | --- |
| `npm install` | Installs what the site needs |
| `npm run dev` | Runs it at http://localhost:3000 |
| `npm run build` | Makes the production build |
| `npm run typecheck` | Checks the types |
| `npm run data` | Rebuilds `data/ledger.json` from `../seed` after the demo story changes |

- **Copy:** approved on the "Website copy" page in Notion. Change it there first.
- **Links:** the install, video and GitHub links are in `lib/site.ts`. While a link is `null`, the site leaves it out or points to the setup guide.
- **Vercel:** set the root directory to `frontend`.
