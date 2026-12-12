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
}
export interface SubjectTimeline {
  id: string;
  name: string;
  items: TimelineItem[];
}

export interface AtRisk {
  items: AtRiskItem[];
}
