// M9 review UI, backend side (Member B, T23): the queue of decisions waiting for
// a person, the verdict on one, and the note on a page that still states a
// replaced decision. The rules themselves live in the action layer (T21).
import type Resolver from '@forge/resolver';
import { z } from 'zod';
import { Id, isCurrent, type Decision, type Edge, type PrecedentActions } from '../../packages/schema';
import { createLedgerActions, pageStates, type MapReviewActions, type MapReviewContext } from '../actions';
import { pagePreviewId } from '../actions/confluence';
import { LedgerRepo, type PageRevision } from '../ledger/repo';
import { SAMPLE, actions } from '../agent/actions';
import type { PageUpdate, ReviewEntry, ReviewOutcome, ReviewQueue, StalePage } from './map-types';

type ReviewLayer = PrecedentActions & Partial<MapReviewActions>;
type History = { decisions: Decision[]; edges: Edge[] };

/** The latest version Lore read of each page, by page ARI (re-audit R05). */
export type Revisions = Map<string, PageRevision>;
export type LoadRevisions = (pageAris: string[]) => Promise<Revisions>;

let repo: LedgerRepo | undefined;
/** One query for all the pages. Sample data has no pages to read, so none. */
export const loadRevisions: LoadRevisions = async (pageAris) =>
  SAMPLE || pageAris.length === 0 ? new Map() : (repo ??= new LedgerRepo()).pageRevisions(pageAris);

/** The Confluence pages the decisions were read from. */
export const pageArisOf = (decisions: Decision[]): string[] => [
  ...new Set(decisions.flatMap((d) => d.sources.filter((s) => s.kind === 'confluence-page').map((s) => s.ari))),
];

/** What stands today in place of a replaced or rejected decision; null if nothing does. */
export function replacementOf(decision: Decision, { decisions, edges }: History): Decision | null {
  const byId = new Map(decisions.map((d) => [d.id, d]));
  const seen = new Set<string>();
  let at = decision;
  while (!isCurrent(at)) {
    if (seen.has(at.id)) return null;
    seen.add(at.id);
    const id = at.id;
    const successor = edges.filter((e) => e.type === 'SUPERSEDES' && e.toId === id).at(-1)?.fromId;
    // Rejecting one side of a contradiction leaves the other side standing.
    const winner = edges
      .filter((e) => e.type === 'CONTRADICTS' && [e.fromId, e.toId].includes(id))
      .map((e) => byId.get(e.fromId === id ? e.toId : e.fromId))
      .find((d) => d !== undefined && isCurrent(d));
    const next = (successor && byId.get(successor)) || winner;
    if (!next) return null;
    at = next;
  }
  return at.id === decision.id ? null : at;
}

/**
 * Confluence pages that still state a superseded decision. A page
 * that was since corrected (it states a newer decision on the subject) is left
 * out, by the same rule as the page badge (Astra R05). So is a page whose
 * latest version Lore couldn't check: it may say something else now, and
 * draftPageUpdate refuses it (re-audit R05).
 */
export function stalePagesOf(decision: Decision, history: History, revisions: Revisions = new Map()): StalePage[] {
  const standing = replacementOf(decision, history);
  if (decision.validTo === null || decision.status === 'rejected' || standing?.status !== 'confirmed') return [];
  const open = new Set(history.decisions.filter(isCurrent).map((d) => d.id));
  if (history.edges.some((e) => e.type === 'CONTRADICTS' &&
    ((e.fromId === standing.id && open.has(e.toId)) || (e.toId === standing.id && open.has(e.fromId))))) return [];
  const upToDate = new Set(standing.sources.map((s) => s.ari));
  const onPage = (ari: string) =>
    history.decisions.filter(
      (d) => d.subjectId === decision.subjectId && d.sources.some((s) => s.ari === ari || s.containerAri === ari),
    );
  const stillStated = (ari: string) => {
    const page = pageStates(onPage(ari), ari, revisions.get(ari) ?? null);
    return !page.unverified && page.decisions.some((d) => d.id === decision.id);
  };
  const pages = new Map(decision.sources.filter((s) => s.kind === 'confluence-page').map((s) => [s.ari, s]));
  return [...pages.values()]
    .filter((s) => !upToDate.has(s.ari) && stillStated(s.ari))
    .map((s) => ({ ari: s.ari, title: s.title ?? 'Confluence page', url: s.url }));
}

export async function getReviewQueue(layer: ReviewLayer = actions): Promise<ReviewQueue> {
  const [pending, { items }] = await Promise.all([
    layer.unfinishedReviews?.() ?? [], layer.listReviewQueue({ limit: 100 }),
  ]);
  const resuming = new Set(pending.map((p) => p.subject.id));
  const queued = new Set<string>();
  const waiting = items.filter(({ subject, decision, conflictsWith }) => {
    if (resuming.has(subject.id)) return false;
    // When both sides of a contradiction wait, one entry settles both.
    const pair = JSON.stringify([decision.id, conflictsWith?.id].sort());
    if (queued.has(pair)) return false;
    queued.add(pair);
    return true;
  });
  const histories = new Map<string, Promise<History>>();
  const entries = await Promise.all(
    waiting.map(async ({ subject, decision, conflictsWith }): Promise<ReviewEntry> => {
      const base = { subject: subject.canonicalName, decision, conflictsWith };
      const history = histories.get(subject.id) ?? layer.getDecisionHistory({ subject: subject.canonicalName });
      histories.set(subject.id, history);
      const { decisions, edges } = await history;
      const replaces = (id: string) => {
        const older = new Set(edges.filter((e) => e.type === 'SUPERSEDES' && e.fromId === id).map((e) => e.toId));
        return decisions.filter((d) => isCurrent(d) && older.has(d.id));
      };
      return { ...base, replaces: replaces(decision.id), rivalReplaces: conflictsWith ? replaces(conflictsWith.id) : [] };
    }),
  );
  const interrupted = pending.map(({ subject, decision, verdict }) => ({
    subject: subject.canonicalName, decision, resume: verdict, conflictsWith: null, replaces: [],
  }));
  return { entries: [...interrupted, ...entries] };
}

