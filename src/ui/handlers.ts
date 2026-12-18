// M6 in-product UI, backend side (Member B): the Confluence badge (T12), the
// Jira issue panel (T16), the Decision Map (T22, in decision-map.ts) and its
// review queue (T23, in review.ts) and demo loader (S06, in demo.ts).
import Resolver from '@forge/resolver';
import { isCurrent, type ContentDecision } from '../../packages/schema';
import { SAMPLE, actions } from '../agent/actions';
import { issueAri, pageAri } from '../ingest/aris';
import { defineDecisionMap } from './decision-map';
import { defineDemo } from './demo';
import { badgeFor, byUrgency, type Badge, type IssueDecisions, type PageDecisions, type ShownDecision } from './format';
import { linkedPageIds } from './linked-pages';
import { defineReview, loadRevisions, type LoadRevisions } from './review';

/** The parts of the Forge payload and context that identify the page. */
interface ContentContext {
  cloudId?: string;
  extension?: { content?: { id?: string | number; type?: string } };
}

/** null for anything but a page: blog posts are not ingested. */
export function pageAriOf(context: ContentContext): string | null {
  const content = context.extension?.content;
  if (!context.cloudId || !content?.id || content.type !== 'page') return null;
  return pageAri(context.cloudId, content.id);
}

/** How many of the pages Lore couldn't check at their latest version (re-audit R05). */
async function uncheckedOf(aris: string[], revisionsOf: LoadRevisions): Promise<number> {
  const revisions = await revisionsOf(aris);
  return aris.filter((ari) => revisions.get(ari)?.outcome === 'unverified').length;
}

/**
 * Fills the badge under the page title. Runs on every page view. Forge calls it
 * with (payload, context), so it takes one argument: the context must never
 * reach the revisions loader.
 */
export const bylineProperties = (payload: ContentContext): Promise<Partial<Badge>> => badgeProperties(payload);

/** The badge for a page, with the page versions loader swappable for tests. */
export async function badgeProperties(
  payload: ContentContext,
  revisionsOf: LoadRevisions = loadRevisions,
): Promise<Partial<Badge>> {
  try {
    const ari = pageAriOf(payload);
    if (!ari) return badgeFor([]);
    const [{ items }, unchecked] = await Promise.all([
      actions.getDecisionsForContent({ ari }),
      uncheckedOf([ari], revisionsOf),
    ]);
    return badgeFor(
      items.map((i) => i.state),
      unchecked > 0,
    );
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
export async function getPageDecisions(
  context: ContentContext,
  revisionsOf: LoadRevisions = loadRevisions,
): Promise<PageDecisions> {
  const ari = pageAriOf(context);
  if (!ari) return { items: [], unverified: false, sample: SAMPLE };
  const [items, unchecked] = await Promise.all([decisionsIn(ari), uncheckedOf([ari], revisionsOf)]);
  return { items, unverified: unchecked > 0, sample: SAMPLE };
}

interface IssueContext {
  cloudId?: string;
  siteUrl?: string;
  extension?: { issue?: { id?: string | number } };
}

/** Everything the Jira panel shows for one issue. */
export async function getIssueDecisions(
  context: IssueContext,
  revisionsOf: LoadRevisions = loadRevisions,
): Promise<IssueDecisions> {
  const { cloudId, siteUrl } = context;
  const issueId = context.extension?.issue?.id;
  if (!cloudId || !issueId) throw new Error('issue panel: no issue in the Forge context');

  const [madeHere, links] = await Promise.all([
    decisionsIn(issueAri(cloudId, issueId)),
    // A failed lookup must not look like "no decisions".
    linkedPageIds(String(issueId), siteUrl).catch((error: unknown) => {
      console.error('issue panel: linked pages failed', error);
      return null;
    }),
  ]);
  const pages = (links ?? []).map((id) => pageAri(cloudId, id));
  const [perPage, uncheckedPages] = await Promise.all([
    Promise.all(pages.map((ari) => decisionsIn(ari))),
    uncheckedOf(pages, revisionsOf),
  ]);
  return {
    // One decision can be found on several pages.
    reliesOn: [...new Map(perPage.flat().map((d) => [d.decision.id, d])).values()].sort(byUrgency),
    madeHere,
    linksChecked: links !== null,
    uncheckedPages,
    sample: SAMPLE,
  };
}

const definitions = new Resolver();
// The page or issue comes from the Forge context, never from the caller's payload.
definitions.define('getPageDecisions', ({ context }) => getPageDecisions(context as ContentContext));
definitions.define('getIssueDecisions', ({ context }) => getIssueDecisions(context as IssueContext));
defineDecisionMap(definitions);
defineReview(definitions);
defineDemo(definitions);
export const resolver = definitions.getDefinitions();
