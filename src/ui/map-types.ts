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
  /** True when the list hit its limit, so there may be more subjects (re-audit R08). */
  capped: boolean;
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
  /** A partially saved review can only finish the original verdict. */
  resume?: 'confirm' | 'reject';
  subject: string;
  decision: Decision;
  /** The other side of a contradiction; null when the engine was just unsure. */
  conflictsWith: Decision | null;
  /** Current decisions that confirming this one would replace. */
  replaces: Decision[];
  /** Additional decisions closed by keeping the other side. */
  rivalReplaces?: Decision[];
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
  previewId: string;
  draft: string;
  posted: boolean;
  commentUrl: string | null;
}

export interface AtRisk {
  items: AtRiskItem[];
  /**
   * True when items may be missing: a Teamwork Graph lookup failed, wasn't
   * made (no query key on this site), or came back full (re-audit R09).
   */
  incomplete: boolean;
  /** When the items were saved, if they are a last good result reused during an outage. */
  cachedAt: string | null;
}

/** Why the demo can't be loaded: the names are taken, or the person may not create them. */
export type DemoProblem = 'exists' | 'forbidden';

/** Loading the demo content from inside the app (S06). */
export interface DemoStatus {
  /** unavailable: the app doesn't have the permissions yet. */
  phase: 'unavailable' | 'ready' | 'started' | 'loaded';
  done: number;
  total: number;
  /** Milliseconds since 1970; null until loaded. */
  loadedAt: number | null;
  /** False while finding decisions is turned off. */
  reads: boolean;
  /** Wait this long before the next call. */
  waitSeconds: number;
  problem: DemoProblem | null;
}
