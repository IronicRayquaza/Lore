# Decision Map

A full page in Confluence (**Apps > Decision Map**): every subject, how its decisions changed, and the work at risk. React and Atlassian Design System, in Forge Custom UI.

Forge deploys the `build` folder, which is not in git:

- `npm ci` builds it.
- After changing or pulling changes to this page, run `npm run build` before `forge deploy`. Otherwise Forge deploys the old page.

**Waiting for review** lists the decisions that need a person (T23). Keeping, confirming or rejecting one takes one click; a note on an out-of-date page is drafted first and posted only when asked.

The backend is `src/ui/decision-map.ts` and `src/ui/review.ts`. Styles must stay in `.css` files: Forge blocks inline `<style>` tags, and allowing them can force a major version.
