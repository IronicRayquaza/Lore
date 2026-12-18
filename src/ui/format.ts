// M6 in-product UI: wording and rules shared by the Confluence badge, its popover
// and the Jira panel. Type-only imports, so the UI bundles stay free of zod.
import type { Decision, DecisionState } from '../../packages/schema';

/** One decision found on a page or issue, ready to show. */
export interface ShownDecision {
  subject: string;
  state: DecisionState;
  decision: Decision;
  supersededBy: Decision | null;
  /** True when the replacement was itself replaced later. */
  replacedAgain: boolean;
  /** Current decisions that contradict this one; only for contested. */
  rivals: Decision[];
}

export interface PageDecisions {
  items: ShownDecision[];
  /**
   * True when Lore couldn't read or check the page's latest version, so what
   * it says now may differ and nothing from it shows as current (re-audit R05).
   */
  unverified: boolean;
  /** True while the data is the sample ledger, not the real one. */
  sample: boolean;
}

/** What the Jira panel shows for one issue. */
export interface IssueDecisions {
  /** From pages that mention this issue. */
  reliesOn: ShownDecision[];
  /** Made in this issue's own comments. */
  madeHere: ShownDecision[];
  /** False when the linked pages couldn't be read, so reliesOn may be incomplete. */
  linksChecked: boolean;
  /** Linked pages whose latest version Lore couldn't check (re-audit R05). */
  uncheckedPages: number;
  sample: boolean;
}

export interface Badge {
  title: string;
  tooltip: string;
  icon: string;
}

/** Most urgent first: the badge shows the first state found on the page. */
const URGENCY: DecisionState[] = ['superseded', 'contested', 'pending-review', 'current', 'rejected'];

const dot = (color: string) =>
  `data:image/svg+xml;base64,${btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5" fill="${color}"/></svg>`,
  )}`;
const GREY = dot('#8590A2');

const BADGES: Record<DecisionState, Badge> = {
  superseded: {
    title: 'Decision: Superseded',
    tooltip: 'A later decision replaced one on this page',
    icon: dot('#C9372C'),
  },
  contested: {
    title: 'Decision: Contested',
    tooltip: 'Another current decision contradicts this page',
    icon: dot('#CF9F02'),
  },
  'pending-review': {
    title: 'Decision: In review',
    tooltip: 'A decision on this page is waiting for its owner',
    icon: dot('#CF9F02'),
  },
  current: {
    title: 'Decision: Current',
    tooltip: 'The decisions on this page still stand',
    icon: dot('#22A06B'),
  },
  rejected: {
    title: 'Decision: Rejected',
    tooltip: 'The owner rejected the decision on this page',
    icon: GREY,
  },
};

const NO_DECISIONS: Badge = {
  title: 'No decisions',
  tooltip: 'Lore found no decisions on this page',
  icon: GREY,
};

const UNVERIFIED: Badge = {
  title: 'Decision: Not checked yet',
  tooltip: "Lore hasn't checked the latest version of this page yet",
  icon: GREY,
};

/**
 * The most urgent state on the page. A page whose latest version Lore
 * couldn't check says so, unless it already warns about a replaced or
 * disputed decision (re-audit R05).
 */
export function badgeFor(states: DecisionState[], unverified = false): Badge {
  const top = URGENCY.find((s) => states.includes(s));
  if (unverified && top !== 'superseded' && top !== 'contested') return UNVERIFIED;
  return top ? BADGES[top] : NO_DECISIONS;
}

/** Same order as the badge, so what it warns about is at the top. */
export function byUrgency(a: ShownDecision, b: ShownDecision): number {
  return URGENCY.indexOf(a.state) - URGENCY.indexOf(b.state);
}

export const LOZENGES = {
  superseded: { label: 'Superseded', appearance: 'danger' },
  contested: { label: 'Contested', appearance: 'warning' },
  'pending-review': { label: 'In review', appearance: 'warning' },
  current: { label: 'Current', appearance: 'success' },
  rejected: { label: 'Rejected', appearance: 'neutral' },
} as const satisfies Record<DecisionState, { label: string; appearance: string }>;

/** "2026-11-20T09:00:00.000Z" as "20 November 2026". */
export function longDate(timestamp: string): string {
  return new Date(timestamp).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

const ACRONYMS = /\b(api|ci|sql|ui|url)\b/g;

/**
 * Names and choices come from the engine as it found them, often in lower case.
 * "public api rate limit" reads "Public API rate limit"; "gRPC" stays as it is.
 */
export function sentence(text: string): string {
  const fixed = text.replace(ACRONYMS, (word) => word.toUpperCase());
  return /^[a-z][a-z'-]*(?![\w])/.test(fixed) ? fixed.charAt(0).toUpperCase() + fixed.slice(1) : fixed;
}

export type Owner = { accountId: string } | { name: string } | null;

/** An account when there is one, else the name written in the source. */
export function ownerOf(decision: Pick<Decision, 'ownerAri' | 'ownerName'>): Owner {
  const accountId = /^ari:cloud:identity::user\/(.+)$/.exec(decision.ownerAri ?? '')?.[1];
  if (accountId) return { accountId };
  return decision.ownerName ? { name: decision.ownerName } : null;
}

/**
 * What a Map subject's row says under its name. A subject whose only decision
 * waits for review has nothing current, but says it is waiting (re-audit R03).
 */
export function standsLine(current: string[], waiting: number): string {
  if (current.length > 0) return current.map(sentence).join(' · ');
  return waiting > 0 ? `${waiting} waiting for review` : 'Nothing current';
}
