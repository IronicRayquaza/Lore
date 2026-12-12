// M6 in-product UI, backend side (Member B): the Confluence badge (T12) and the
// Jira issue panel (T16).
import Resolver from '@forge/resolver';
import { isCurrent, type ContentDecision, type PrecedentActions } from '../../packages/schema';
import { createMockActions } from '../agent/mock';
import { createSeedLedger } from '../agent/mock/seed-ledger';
import { badgeFor, byUrgency, type Badge, type IssueDecisions, type PageDecisions, type ShownDecision } from './format';
import { linkedPageIds } from './linked-pages';

// Sample data until the real action layer lands (T15): then swap this for it
// and set SAMPLE to false.
const actions: PrecedentActions = createMockActions({ ledger: createSeedLedger() });
const SAMPLE = true;

/** The parts of the Forge payload and context that identify the page. */
interface ContentContext {
  cloudId?: string;
  extension?: { content?: { id?: string | number; type?: string } };
}

/** null for anything but a page: blog posts are not ingested. */
export function pageAriOf(context: ContentContext): string | null {
  const content = context.extension?.content;
  if (!context.cloudId || !content?.id || content.type !== 'page') return null;
  return `ari:cloud:confluence:${context.cloudId}:page/${content.id}`;
}

/** Fills the badge under the page title. Runs on every page view. */
export async function bylineProperties(payload: ContentContext): Promise<Partial<Badge>> {
  try {
    const ari = pageAriOf(payload);
    const items = ari ? (await actions.getDecisionsForContent({ ari })).items : [];
    return badgeFor(items.map((i) => i.state));
  } catch (error) {
    // An empty reply keeps the neutral title from the manifest.
    console.error('byline: badge failed', error);
    return {};
  }
}

/** Adds what a surface needs beyond the contract's content decision. */
async function toShown({ subject, decision, state, supersededBy }: ContentDecision): Promise<ShownDecision> {
  const base = {
    subject: subject.canonicalName,
    state,
    decision,
    supersededBy,
    replacedAgain: supersededBy !== null && !isCurrent(supersededBy),
  };
  if (state !== 'contested') return { ...base, rivals: [] };
  const history = await actions.getDecisionHistory({ subject: subject.canonicalName });
  const rivalIds = history.edges
    .filter((e) => e.type === 'CONTRADICTS' && [e.fromId, e.toId].includes(decision.id))
    .map((e) => (e.fromId === decision.id ? e.toId : e.fromId));
  return {
    ...base,
    rivals: history.decisions.filter((d) => rivalIds.includes(d.id) && isCurrent(d)),
  };
}

async function decisionsIn(ari: string): Promise<ShownDecision[]> {
  const { items } = await actions.getDecisionsForContent({ ari });
  return (await Promise.all(items.map(toShown))).sort(byUrgency);
}

/** Everything the popover shows for one page. */
export async function getPageDecisions(context: ContentContext): Promise<PageDecisions> {
  const ari = pageAriOf(context);
  return { items: ari ? await decisionsIn(ari) : [], sample: SAMPLE };
}

interface IssueContext {
  cloudId?: string;
  siteUrl?: string;
  extension?: { issue?: { id?: string | number } };
}

/** Everything the Jira panel shows for one issue. */
export async function getIssueDecisions(context: IssueContext): Promise<IssueDecisions> {
  const { cloudId, siteUrl } = context;
  const issueId = context.extension?.issue?.id;
  if (!cloudId || !issueId) throw new Error('issue panel: no issue in the Forge context');

  const [madeHere, links] = await Promise.all([
    decisionsIn(`ari:cloud:jira:${cloudId}:issue/${issueId}`),
    // A failed lookup must not look like "no decisions".
    linkedPageIds(String(issueId), siteUrl).catch((error: unknown) => {
      console.error('issue panel: linked pages failed', error);
      return null;
    }),
  ]);
  const perPage = await Promise.all(
    (links ?? []).map((id) => decisionsIn(`ari:cloud:confluence:${cloudId}:page/${id}`)),
  );
  return {
    // One decision can be found on several pages.
    reliesOn: [...new Map(perPage.flat().map((d) => [d.decision.id, d])).values()].sort(byUrgency),
    madeHere,
    linksChecked: links !== null,
    sample: SAMPLE,
  };
}

const definitions = new Resolver();
// The page or issue comes from the Forge context, never from the caller's payload.
definitions.define('getPageDecisions', ({ context }) => getPageDecisions(context as ContentContext));
definitions.define('getIssueDecisions', ({ context }) => getIssueDecisions(context as IssueContext));
export const resolver = definitions.getDefinitions();
