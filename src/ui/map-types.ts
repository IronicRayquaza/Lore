// What the Decision Map page gets from its backend. Types only, so the page's
// bundle stays free of backend code.
import type { AtRiskItem, Decision, DecisionState, EdgeType } from '../../packages/schema';

export interface MapSubject {
  id: string;
  name: string;
  aliases: string[];
  /** What stands today; more than one can apply. */
  current: string[];
  /** True when at least one decision no longer stands. */
  changed: boolean;
  lastChangedAt: string;
  contested: boolean;
}
export interface MapSubjects {
  subjects: MapSubject[];
  /** True while the data is the sample ledger, not the real one. */
  sample: boolean;
}

export interface TimelineItem {
  decision: Decision;
  state: DecisionState;
  /** How this decision relates to earlier ones. */
  relations: { type: EdgeType; choice: string }[];
  /** Pages that still state this decision although it was replaced. */
  stalePages: StalePage[];
}
export interface SubjectTimeline {
  id: string;
  name: string;
  items: TimelineItem[];
}

/** A Confluence page that still states a decision which no longer stands. */
export interface StalePage {
  ari: string;
  title: string;
  url: string;
}

/** One decision waiting for a person (T23). */
export interface ReviewEntry {
  subject: string;
  decision: Decision;
  /** The other side of a contradiction; null when the engine was just unsure. */
  conflictsWith: Decision | null;
  /** Current decisions that confirming this one would replace. */
  replaces: Decision[];
}
export interface ReviewQueue {
  /** Oldest first. */
  entries: ReviewEntry[];
}
export interface ReviewOutcome {
  subject: string;
  decision: Decision;
  verdict: 'confirm' | 'reject';
  /** Decisions that stood before this review and no longer do. */
  dropped: { decision: Decision; stalePages: StalePage[] }[];
}

/** The note for a stale page, as a draft or as the posted comment. */
export interface PageUpdate {
  draft: string;
  posted: boolean;
  commentUrl: string | null;
}

export interface AtRisk {
  items: AtRiskItem[];
}
