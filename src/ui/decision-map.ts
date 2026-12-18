// M6 Decision Map, backend side (Member B, T22): the list of subjects, one
// subject's timeline, and the work at risk from a replaced decision.
import type Resolver from '@forge/resolver';
import { z } from 'zod';
import { Id, isCurrent, type Decision, type DecisionState, type Edge } from '../../packages/schema';
import { SAMPLE, actions } from '../agent/actions';
import type { AtRisk, MapSubjects, SubjectTimeline, TimelineItem } from './map-types';
import { loadRevisions, pageArisOf, stalePagesOf, type LoadRevisions } from './review';

/** The same rules as the contract's DecisionState, worked out from a subject's history. */
export function stateIn(decision: Decision, decisions: Decision[], edges: Edge[]): DecisionState {
  if (decision.status === 'rejected') return 'rejected';
  if (decision.validTo !== null) return 'superseded';
  const current = new Set(decisions.filter(isCurrent).map((d) => d.id));
  const contested = edges.some(
    (e) =>
      e.type === 'CONTRADICTS' &&
      [e.fromId, e.toId].includes(decision.id) &&
      current.has(e.fromId) &&
      current.has(e.toId),
  );
  if (contested) return 'contested';
  return decision.status === 'proposed' ? 'pending-review' : 'current';
}

/** The most subjects the Map lists at once. */
export const MAP_LIMIT = 200;

/** Contested subjects first, then the most recently changed. */
export async function getMapSubjects(): Promise<MapSubjects> {
  const { subjects } = await actions.listSubjects({ limit: MAP_LIMIT });
  return {
    capped: subjects.length >= MAP_LIMIT,
    subjects: subjects
      .map(({ subject, current, decisionCount, lastChangedAt, contested }) => ({
        id: subject.id,
        name: subject.canonicalName,
        aliases: subject.aliases,
        // A confirmed decision repeats the choice it confirms. A decision still
        // in review isn't current yet, so the list leaves it out (Astra R03),
        // except where two decisions contradict: both sides stay visible.
        current: [
          ...new Set(current.filter((d) => contested || d.status !== 'proposed').map((d) => d.choice)),
        ],
        changed: decisionCount > current.length,
        lastChangedAt,
        contested,
      }))
      .sort((a, b) => Number(b.contested) - Number(a.contested)),
    sample: SAMPLE,
  };
}

/** How a decision relates to older ones. Two older decisions can make the same choice; say it once. */
export function relationsOf(decision: Decision, decisions: Decision[], edges: Edge[]): TimelineItem['relations'] {
  const found = edges
    .filter((e) => e.fromId === decision.id)
    .map((e) => ({ type: e.type, choice: decisions.find((d) => d.id === e.toId)?.choice ?? '' }));
  return [...new Map(found.map((r) => [`${r.type} ${r.choice}`, r])).values()];
}

/** Newest first. null when the subject no longer exists. */
export async function getSubjectTimeline(
  name: string,
  revisionsOf: LoadRevisions = loadRevisions,
): Promise<SubjectTimeline | null> {
  const { subject, decisions, edges } = await actions.getDecisionHistory({ subject: name });
  if (!subject) return null;
  // Every page's latest read version in one query (re-audit R05).
  const revisions = await revisionsOf(pageArisOf(decisions.filter((d) => d.validTo !== null)));
  const items: TimelineItem[] = decisions
    .map((decision) => ({
      decision,
      state: stateIn(decision, decisions, edges),
      relations: relationsOf(decision, decisions, edges),
      stalePages: decision.validTo === null ? [] : stalePagesOf(decision, { decisions, edges }, revisions),
    }))
    .reverse();
  return { id: subject.id, name: subject.canonicalName, items };
}

export async function getAtRisk(decisionId: string): Promise<AtRisk> {
  const { items, incomplete, cachedAt } = await actions.getBlastRadius({ decisionId });
  return { items, incomplete, cachedAt };
}

const SubjectPayload = z.object({ subject: z.string().trim().min(1).max(255) });
const DecisionPayload = z.object({ decisionId: Id });

export function defineDecisionMap(resolver: Resolver): void {
  resolver.define('getMapSubjects', () => getMapSubjects());
  resolver.define('getSubjectTimeline', ({ payload }) => getSubjectTimeline(SubjectPayload.parse(payload).subject));
  resolver.define('getAtRisk', ({ payload }) => getAtRisk(DecisionPayload.parse(payload).decisionId));
}
