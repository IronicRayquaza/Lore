// Viewer permissions for the action layer (Member A, T15 follow-up). The
// ledger is read as the app, so before a decision is shown we check that the
// viewing user can open at least one of its sources. Checks run as the user
// and are cached for the life of one action layer (one invocation).
import api, { route } from '@forge/api';
import type { Decision } from '../../packages/schema';
import { parseSourceAri } from '../ingest/aris';

/** Can the current user open this page or Jira issue? */
export type CanView = (sourceAri: string) => Promise<boolean>;

/** Anyone sees everything (tests, and contexts without a user). */
export const allowAll: CanView = async () => true;

async function viewable(response: { ok: boolean; status: number }): Promise<boolean> {
  if (response.ok) return true;
  if (response.status === 401 || response.status === 403 || response.status === 404) return false;
  throw new Error(`permission check failed: HTTP ${response.status}`);
}

/**
 * Checks as the signed-in user, one request per source within a call (the
 * action layer builds a new one for every call, so answers are never shared
 * between people). A Jira comment is checked itself, not through its issue:
 * Jira can limit a comment to a group or role narrower than the issue's
 * viewers, and it answers 404 for a comment the viewer may not read (Astra R01).
 */
export function createUserCanView(): CanView {
  const cache = new Map<string, Promise<boolean>>();
  return (sourceAri) => {
    const ref = parseSourceAri(sourceAri);
    if (!ref) return Promise.resolve(false);
    const key =
      ref.kind === 'confluence-page'
        ? `${ref.cloudId}:page:${ref.pageId}`
        : `${ref.cloudId}:comment:${ref.issueId}:${ref.commentId}`;
    let result = cache.get(key);
    if (!result) {
      result =
        ref.kind === 'confluence-page'
          ? api
              .asUser()
              .requestConfluence(route`/wiki/api/v2/pages/${ref.pageId}`, { headers: { Accept: 'application/json' } })
              .then(viewable)
          : api
              .asUser()
              .requestJira(route`/rest/api/3/issue/${ref.issueId}/comment/${ref.commentId}`, {
                headers: { Accept: 'application/json' },
              })
              .then(viewable);
      // A failed check hides the decision rather than leaking it.
      result = result.catch(() => false);
      cache.set(key, result);
    }
    return result;
  };
}

/** True when the viewer can open at least one source of the decision. */
export async function canSee(canView: CanView, decision: Decision): Promise<boolean> {
  // A check that throws hides the source: a failed lookup never shows anything.
  for (const s of decision.sources) if (await canView(s.ari).catch(() => false)) return true;
  return false;
}

export async function visibleOnly(canView: CanView, decisions: Decision[]): Promise<Decision[]> {
  const keep = await Promise.all(decisions.map((d) => canSee(canView, d)));
  return decisions.filter((_, i) => keep[i]);
}
