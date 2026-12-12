// contract-v1: ledger entities shared by the engine (Member A) and every
// surface (Member B). Frozen after 13 Dec: changes need both members and a
// CONTRACT entry in the Activity log.
import { z } from 'zod';

/** Atlassian resource identifier, e.g. ari:cloud:confluence:<site>:page/123. */
export const Ari = z.string().startsWith('ari:cloud:').max(255);
export type Ari = z.infer<typeof Ari>;

/** Opaque ledger id (a UUID today; callers must not parse it). */
export const Id = z.string().min(1).max(36);
export type Id = z.infer<typeof Id>;

/** ISO-8601 timestamp with a UTC offset, e.g. 2026-12-12T10:00:00.000Z. */
export const Timestamp = z.iso.datetime({ offset: true });
export type Timestamp = z.infer<typeof Timestamp>;

export const Confidence = z.number().min(0).max(1);

/**
 * proposed: waiting for its owner (below the go-live threshold or contradicting).
 * confirmed: live. rejected: an owner said no; kept for history, never current.
 */
export const DecisionStatus = z.enum(['proposed', 'confirmed', 'rejected']);
export type DecisionStatus = z.infer<typeof DecisionStatus>;

/**
 * Edges always point from the newer decision to the older one:
 * "new SUPERSEDES old", "new REFINES old", and so on.
 */
export const EdgeType = z.enum(['SUPERSEDES', 'REFINES', 'REAFFIRMS', 'CONTRADICTS']);
export type EdgeType = z.infer<typeof EdgeType>;

export const ClassifiedBy = z.enum(['llm', 'human']);
export type ClassifiedBy = z.infer<typeof ClassifiedBy>;

export const SourceKind = z.enum(['confluence-page', 'confluence-comment', 'jira-comment']);
export type SourceKind = z.infer<typeof SourceKind>;

export const Subject = z.object({
  id: Id,
  canonicalName: z.string().min(1).max(255),
  /** Lower-case, whitespace-collapsed names that resolve to this subject. */
  aliases: z.array(z.string().min(1).max(255)),
  createdAt: Timestamp,
});
export type Subject = z.infer<typeof Subject>;

/** Where a decision was found: the citation every surface shows. */
export const Source = z.object({
  id: Id,
  decisionId: Id,
  /** The page or comment the decision text came from. */
  ari: Ari,
  /** The page or Jira issue that holds it (equal to ari for a page). */
  containerAri: Ari,
  kind: SourceKind,
  /** Page or comment version the text was read at; null if unknown. */
  version: z.number().int().nonnegative().nullable(),
  url: z.url().max(2048),
  /** Page title or issue key + summary, for display. */
  title: z.string().max(500).nullable(),
});
export type Source = z.infer<typeof Source>;

export const Decision = z.object({
  id: Id,
  subjectId: Id,
  /** What was decided, in a few words: "Redis for session storage". */
  choice: z.string().min(1).max(500),
  rationale: z.string().max(4000),
  /** Verbatim excerpt from the source, at most 280 characters. */
  quote: z.string().max(280),
  ownerAri: Ari.nullable(),
  /**
   * Owner's name as written in the source ("Asha Rao"), for display when
   * there is no account to link. Added 12 Dec, before the freeze; optional so
   * contract-v1 data without it stays valid.
   */
  ownerName: z.string().max(200).nullable().optional(),
  confidence: Confidence,
  status: DecisionStatus,
  /** When the decision was made (taken from the source). */
  validFrom: Timestamp,
  /** When a later decision superseded it; null while it still stands. */
  validTo: Timestamp.nullable(),
  createdAt: Timestamp,
  sources: z.array(Source),
});
export type Decision = z.infer<typeof Decision>;

export const Edge = z.object({
  id: Id,
  /** The newer decision. */
  fromId: Id,
  /** The older decision it relates to. */
  toId: Id,
  type: EdgeType,
  classifiedBy: ClassifiedBy,
  confidence: Confidence,
  at: Timestamp,
});
export type Edge = z.infer<typeof Edge>;

/** Something that may be wrong because the decision it relied on changed (M5). */
export const AtRiskItem = z.object({
  ari: Ari,
  kind: z.enum(['jira-issue', 'confluence-page', 'user', 'team']),
  title: z.string().max(500),
  url: z.url().max(2048).nullable(),
  /** How it is connected, e.g. "linked issue", "page owner", "contributor", "team". */
  relation: z.string().max(100),
  hops: z.union([z.literal(1), z.literal(2)]),
});
export type AtRiskItem = z.infer<typeof AtRiskItem>;

/** A decision is current while it has no valid_to and has not been rejected. */
export function isCurrent(decision: Pick<Decision, 'validTo' | 'status'>): boolean {
  return decision.validTo === null && decision.status !== 'rejected';
}

/** The normal form used for subject_aliases.alias: trimmed, lower-case, single spaces. */
export function normalizeAlias(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}
