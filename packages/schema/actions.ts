// contract-v1: the action layer (src/actions, T15) and its mock (T11).
// Frozen after 13 Dec: changes need both members and a CONTRACT entry in the
// Activity log.
//
// Agent actions back the Rovo agent (M7) and the MCP tools (M8); surfaces may
// call them too. UI resolvers back the byline badge, the Jira issue panel
// (M6), the Decision Map and the review queue (M9).
//
// Every action takes one input object and resolves to one output object, both
// JSON-safe. The calling user comes from the Forge context, never the input.
import { z } from 'zod';
import { Ari, AtRiskItem, Decision, Edge, Id, Subject, Timestamp } from './ledger';

export const CONTRACT_VERSION = 'contract-v1';

/** A subject name or alias as a person would type it: "session storage". */
const SubjectQuery = z.string().trim().min(1).max(200);

// ---- Agent actions (M7 + M8) ----

export const GetCurrentDecisionInput = z.object({ subject: SubjectQuery });
export type GetCurrentDecisionInput = z.input<typeof GetCurrentDecisionInput>;
export const GetCurrentDecisionOutput = z.object({
  /** null when no subject matches. */
  subject: Subject.nullable(),
  /** Newest first. More than one only while a contradiction is unresolved. */
  current: z.array(Decision),
  /** True when two or more current decisions contradict each other. */
  contested: z.boolean(),
});
export type GetCurrentDecisionOutput = z.infer<typeof GetCurrentDecisionOutput>;

export const GetDecisionHistoryInput = z.object({ subject: SubjectQuery });
export type GetDecisionHistoryInput = z.input<typeof GetDecisionHistoryInput>;
export const GetDecisionHistoryOutput = z.object({
  subject: Subject.nullable(),
  /** Every decision on the subject, oldest first, rejected ones included. */
  decisions: z.array(Decision),
  /** Edges between those decisions. */
  edges: z.array(Edge),
});
export type GetDecisionHistoryOutput = z.infer<typeof GetDecisionHistoryOutput>;

export const CheckConflictsInput = z.object({
  /** The plan, spec or diff summary to check, in plain text. */
  plan: z.string().trim().min(1).max(20000),
  /** Optional subject hints; the engine also finds subjects in the plan. */
  subjects: z.array(SubjectQuery).max(20).optional(),
});
export type CheckConflictsInput = z.input<typeof CheckConflictsInput>;
export const ConflictVerdict = z.enum([
  /** The plan relies on something a current decision rules out. */
  'conflicts',
  /** The plan matches the current decision. */
  'agrees',
  /** Current decisions on the subject contradict each other. */
  'contested',
  /** The subject is known but nothing on it is current. */
  'no-current-decision',
]);
export type ConflictVerdict = z.infer<typeof ConflictVerdict>;
export const ConflictFinding = z.object({
  subject: Subject,
  verdict: ConflictVerdict,
  /** The part of the plan this finding is about. */
  planExcerpt: z.string().max(500),
  current: z.array(Decision),
  /** The superseded decision the plan still follows, if any. */
  supersededMatch: Decision.nullable(),
  /** One or two sentences, ready to show to a person or an agent. */
  explanation: z.string().max(1000),
  /** Items that relied on the superseded decision; empty when not computed. */
  atRisk: z.array(AtRiskItem),
});
export type ConflictFinding = z.infer<typeof ConflictFinding>;
export const CheckConflictsOutput = z.object({
  /** One finding per subject found in the plan; empty when none matched. */
  findings: z.array(ConflictFinding),
});
export type CheckConflictsOutput = z.infer<typeof CheckConflictsOutput>;

export const DraftPageUpdateInput = z.object({
  /** The current decision the page should reflect. */
  decisionId: Id,
  /** The stale Confluence page. */
  pageAri: Ari,
  /** false returns the draft without posting the comment. Default true. */
  post: z.boolean().default(true),
});
export type DraftPageUpdateInput = z.input<typeof DraftPageUpdateInput>;
export const DraftPageUpdateOutput = z.object({
  pageAri: Ari,
  /** The proposed edit, as the comment body (plain text). */
  draft: z.string().max(10000),
  posted: z.boolean(),
  /** Link to the posted comment; null when not posted. */
  commentUrl: z.url().nullable(),
});
export type DraftPageUpdateOutput = z.infer<typeof DraftPageUpdateOutput>;

// ---- UI resolvers (M6, Decision Map, M9) ----

/** Where a decision stands, from a reader's point of view. */
export const DecisionState = z.enum([
  'current',
  'superseded',
  /** Current, but contradicted by another current decision. */
  'contested',
  /** Waiting for its owner in the review queue. */
  'pending-review',
  'rejected',
]);
export type DecisionState = z.infer<typeof DecisionState>;

export const GetDecisionsForContentInput = z.object({
  /** A Confluence page, a comment, or a Jira issue. */
  ari: Ari,
});
export type GetDecisionsForContentInput = z.input<typeof GetDecisionsForContentInput>;
export const ContentDecision = z.object({
  subject: Subject,
  decision: Decision,
  state: DecisionState,
  /** The decision that replaced it, when state is superseded. */
  supersededBy: Decision.nullable(),
});
export type ContentDecision = z.infer<typeof ContentDecision>;
export const GetDecisionsForContentOutput = z.object({
  /** Decisions sourced from this content or anything inside it. */
  items: z.array(ContentDecision),
});
export type GetDecisionsForContentOutput = z.infer<typeof GetDecisionsForContentOutput>;

