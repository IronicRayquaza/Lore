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

type CheckResponse = { ok: boolean; status: number; headers?: { get(name: string): string | null } };
type Check = () => Promise<CheckResponse>;

function viewable(response: CheckResponse): boolean {
  if (response.ok) return true;
  if (response.status === 401 || response.status === 403 || response.status === 404) return false;
  throw new Error(`permission check failed: HTTP ${response.status}`);
}

/** Requests in flight at once per call: a Map over a big ledger must not flood Jira or Confluence (Astra R08). */
export const MAX_CHECKS_IN_FLIGHT = 8;
/** Longest wait honoured from a 429's Retry-After before the one retry. */
const MAX_RETRY_WAIT_MS = 2000;

/** Runs at most `limit` tasks at once, the rest in order as slots free up. */
export function limiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async (task) => {
    if (active >= limit) await new Promise<void>((go) => waiting.push(go));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

/** One retry after a 429 (rate limited), waiting what Retry-After asks, capped. */
async function withRetry(check: Check, sleep: (ms: number) => Promise<void>): Promise<CheckResponse> {
  const first = await check();
  if (first.status !== 429) return first;
  const seconds = Number(first.headers?.get('Retry-After') ?? '1');
  await sleep(Math.min(MAX_RETRY_WAIT_MS, Number.isFinite(seconds) ? seconds * 1000 : 1000));
  return check();
}

export interface UserCanViewDeps {
  checkPage?: (pageId: string) => Promise<CheckResponse>;
  checkComment?: (issueId: string, commentId: string) => Promise<CheckResponse>;
  maxInFlight?: number;
  sleep?: (ms: number) => Promise<void>;
}

const asUserPage = (pageId: string) =>
  api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}`, { headers: { Accept: 'application/json' } });
const asUserComment = (issueId: string, commentId: string) =>
  api.asUser().requestJira(route`/rest/api/3/issue/${issueId}/comment/${commentId}`, {
    headers: { Accept: 'application/json' },
  });

/**
 * Checks as the signed-in user, one request per source within a call (the
 * action layer builds a new one for every call, so answers are never shared
 * between people). A Jira comment is checked itself, not through its issue:
 * Jira can limit a comment to a group or role narrower than the issue's
 * viewers, and it answers 404 for a comment the viewer may not read (Astra R01).
 */
export function createUserCanView(deps: UserCanViewDeps = {}): CanView {
  const checkPage = deps.checkPage ?? asUserPage;
  const checkComment = deps.checkComment ?? asUserComment;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const run = limiter(deps.maxInFlight ?? MAX_CHECKS_IN_FLIGHT);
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
      const check: Check =
        ref.kind === 'confluence-page' ? () => checkPage(ref.pageId) : () => checkComment(ref.issueId, ref.commentId);
      // A failed check rejects (it is not a "no"): canSee hides the source and
      // checkVisible reports that something couldn't be checked (Astra re-audit R01).
      result = run(() => withRetry(check, sleep)).then(viewable);
      result.catch(() => {}); // handled by whoever awaits it
      cache.set(key, result);
    }
    return result;
  };
}

/** Can the viewer open a source of this decision: yes, no, or unknown (every source that wasn't a no failed to check). */
async function sight(canView: CanView, decision: Decision): Promise<'yes' | 'no' | 'unknown'> {
  let failed = false;
  for (const s of decision.sources) {
    try {
      if (await canView(s.ari)) return 'yes';
    } catch {
      failed = true;
    }
  }
  return failed ? 'unknown' : 'no';
}

/** True when the viewer can open at least one source of the decision. A check that fails hides it. */
export async function canSee(canView: CanView, decision: Decision): Promise<boolean> {
  return (await sight(canView, decision)) === 'yes';
}

export async function visibleOnly(canView: CanView, decisions: Decision[]): Promise<Decision[]> {
  return (await checkVisible(canView, decisions)).visible;
}

/**
 * The decisions the viewer can see, and those whose check failed: hidden too,
 * but the caller must not treat the answer as complete (Astra re-audit R01).
 */
export async function checkVisible(
  canView: CanView,
  decisions: Decision[],
): Promise<{ visible: Decision[]; unchecked: Decision[] }> {
  const seen = await Promise.all(decisions.map((d) => sight(canView, d)));
  return {
    visible: decisions.filter((_, i) => seen[i] === 'yes'),
    unchecked: decisions.filter((_, i) => seen[i] === 'unknown'),
  };
}