/** null when the decision is no longer waiting, for example because someone else reviewed it. */
export async function review(
  decisionId: string,
  verdict: 'confirm' | 'reject',
  layer: ReviewLayer = actions,
  revisionsOf: LoadRevisions = loadRevisions,
  { rivalId, resume, replaces }: MapReviewContext = {},
): Promise<ReviewOutcome | null> {
  const { items } = await layer.listReviewQueue({ limit: 100 });
  const pairs = new Map(items.flatMap(({ decision, conflictsWith, subject }) => {
    if (decision.id === decisionId) return [[conflictsWith?.id ?? null, subject] as const];
    if (conflictsWith?.id === decisionId) return [[decision.id, subject] as const];
    return [];
  }));
  // An older caller may omit the pair only when there is a single answer.
  if (rivalId === undefined && pairs.size > 1) return null;
  const other = rivalId === undefined ? [...pairs.keys()][0] : rivalId;
  const entry = !resume && other !== undefined ? pairs.get(other) : undefined;
  const pending = entry || resume === false ? undefined
    : (await layer.unfinishedReviews?.())?.find((p) => p.decision.id === decisionId && p.verdict === verdict);
  const subject = (entry ?? pending?.subject)?.canonicalName;
  if (!subject) return null;
  const before = await layer.getDecisionHistory({ subject });
  const decision = layer.reviewForMap
    ? await layer.reviewForMap({ decisionId, verdict, rivalId: other, resume, replaces })
    : (await layer.reviewDecision({ decisionId, verdict })).decision;
  if (!decision) return null;
  const after = await layer.getDecisionHistory({ subject });

  const stood = new Set(before.decisions.filter(isCurrent).map((d) => d.id));
  const dropped = after.decisions.filter((d) => d.id !== decisionId && stood.has(d.id) && !isCurrent(d));
  const revisions = await revisionsOf(pageArisOf(dropped));
  return {
    subject,
    decision,
    verdict,
    dropped: dropped.map((d) => ({ decision: d, stalePages: stalePagesOf(d, after, revisions) })),
  };
}

/**
 * Drafts the note for a page that states a replaced decision, and posts it as a
 * comment when asked. The caller names only the replaced decision and the page;
 * what stands instead is worked out here.
 */
export async function updatePage(
  input: { subject: string; decisionId: string; pageAri: string; post: boolean; previewId?: string },
  layer: ReviewLayer = actions,
  sample = SAMPLE,
  revisionsOf: LoadRevisions = loadRevisions,
): Promise<PageUpdate | null> {
  const history = await layer.getDecisionHistory({ subject: input.subject });
  const stale = history.decisions.find((d) => d.id === input.decisionId);
  const standing = stale && replacementOf(stale, history);
  if (!stale || !standing) return null;
  const revisions = await revisionsOf([input.pageAri]);
  if (!stalePagesOf(stale, history, revisions).some((p) => p.ari === input.pageAri)) return null;
  // Sample data never reaches a real page, so don't claim that it did.
  const post = input.post && !sample;
  const request = { decisionId: standing.id, pageAri: input.pageAri, post };
  if (layer.pageUpdateForMap) {
    return layer.pageUpdateForMap({ ...request, staleId: stale.id, previewId: input.previewId });
  }
  // In-memory sample actions have no Confluence version or real comment writer.
  const preview = await layer.draftPageUpdate({ ...request, post: false });
  const version = revisions.get(input.pageAri)?.version ?? 0;
  const previewId = pagePreviewId(input.pageAri, version, stale.id, standing.id, preview.draft);
  const result = post && previewId === input.previewId ? await layer.draftPageUpdate(request) : preview;
  return { draft: result.draft, posted: result.posted, commentUrl: result.commentUrl, previewId };
}

const ReviewPayload = z.object({
  decisionId: Id, verdict: z.enum(['confirm', 'reject']), rivalId: Id.nullable(), resume: z.boolean(), replaces: z.array(Id),
});
const PagePayload = z.object({
  subject: z.string().trim().min(1).max(255),
  decisionId: Id,
  pageAri: z.string().max(255),
  previewId: z.string().length(64).optional(),
});

export function defineReview(resolver: Resolver): void {
  resolver.define('getReviewQueue', () => getReviewQueue());
  resolver.define('reviewDecision', ({ payload, context }) => {
    const { decisionId, verdict, ...card } = ReviewPayload.parse(payload);
    // Astra R02: the reviewer is whoever Forge says made the request, never the payload.
    const layer = SAMPLE ? actions : createLedgerActions(undefined, { reviewer: context.accountId });
    return review(decisionId, verdict, layer, loadRevisions, card);
  });
  resolver.define('draftPageUpdate', ({ payload }) => updatePage({ ...PagePayload.parse(payload), post: false }));
  resolver.define('postPageUpdate', ({ payload }) => updatePage({ ...PagePayload.parse(payload), post: true }));
}
