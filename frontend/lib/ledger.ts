import raw from '@/data/ledger.json';
import { mentionsAny, usedWords } from './plan-reading';

export type State = 'current' | 'superseded' | 'contested' | 'review' | 'rejected';
export type Relation = 'new' | 'supersedes' | 'refines' | 'reaffirms' | 'contradicts';

export interface Ticket {
  key: string;
  title: string;
}
export interface Decision {
  id: string;
  subject: string;
  choice: string;
  quote: string;
  owner: string;
  date: string;
  source: { kind: 'comment' | 'page'; title: string };
  relation: Relation;
  target: string | null;
  keywords: string[];
  links: Ticket[];
}

/** What the visitor settled, by decision id. */
export type Choices = Record<string, 'keep' | 'reject'>;

export interface Shown extends Decision {
  state: State;
  /** The day a newer decision replaced this one. */
  until: string | null;
}
export interface Subject {
  name: string;
  decisions: Shown[];
  contested: boolean;
  review: boolean;
}

export const DECISIONS = raw as Decision[];

/** The sample decision that Lore "isn't sure about". */
const UNSURE = 'release-holiday';

export const START = '2026-09-14';
export const END = '2026-12-14';
const time = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** Where a date sits between the first and the last day, from 0 to 100. */
export const along = (date: string) => ((time(date) - time(START)) / (time(END) - time(START))) * 100;

