// M6 in-product UI, backend side (Member B): the Confluence badge (T12).
import Resolver from '@forge/resolver';
import { isCurrent, type PrecedentActions } from '../../packages/schema';
import { createMockActions } from '../agent/mock';
import { createSeedLedger } from '../agent/mock/seed-ledger';
import { pageAri } from '../ingest/aris';
import { badgeFor, byUrgency, type Badge, type PageDecision, type PageDecisions } from './byline-format';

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
  return pageAri(context.cloudId, content.id);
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

/** Everything the popover shows for one page. */
export async function getPageDecisions(context: ContentContext): Promise<PageDecisions> {
  const ari = pageAriOf(context);
  if (!ari) return { items: [], sample: SAMPLE };
  const { items } = await actions.getDecisionsForContent({ ari });
  const shown = await Promise.all(
    items.map(async ({ subject, decision, state, supersededBy }): Promise<PageDecision> => {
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
    }),
  );
  return { items: shown.sort(byUrgency), sample: SAMPLE };
}

const definitions = new Resolver();
// The page comes from the Forge context, never from the caller's payload.
definitions.define('getPageDecisions', ({ context }) => getPageDecisions(context as ContentContext));
export const resolver = definitions.getDefinitions();