export const ListSubjectsInput = z.object({
  /** Filters by canonical name or alias; omit for all. */
  query: z.string().trim().max(200).optional(),
  limit: z.number().int().min(1).max(200).default(50),
});
export type ListSubjectsInput = z.input<typeof ListSubjectsInput>;
export const SubjectSummary = z.object({
  subject: Subject,
  current: z.array(Decision),
  decisionCount: z.number().int().nonnegative(),
  lastChangedAt: Timestamp,
  contested: z.boolean(),
});
export type SubjectSummary = z.infer<typeof SubjectSummary>;
export const ListSubjectsOutput = z.object({
  /** Most recently changed first. */
  subjects: z.array(SubjectSummary),
});
export type ListSubjectsOutput = z.infer<typeof ListSubjectsOutput>;

export const GetBlastRadiusInput = z.object({ decisionId: Id });
export type GetBlastRadiusInput = z.input<typeof GetBlastRadiusInput>;
export const GetBlastRadiusOutput = z.object({
  decisionId: Id,
  items: z.array(AtRiskItem),
  /** When the Teamwork Graph result was cached; null if fetched just now. */
  cachedAt: Timestamp.nullable(),
  /**
   * True when at least one Teamwork Graph lookup still failed after its
   * retries, so items may be missing linked work, people or teams. Added
   * 15 Dec (CONTRACT, agreed by both members); false by default.
   */
  incomplete: z.boolean().default(false),
});
export type GetBlastRadiusOutput = z.infer<typeof GetBlastRadiusOutput>;

export const ListReviewQueueInput = z.object({
  limit: z.number().int().min(1).max(100).default(25),
});
export type ListReviewQueueInput = z.input<typeof ListReviewQueueInput>;
export const ReviewItem = z.object({
  subject: Subject,
  decision: Decision,
  reason: z.enum(['low-confidence', 'contradiction']),
  /** The other side of a contradiction; null for low-confidence items. */
  conflictsWith: Decision.nullable(),
});
export type ReviewItem = z.infer<typeof ReviewItem>;
export const ListReviewQueueOutput = z.object({
  /** Oldest first. */
  items: z.array(ReviewItem),
});
export type ListReviewQueueOutput = z.infer<typeof ListReviewQueueOutput>;

export const ReviewDecisionInput = z.object({
  decisionId: Id,
  verdict: z.enum(['confirm', 'reject']),
  note: z.string().max(1000).optional(),
});
export type ReviewDecisionInput = z.input<typeof ReviewDecisionInput>;
export const ReviewDecisionOutput = z.object({
  /** The decision after the review. */
  decision: Decision,
});
export type ReviewDecisionOutput = z.infer<typeof ReviewDecisionOutput>;

// ---- The action layer ----

/** Implemented for real in src/actions (T15) and by the mock ledger (T11). */
export interface PrecedentActions {
  getCurrentDecision(input: GetCurrentDecisionInput): Promise<GetCurrentDecisionOutput>;
  getDecisionHistory(input: GetDecisionHistoryInput): Promise<GetDecisionHistoryOutput>;
  checkConflicts(input: CheckConflictsInput): Promise<CheckConflictsOutput>;
  draftPageUpdate(input: DraftPageUpdateInput): Promise<DraftPageUpdateOutput>;
  getDecisionsForContent(input: GetDecisionsForContentInput): Promise<GetDecisionsForContentOutput>;
  listSubjects(input: ListSubjectsInput): Promise<ListSubjectsOutput>;
  getBlastRadius(input: GetBlastRadiusInput): Promise<GetBlastRadiusOutput>;
  listReviewQueue(input: ListReviewQueueInput): Promise<ListReviewQueueOutput>;
  reviewDecision(input: ReviewDecisionInput): Promise<ReviewDecisionOutput>;
}

export type ActionName = keyof PrecedentActions;

/** Runtime schemas per action, for validating at the edges (resolvers, agent, MCP). */
export const ACTION_SCHEMAS = {
  getCurrentDecision: { input: GetCurrentDecisionInput, output: GetCurrentDecisionOutput },
  getDecisionHistory: { input: GetDecisionHistoryInput, output: GetDecisionHistoryOutput },
  checkConflicts: { input: CheckConflictsInput, output: CheckConflictsOutput },
  draftPageUpdate: { input: DraftPageUpdateInput, output: DraftPageUpdateOutput },
  getDecisionsForContent: { input: GetDecisionsForContentInput, output: GetDecisionsForContentOutput },
  listSubjects: { input: ListSubjectsInput, output: ListSubjectsOutput },
  getBlastRadius: { input: GetBlastRadiusInput, output: GetBlastRadiusOutput },
  listReviewQueue: { input: ListReviewQueueInput, output: ListReviewQueueOutput },
  reviewDecision: { input: ReviewDecisionInput, output: ReviewDecisionOutput },
} as const satisfies Record<ActionName, { input: z.ZodType; output: z.ZodType }>;

/** The four actions exposed to the Rovo agent (M7) and as MCP tools (M8). */
export const AGENT_ACTIONS = [
  'getCurrentDecision',
  'getDecisionHistory',
  'checkConflicts',
  'draftPageUpdate',
] as const satisfies readonly ActionName[];