export const longDate = (date: string) =>
  new Date(time(date)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Later decisions that replace, add to, confirm or disagree with nothing else are on the main line. */
export const isMain = (d: Decision) => d.relation !== 'refines' && d.relation !== 'reaffirms';

function show(decision: Decision, choices: Choices): Shown {
  const next = DECISIONS.find((d) => d.relation === 'supersedes' && d.target === decision.id);
  if (next) return { ...decision, state: 'superseded', until: next.date };

  const rival = DECISIONS.find((d) =>
    decision.relation === 'contradicts'
      ? d.id === decision.target
      : d.relation === 'contradicts' && d.target === decision.id,
  );
  if (rival) {
    if (choices[rival.id] === 'keep') {
      const until = time(rival.date) > time(decision.date) ? rival.date : null;
      return { ...decision, state: 'superseded', until };
    }
    return { ...decision, state: choices[decision.id] === 'keep' ? 'current' : 'contested', until: null };
  }
  if (decision.id === UNSURE) {
    const answer = choices[decision.id];
    return { ...decision, state: answer === 'keep' ? 'current' : answer === 'reject' ? 'rejected' : 'review', until: null };
  }
  return { ...decision, state: 'current', until: null };
}

export function listSubjects(choices: Choices = {}): Subject[] {
  const all = new Map<string, Shown[]>();
  for (const d of DECISIONS) all.set(d.subject, [...(all.get(d.subject) ?? []), show(d, choices)]);
  return [...all].map(([name, decisions]) => ({
    name,
    decisions,
    contested: decisions.some((d) => d.state === 'contested'),
    review: decisions.some((d) => d.state === 'review'),
  }));
}

/** Keeps one side of a disagreement, or undoes that. */
export function keep(choices: Choices, decision: Decision): Choices {
  const rest = Object.fromEntries(
    Object.entries(choices).filter(([id]) => DECISIONS.find((d) => d.id === id)?.subject !== decision.subject),
  );
  return { ...rest, [decision.id]: 'keep' };
}

// ---- Searching and checking a plan, both by matching words ----

/** Words that show a text is about a subject. */
const WORDS: Record<string, string[]> = {
  'session storage': ['session', 'sessions', 'redis'],
  'calls between services': ['service calls', 'internal calls', 'internal api', 'between services', 'between our services', 'grpc', 'call each other'],
  'payment provider': ['payment', 'payments', 'stripe', 'adyen'],
  'frontend framework': ['frontend', 'react', 'vue', 'angular', 'svelte'],
  'product search': ['search', 'opensearch', 'elasticsearch'],
  'release schedule': ['release', 'releases', 'deploy', 'deploys'],
  'build system': ['build server', 'github actions', 'jenkins', 'builds'],
  'product photo storage': ['photo', 'photos', 'images', 's3'],
  'log format': ['log', 'logs', 'logging'],
  'storing money amounts': ['cents', 'decimals', 'money', 'amounts', 'prices'],
  'public API rate limit': ['rate limit', 'api limit', 'requests a minute', 'requests per minute'],
  'error tracking': ['error tracking', 'sentry'],
  'how long we keep orders': ['keep orders', 'old orders', 'delete orders', 'order retention'],
  'feature flags': ['feature flag', 'feature flags', 'launchdarkly'],
  'seller account login': ['seller login', 'seller accounts', 'login'],
  'supported browsers': ['browser', 'browsers', 'chrome', 'safari', 'firefox'],
};

export function matches(subject: Subject, query: string) {
  const wanted = query.trim().toLowerCase();
  return (
    !wanted ||
    subject.name.toLowerCase().includes(wanted) ||
    (WORDS[subject.name] ?? []).some((w) => w.includes(wanted)) ||
    subject.decisions.some((d) => `${d.choice} ${d.owner}`.toLowerCase().includes(wanted))
  );
}

/** Whole words only, so "rest" doesn't match "restart". */
function mentions(text: string, phrase: string) {
  const escaped = phrase.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(text);
}

export interface Finding {
  subject: string;
  verdict: 'replaced' | 'disagree' | 'fits' | 'related';
  old: Shown | null;
  now: Shown[];
  tickets: Ticket[];
}

const URGENCY = { replaced: 0, disagree: 1, related: 2, fits: 3 };

/**
 * A sentence that says what its choice is for ("Use Redis for caching") is
 * about that purpose, so it never lends its choice to a neighbour. Same
 * pattern as the real plan check.
 */
const OWN_PURPOSE =
  /\bfor\s+(?!(?:it|them|this|that|these|those|now|sure|good|example|instance|the time being|all)\b)(?:the\s+|our\s+|a\s+|an\s+|its\s+)?[a-z]/i;

const spellings = (w: string) => [w, `${w}s`];

/**
 * Checks a plan the way Lore does (Astra re-audit R04): sentence by sentence,
 * and only sentences about the subject count. A negation, a move away, one of
 * several alternatives or a comparison never reads as following a choice, so
 * "fits" means the plan clearly uses the decision that stands. Anything less
 * is "related": the decision is shown, with no verdict.
 */
export function checkPlan(plan: string, choices: Choices = {}): Finding[] {
  const text = plan.toLowerCase();
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).filter((x) => x.trim());
  return listSubjects(choices)
    .filter((s) => (WORDS[s.name] ?? []).some((w) => mentions(text, w)))
    .map((s): Finding => {
      const choiceWords = new Set(s.decisions.flatMap((d) => d.keywords));
      // Words that name the subject itself, not one of its choices.
      const naming = (WORDS[s.name] ?? []).filter((w) => !choiceWords.has(w));
      const picks = (x: string) => s.decisions.some((d) => mentionsAny(x, d.keywords, spellings));
      const about = sentences.map((x) => naming.some((w) => mentions(x, w)));
      // A plan found only by a choice's name ("Switch to Adyen") is read whole.
      const own = about.some(Boolean)
        ? sentences.filter(
            (x, i) =>
              about[i] ||
              (!OWN_PURPOSE.test(x) && [i - 1, i + 1].some((j) => about[j] === true && !picks(sentences[j]!))),
          )
        : sentences;
      const follows = (d: Shown) => own.some((x) => usedWords(x, d.keywords, spellings).length > 0);
      const main = s.decisions.filter(isMain);
      const now = main.filter((d) => d.state === 'current' || d.state === 'contested');
      const found = { subject: s.name, old: null, now, tickets: [] };
      if (s.contested) return { ...found, verdict: 'disagree' };
      if (now.some(follows)) return { ...found, verdict: 'fits' };
      const old = main.find((d) => d.state === 'superseded' && follows(d));
      return old ? { ...found, verdict: 'replaced', old, tickets: old.links } : { ...found, verdict: 'related' };
    })
    .sort((a, b) => URGENCY[a.verdict] - URGENCY[b.verdict]);
}
