// T15 shared action layer (Member A): contract-v1 actions over the real
// ledger. Same behaviour as Member B's mock (src/agent/mock), which the
// surfaces were built against; every input and output is validated with
// ACTION_SCHEMAS, so shapes can't drift.
//
// No LLM calls here, so none of these actions costs anything:
// - checkConflicts matches subjects by alias and decisions by the words of
//   their choice (free). A plan that doesn't name the subject still matches
//   when it puts a subject word and a choice together ("sessions in Postgres").
//   A Haiku judgement can come later behind LLM_ENABLED.
// - getBlastRadius (and checkConflicts' atRisk) read the Teamwork Graph as the
//   viewer (T19); free, but only works in a user's request.
// - draftPageUpdate posts the draft as a page comment, as the person asking,
//   only when post is true (the Rovo agent always asks with post: false).
import {
  ACTION_SCHEMAS,
  isCurrent,
  normalizeAlias,
  type ActionName,
  type Decision,
  type DecisionState,
  type DraftPageUpdateInput,
  type DraftPageUpdateOutput,
  type Edge,
  type PrecedentActions,
  type ReviewDecisionInput,
  type Subject,
} from '../../packages/schema';
import { blastRadius, type BlastResult } from '../graph/blast';
import { parseSourceAri } from '../ingest/aris';
import { LedgerRepo, type PageRevision } from '../ledger/repo';
import { contentWords, sameSubjectName } from '../resolve/resolve';
import { draftToStorage, pagePreviewId, pageVersionAsUser, postPageCommentAsUser, type PostPageComment } from './confluence';
import { measurementKeys, mentionsAny, statementsAbout, usedWords } from './plan-reading';
import { kvsReviewLock, kvsReviewLog, type ReviewLock, type ReviewLog } from './review-log';
import { committedView, disputeKey, finishReview, planReview } from './review-write';
import { canSee, checkVisible, createUserCanView, seenAs, visibleOnly, type CanView } from './visibility';

export interface LedgerActionDeps {
  postPageComment?: PostPageComment;
  pageVersion?: (pageId: string) => Promise<number>;
  /** Who is looking: decisions are shown only if their source can be opened. */
  canView?: CanView;
  /** What a superseded decision puts at risk (T19). */
  blast?: (decision: Decision) => Promise<BlastResult>;
  /** Where reviews record what they changed, so they can be undone. */
  reviewLog?: ReviewLog;
  /** One review of a dispute at a time (Astra R02). */
  reviewLock?: ReviewLock;
  /**
   * Atlassian account id of the person reviewing, from the Forge resolver
   * context (never from the payload). reviewDecision refuses without it.
   */
  reviewer?: string;
}

type Outputs = { [K in ActionName]: Awaited<ReturnType<PrecedentActions[K]>> };

function output<K extends ActionName>(name: K, value: Outputs[K]): Outputs[K] {
  return ACTION_SCHEMAS[name].output.parse(value) as Outputs[K];
}

const newestFirst = (a: Decision, b: Decision) => Date.parse(b.validFrom) - Date.parse(a.validFrom);
/** Most pages of the review queue read to fill one answer with visible items. */
const MAX_QUEUE_PAGES = 8;
/** "16 Dec 2026, 15:26 UTC": readable in an answer, whoever's time zone. */
const utc = (iso: string) => {
  const d = new Date(iso);
  const month = d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' });
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${month} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
};
const latest = (times: string[]) => times.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));

/** Whole-word match, so "rest" doesn't match "restart". */
function mentions(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i').test(text);
}

/** Words that name a choice ("Postgres", "Redis", "weekly"), not filler. */
const FILLER = new Set(['every', 'each', 'use', 'using', 'only', 'all', 'new', 'one', 'per', 'after', 'before', 'from', 'with', 'without']);
export function choiceWords(choice: string): string[] {
  return normalizeAlias(choice)
    .split(/[^a-z0-9-]+/)
    .filter((w) => w.length >= 3 && !FILLER.has(w) && !/^\d+$/.test(w));
}

/** Words too common to say what a plan is about, as a subject or as a choice. */
const COMMON = new Set([
  'account', 'activity', 'amount', 'api', 'app', 'application', 'backend', 'cache', 'change', 'code', 'customer', 'daily',
  'data', 'database', 'default', 'engine', 'file', 'format', 'framework', 'frontend', 'hour', 'internal', 'keep', 'library',
  'limit', 'main', 'minute', 'month', 'number', 'order', 'own', 'page', 'policy', 'process', 'product', 'provider', 'public',
  'request', 'server', 'service', 'shared', 'site', 'storage', 'store', 'support', 'system', 'table', 'team', 'time', 'tool',
  'type', 'user', 'version', 'week', 'year',
]);
/** "policies" -> "policy", "indexes" -> "index", "sessions" -> "session"; "class" stays. */
export function singular(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && (w.endsWith('sses') || w.endsWith('xes'))) return w.slice(0, -2);
  return w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
}
/** The plural a plan would write: "policy" -> "policies", "index" -> "indexes". */
function plural(w: string): string {
  if (/[^aeiou]y$/.test(w)) return `${w.slice(0, -1)}ies`;
  return w.endsWith('ss') || w.endsWith('x') ? `${w}es` : `${w}s`;
}
/**
 * Every spelling of a word a plan might use. "-ies" could come from "-y"
 * ("policies") or "-ie" ("cookies"), so both are kept.
 */
export function wordForms(w: string): string[] {
  const one = singular(w);
  const forms = new Set([w, one, plural(one), `${one}s`]);
  if (one !== w && w.endsWith('ies')) forms.add(w.slice(0, -1));
  return [...forms];
}
const telling = (w: string) => w.length >= 3 && !wordForms(w).some((f) => COMMON.has(f));
const mentionsWord = (text: string, w: string) => wordForms(w).some((f) => mentions(text, f));

/** Subject words a plan can be recognised by: "session", not "user" or "storage". */
export function subjectWords(s: Subject): string[] {
  // Raw words, not contentWords' output: it trims "policies" to "policie".
  const words = [s.canonicalName, ...s.aliases]
    .flatMap((name) => normalizeAlias(name).split(/[^a-z0-9]+/))
    .filter((w) => contentWords(w).length > 0 && telling(w));
  const byKey = new Map<string, string>();
  for (const w of words) if (!byKey.has(singular(w))) byKey.set(singular(w), w);
  return [...byKey.values()];
}

/**
 * The words that show a plan picked this choice. A subject word inside the
 * choice ("Redis removes sessions") proves nothing. A plan that names the
 * subject may fall back to all the choice's words; one that doesn't name it
 * may not.
 */
function choiceKeys(d: Decision, subjectKeys: string[], named: boolean, subject: string): string[] {
  const measures = measurementKeys(d.choice, subject);
  if (measures) return measures;
  const keys = new Set(subjectKeys.map(singular));
  const all = choiceWords(d.choice);
  const own = all.filter((w) => telling(w) && !keys.has(singular(w)));
  return own.length > 0 || !named ? own : all;
}

/** What a plan says about one subject's decisions, read sentence by sentence. */
interface Evidence {
  /** Decisions the plan uses, each with the first sentence that uses it. */
  used: Map<string, { decision: Decision; sentence: string; words: string[] }>;
  /** A sentence that names the subject, for the excerpt when nothing is used. */
  naming?: string;
}

/**
 * Only sentences about the subject count, so "Use Redis for caching" says
 * nothing about sessions. A sentence that picks a choice without naming the
 * subject counts when the sentence next to it names the subject and picks
 * nothing itself ("Sign-in needs sessions. We will use Postgres.").
 */
function readPlan(
  sentences: string[],
  subject: Subject,
  decisions: Decision[],
  named: boolean,
): Evidence {
  const words = subjectWords(subject);
  const names = [subject.canonicalName, ...subject.aliases];
  const spellings = named ? (w: string) => [w] : wordForms;
  const keys = new Map(decisions.map((d) => [d.id, choiceKeys(d, words, named, subject.canonicalName)]));
  const picks = (s: string) => decisions.some((d) => mentionsAny(s, keys.get(d.id)!, spellings));
  const about = (s: string) => names.some((a) => mentions(s, a)) || words.some((w) => mentionsWord(s, w));
  const evidence: Evidence = { used: new Map(), naming: sentences.find(about) };
  for (const s of statementsAbout(sentences, about, picks)) {
    for (const d of decisions) {
      if (evidence.used.has(d.id)) continue;
      const found = usedWords(s, keys.get(d.id)!, spellings);
      if (found.length) evidence.used.set(d.id, { decision: d, sentence: s, words: found });
    }
  }
  return evidence;
}

/**
 * What stands on a subject: its confirmed current decisions, plus a proposal
 * only as one side of an open contradiction with another current decision
 * (so a dispute shows both sides). A proposal on its own, or one waiting to
 * replace a confirmed decision (a SUPERSEDES that review hasn't confirmed),
 * stays in the review queue and the history and is never the answer until
 * someone confirms it (Astra R03, re-audit 17 Dec).
 */
export function standing(current: Decision[], edges: Edge[]): Decision[] {
  const ids = new Set(current.map((d) => d.id));
  const confirmed = new Set(current.filter((d) => d.status === 'confirmed').map((d) => d.id));
  const waiting = new Set(
    edges.filter((e) => e.type === 'SUPERSEDES' && confirmed.has(e.toId)).map((e) => e.fromId),
  );
  const disputed = new Set(
    edges
      .filter((e) => e.type === 'CONTRADICTS' && e.fromId !== e.toId && ids.has(e.fromId) && ids.has(e.toId))
      .flatMap((e) => [e.fromId, e.toId]),
  );
  return current.filter((d) => d.status !== 'proposed' || (disputed.has(d.id) && !waiting.has(d.id)));
}

/**
 * What a page or issue states now (Astra R05). A replaced or rejected decision
 * drops out once the same page or issue states a newer decision on its
 * subject: a higher page version, or for comments a later date. So correcting
 * an ADR clears its Superseded badge, while a page that never restated the
 * subject keeps warning, decisions that still stand are all kept, and the
 * history keeps everything. A late job for an older version can't hide a
 * newer one: versions decide, not arrival order.
 */
export function statedNow(decisions: Decision[], ari: string): Decision[] {
  const version = (d: Decision) =>
    Math.max(-1, ...d.sources.filter((s) => s.ari === ari || s.containerAri === ari).map((s) => s.version ?? -1));
  // Jira comments on one issue: a later comment has a higher id, whatever
  // date its text names (re-audit R05).
  const comment = (d: Decision) =>
    Math.max(
      -1,
      ...d.sources
        .filter((s) => s.containerAri === ari && s.kind === 'jira-comment')
        .map((s) => Number(/\/(\d+)$/.exec(s.ari)?.[1] ?? -1)),
    );
  const newer = (a: Decision, b: Decision) => {
    const [va, vb] = [version(a), version(b)];
    if (va >= 0 && vb >= 0 && va !== vb) return va > vb;
    const [ca, cb] = [comment(a), comment(b)];
    if (ca >= 0 && cb >= 0 && ca !== cb) return ca > cb;
    return a.validFrom > b.validFrom || (a.validFrom === b.validFrom && a.createdAt > b.createdAt);
  };
  return decisions.filter(
    (d) =>
      isCurrent(d) ||
      !decisions.some((e) => e.id !== d.id && e.subjectId === d.subjectId && e.status !== 'rejected' && newer(e, d)),
  );
}

/** What a page states, given its latest read version (re-audit R05). */
export interface PageStates {
  /** Decisions the page states, as statedNow would show them. */
  decisions: Decision[];
  /**
   * True when Lore couldn't read or check the page's latest version: the page
   * may say something else now, so nothing on it may be shown as current or
   * offered a draft. Warnings about older decisions it last stated stay.
   */
  unverified: boolean;
}

/**
 * statedNow, plus the page's revision record: a page decision only counts if
 * its page version is at least the last version Lore checked. So a checked
 * version stating nothing clears the old evidence, and a repeated choice is
 * kept because the pipeline cites it at the new version. A page with no
 * record (not read since this change) keeps statedNow as it was.
 */
export function pageStates(decisions: Decision[], ari: string, revision: PageRevision | null): PageStates {
  const pageVersion = (d: Decision) =>
    Math.max(-1, ...d.sources.filter((s) => s.ari === ari).map((s) => s.version ?? -1));
  const checked = revision?.checkedVersion ?? null;
  const kept = checked === null ? decisions : decisions.filter((d) => pageVersion(d) < 0 || pageVersion(d) >= checked);
  return { decisions: statedNow(kept, ari), unverified: revision?.outcome === 'unverified' };
}

/** True when a decision's evidence comes from the page itself (not a comment on it). */
export const fromPage = (d: Decision, ari: string) => d.sources.some((s) => s.ari === ari);

/** Subjects looked up per plan without being named in it. */
const MAX_UNNAMED = 15;

type MapCorrection = { staleId: string; previewId?: string };
export type MapReviewContext = { rivalId?: string | null; resume?: boolean; replaces?: string[] };
type MapReview = ReviewDecisionInput & MapReviewContext;

/** Internal Map helpers keep busy/stale outcomes out of the public contract. */
export interface MapReviewActions {
  pageUpdateForMap(input: DraftPageUpdateInput & MapCorrection): Promise<DraftPageUpdateOutput & { previewId: string }>;
  unfinishedReviews(): Promise<{ subject: Subject; decision: Decision; verdict: 'confirm' | 'reject' }[]>;
  reviewForMap(input: MapReview): Promise<Decision | null>;
}
type LedgerActions = PrecedentActions & MapReviewActions;

/**
 * The action layer. Surfaces create it once per module, and Forge reuses warm
 * runtimes across invocations (and users), so every call builds its actions
 * afresh: permission answers are never shared between calls.
 */
export function createLedgerActions(
  repo: LedgerRepo = new LedgerRepo(),
  deps: LedgerActionDeps = {},
): LedgerActions {
  const names = [...Object.keys(ACTION_SCHEMAS), 'reviewForMap', 'unfinishedReviews', 'pageUpdateForMap'];
  return Object.fromEntries(
    names.map((name) => [
      name,
      (input: unknown) => {
        const fresh = buildLedgerActions(repo, deps) as unknown as Record<string, (i: unknown) => Promise<unknown>>;
        return fresh[name](input);
      },
    ]),
  ) as unknown as LedgerActions;
}

function buildLedgerActions(repo: LedgerRepo, deps: LedgerActionDeps): LedgerActions {
  const postPageComment = deps.postPageComment ?? postPageCommentAsUser;
  const canView = deps.canView ?? createUserCanView();
  const blast = deps.blast ?? ((d: Decision) => blastRadius(d));
  const reviewLog = deps.reviewLog ?? kvsReviewLog;
  const reviewLock = deps.reviewLock ?? kvsReviewLock;

  // Visibility-aware reads: nothing from a page or issue the viewer can't open.
  const viewOf = async (subjectIds: string[]) => {
    const plans = await Promise.all([...new Set(subjectIds)].map((id) => reviewLog.pending(id)));
    return committedView(repo, plans.filter((plan) => plan !== undefined));
  };
  /** What a page or issue states now, with the page's revision record (R05). */
  const statesOfContent = async (ari: string) => {
    const revision = parseSourceAri(ari)?.kind === 'confluence-page' ? await repo.pageRevision(ari) : null;
    const visible = await visibleOnly(canView, await repo.decisionsForContent(ari));
    const view = await viewOf(visible.map((d) => d.subjectId));
    return { ...pageStates(visible.map(view.decision), ari, revision), view, revision };
  };
  /**
   * A subject's decisions and edges the viewer can see. uncheckedCurrent: a
   * current decision whose permission check failed, so the answer may be
   * missing a side (never named, but never read as agreement either).
   */
  async function timeline(subjectId: string): Promise<{ decisions: Decision[]; edges: Edge[]; uncheckedCurrent: boolean }> {
    const all = await repo.timeline(subjectId);
    const view = await viewOf([subjectId]);
    const { visible: decisions, unchecked } = await checkVisible(canView, all.decisions.map(view.decision));
    const ids = new Set(decisions.map((d) => d.id));
    return {
      decisions,
      edges: all.edges.filter((e) => view.showEdge(e) && ids.has(e.fromId) && ids.has(e.toId)),
      uncheckedCurrent: unchecked.some(isCurrent),
    };
  }
  // As the viewer may see them: hidden extra sources stripped (re-audit R01).
  async function visibleDecision(id: string): Promise<Decision | null> {
    const d = await repo.getDecision(id);
    return d ? seenAs(canView, d) : null;
  }
  async function supersededBy(id: string): Promise<Decision | null> {
    const d = await repo.supersededBy(id);
    return d ? seenAs(canView, d) : null;
  }
  async function findSubject(text: string): Promise<Subject | null> {
    const exact = await repo.findSubjectByAlias(text);
    if (exact) return exact;
    const wanted = normalizeAlias(text);
    const near = new Map<string, Subject>();
    for (const word of [wanted, ...contentWords(text)]) {
      for (const s of await repo.searchSubjects(word, 20)) near.set(s.id, s);
    }
    const names = (s: Subject) => [s.canonicalName, ...s.aliases];
    return (
      [...near.values()].find((s) => names(s).some((n) => sameSubjectName(n, text))) ??
      [...near.values()].find((s) => names(s).some((n) => normalizeAlias(n).includes(wanted))) ??
      null
    );
  }

  async function subjectOf(decision: Decision): Promise<Subject> {
    const s = await repo.getSubject(decision.subjectId);
    if (!s) throw new Error(`ledger: no subject ${decision.subjectId}`);
    return s;
  }

  async function getDecision(id: string): Promise<Decision> {
    const d = await visibleDecision(id);
    if (!d) throw new Error(`ledger: no decision ${id}`);
    return d;
  }

  /** The current other side of an unresolved contradiction, if any. */
  async function rivalOf(decision: Decision, project = (d: Decision) => d): Promise<Decision | null> {
    if (!isCurrent(decision)) return null;
    for (const e of await repo.edgesTouching([decision.id])) {
      if (e.type !== 'CONTRADICTS' || (e.fromId !== decision.id && e.toId !== decision.id)) continue;
      const other = await visibleDecision(e.fromId === decision.id ? e.toId : e.fromId);
      if (!other) continue;
      const rival = project(other);
      if (isCurrent(rival)) return rival;
    }
    return null;
  }

  async function stateOf(decision: Decision, project: (d: Decision) => Decision): Promise<DecisionState> {
    if (decision.status === 'rejected') return 'rejected';
    if (decision.validTo !== null) return 'superseded';
    if (await rivalOf(decision, project)) return 'contested';
    return decision.status === 'proposed' ? 'pending-review' : 'current';
  }

  function isContested(decisions: Decision[], edges: Edge[]): boolean {
    const open = new Set(decisions.filter(isCurrent).map((d) => d.id));
    return edges.some((e) => e.type === 'CONTRADICTS' && open.has(e.fromId) && open.has(e.toId));
  }

  async function pageUpdate(input: DraftPageUpdateInput, map?: MapCorrection) {
    const { decisionId, pageAri, post } = ACTION_SCHEMAS.draftPageUpdate.input.parse(input);
    const page = parseSourceAri(pageAri);
    const state = page?.kind === 'confluence-page' ? await statesOfContent(pageAri) : null;
    if (state?.unverified) {
      throw new Error("draftPageUpdate: the latest version of this page couldn't be checked yet");
    }
    // A page edit can reach Confluence before its ingestion job runs. Resolve
    // the decision after waiting for Confluence in case it changed meanwhile.
    const version = map && page?.kind === 'confluence-page'
      ? await (deps.pageVersion ?? pageVersionAsUser)(page.pageId) : null;
    const decision = await getDecision(decisionId);
    // A page is only ever told to follow a confirmed decision that stands.
    if (await reviewLog.pending(decision.subjectId)) {
      throw new Error('draftPageUpdate: finish the review before drafting a correction');
    }
    if (decision.status !== 'confirmed' || !isCurrent(decision)) {
      throw new Error(`draftPageUpdate: decision ${decision.id} is not confirmed and current`);
    }
    if (state) {
      const stale = state.decisions.find((d) => d.subjectId === decision.subjectId && d.id !== decision.id &&
        d.validTo !== null && d.status !== 'rejected' && (!map || d.id === map.staleId));
      if (!stale) {
        throw new Error('draftPageUpdate: the page no longer states an older decision on this subject');
      }
      if (version !== null) {
        const cited = stale.sources.filter((s) => s.ari === pageAri).map((s) => s.version ?? -1);
        if (version !== Math.max(state.revision?.version ?? -1, ...cited)) {
          throw new Error('draftPageUpdate: waiting for the latest page version');
        }
      }
    }
    // A hidden or unreadable rival must also prevent a settled correction.
    const conflicts = (await repo.edgesTouching([decision.id])).filter((e) => e.type === 'CONTRADICTS');
    const rivals = conflicts.map((e) => e.fromId === decision.id ? e.toId : e.fromId);
    if ((await repo.getDecisions(rivals)).some(isCurrent)) {
      throw new Error('draftPageUpdate: decision is unresolved');
    }
    const source = decision.sources.at(0);
    const draft = [
      `This page may be out of date on ${(await subjectOf(decision)).canonicalName}.`,
      `Current decision (${decision.validFrom.slice(0, 10)}): ${decision.choice}.`,
      `Why: ${decision.rationale || decision.quote}`,
      ...(source ? [`Source: ${source.url}`] : []),
    ].join('\n');
    const previewId = map ? pagePreviewId(pageAri, version ?? -1, map.staleId, decision.id, draft) : '';
    const preview = output('draftPageUpdate', { pageAri, draft, posted: false, commentUrl: null });
    if (!post || (map && map.previewId !== previewId)) return { ...preview, previewId };
    if (page?.kind !== 'confluence-page') throw new Error('draftPageUpdate: pageAri is not a Confluence page');
    const { url } = await postPageComment(page.pageId, draftToStorage(draft));
    return { ...preview, previewId, posted: true, commentUrl: url };
  }

  const actions: LedgerActions = {
    async getCurrentDecision(input) {
      const { subject: text } = ACTION_SCHEMAS.getCurrentDecision.input.parse(input);
      const subject = await findSubject(text);
      const { decisions, edges } = subject ? await timeline(subject.id) : { decisions: [], edges: [] };
      const current = standing(decisions.filter(isCurrent), edges).sort(newestFirst);
      return output('getCurrentDecision', {
        subject: decisions.length ? subject : null, current, contested: isContested(decisions, edges),
      });
    },

    async getDecisionHistory(input) {
      const { subject: text } = ACTION_SCHEMAS.getDecisionHistory.input.parse(input);
      const subject = await findSubject(text);
      const { decisions, edges } = subject ? await timeline(subject.id) : { decisions: [], edges: [] };
      // A subject is only named to someone who can open one of its decisions.
      if (!subject || decisions.length === 0) return output('getDecisionHistory', { subject: null, decisions: [], edges: [] });
      const ids = new Set(decisions.map((d) => d.id));
      return output('getDecisionHistory', {
        subject,
        decisions,
        edges: edges.filter((e) => ids.has(e.fromId) && ids.has(e.toId)),
      });
    },

    async checkConflicts(input) {
      const { plan, subjects: hints = [] } = ACTION_SCHEMAS.checkConflicts.input.parse(input);
      const text = plan.toLowerCase();
      const sentences = plan.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim());
      const matched = new Map<string, Subject>();
      for (const h of hints) {
        const s = await findSubject(h);
        if (s) matched.set(s.id, s);
      }
      const unnamed: Subject[] = [];
      for (const s of await repo.listSubjects(500)) {
        if ([s.canonicalName, ...s.aliases].some((a) => mentions(text, a))) matched.set(s.id, s);
        else if (!matched.has(s.id) && subjectWords(s).some((w) => mentionsWord(text, w))) unnamed.push(s);
      }
      // Look up the subjects sharing the most words with the plan first, so a
      // word that many subjects share can't push the right one past the cap.
      const shared = new Map(unnamed.map((s) => [s.id, subjectWords(s).filter((w) => mentionsWord(text, w)).length]));
      unnamed.sort((a, b) => shared.get(b.id)! - shared.get(a.id)!);
      const isUnnamed = new Set(unnamed.slice(0, MAX_UNNAMED).map((s) => s.id));
      for (const s of unnamed) if (isUnnamed.has(s.id)) matched.set(s.id, s);

      const findings = [];
      for (const subject of matched.values()) {
        const { decisions, edges, uncheckedCurrent } = await timeline(subject.id);
        if (decisions.length === 0) continue; // nothing this viewer may see: don't name it
        const current = standing(decisions.filter(isCurrent), edges).sort(newestFirst);
        const named = !isUnnamed.has(subject.id);
        const { used, naming } = readPlan(sentences, subject, decisions, named);
        const usedCurrent = current.flatMap((d) => used.get(d.id) ?? []);
        // A replaced choice the plan uses, by a word no current choice shares
        // (Postgres coming back as the current choice is not stale).
        const currentWords = new Set(
          current.flatMap((d) => choiceKeys(d, subjectWords(subject), named, subject.canonicalName)).map(singular),
        );
        const staleUse = decisions
          .filter((d) => d.validTo !== null)
          .flatMap((d) => used.get(d.id) ?? [])
          .find((u) => u.words.some((w) => !currentWords.has(singular(w))));
        const stale = staleUse?.decision;
        if (!named && !stale && usedCurrent.length === 0) continue;
        const excerpt = staleUse?.sentence ?? usedCurrent[0]?.sentence ?? naming ?? plan;
        // A lookup that throws counts as incomplete: missing linked work must
        // never read as "nothing at risk" (Astra R09).
        const reach: BlastResult | null = stale
          ? await blast(stale).catch(() => ({ items: [], incomplete: true, failed: true }))
          : null;
        // A lookup that failed (an outage) is said apart from one not made or
        // cut by design (re-audit R09). A result that says neither is a failure.
        const failed = reach ? (reach.failed ?? (reach.incomplete && !reach.limits?.length)) : false;
        const base = {
          subject,
          planExcerpt: excerpt.trim().slice(0, 500),
          current,
          supersededMatch: stale ?? null,
          atRisk: reach?.items ?? [],
        };
        const coverage = [
          ...(reach && failed
            ? [
                reach.cachedAt
                  ? `Lore couldn't check all linked work just now, so the work at risk is from the last good check (${utc(reach.cachedAt)}) and may be out of date or missing items.`
                  : "Lore couldn't check all linked work just now, so the work at risk may be missing items.",
              ]
            : []),
          ...(reach?.limits?.length ? [`Not checked: ${reach.limits.join('; ')}.`] : []),
        ].join(' ');
        const name = subject.canonicalName;
        const top = current.at(0);
        if (!top) {
          findings.push({ ...base, verdict: 'no-current-decision' as const, explanation: `There is no current decision on ${name}.` });
        } else if (isContested(decisions, edges)) {
          findings.push({
            ...base,
            verdict: 'contested' as const,
            explanation: `Current decisions on ${name} contradict each other: ${current.map((d) => `"${d.choice}"`).join(' and ')}. Ask the owners before building on either.`,
          });
        } else if (stale) {
          const winner = (await supersededBy(stale.id)) ?? top;
          findings.push({
            ...base,
            verdict: 'conflicts' as const,
            explanation: `The plan follows "${stale.choice}", which was superseded by "${winner.choice}" on ${winner.validFrom.slice(0, 10)}.${coverage ? ` ${coverage}` : ''}`.slice(0, 1000),
          });
        } else {
          // Agree only when the plan clearly uses a confirmed current choice. A
          // proposal can't approve a plan, and a plan that names no choice, or
          // only negates, compares or leaves one, gets no verdict: the skill
          // reads a missing finding as "not checked", never as approval.
          // Nor when a current decision on the subject couldn't be checked for
          // this viewer: it may be the other side of a dispute (re-audit R01).
          const match = usedCurrent.find((u) => u.decision.status === 'confirmed')?.decision;
          if (!match || uncheckedCurrent) continue;
          findings.push({
            ...base,
            verdict: 'agrees' as const,
            explanation: `The plan matches the current decision on ${name}: "${match.choice}".`,
          });
        }
      }
      return output('checkConflicts', { findings });
    },

    async draftPageUpdate(input) {
      return output('draftPageUpdate', await pageUpdate(input));
    },

    pageUpdateForMap({ staleId, previewId, ...input }) {
      return pageUpdate(input, { staleId, previewId });
    },

    async getDecisionsForContent(input) {
      const { ari } = ACTION_SCHEMAS.getDecisionsForContent.input.parse(input);
      const { decisions, unverified, view } = await statesOfContent(ari);
      const items = await Promise.all(
        decisions.map(async (decision) => {
          const state = await stateOf(decision, view.decision);
          return {
            subject: await subjectOf(decision),
            decision,
            state,
            supersededBy: state === 'superseded' ? await supersededBy(decision.id) : null,
          };
        }),
      );
      // A page whose latest version couldn't be checked is never certified
      // as current; warnings about what it last stated stay (re-audit R05).
      const shown = unverified ? items.filter((i) => !(i.state === 'current' && fromPage(i.decision, ari))) : items;
      return output('getDecisionsForContent', { items: shown });
    },

    // Bulk: the whole ledger in a few queries, permission checks in parallel,
    // grouping and contradictions in memory (was several queries per subject,
    // one after another: over 10 s for the Decision Map on 18 subjects).
    async listSubjects(input) {
      const { query, limit } = ACTION_SCHEMAS.listSubjects.input.parse(input);
      const wanted = normalizeAlias(query ?? '');
      const ledger = await repo.exportAll();
      // One bulk read for the Map, regardless of how many subjects it lists.
      const view = await committedView(repo, await reviewLog.unfinished());
      // Matched here over the whole ledger, not by a capped search: the cut to
      // `limit` must come after the access rules (re-audit R08: a search used
      // to take 200 matches by name first, then hide some).
      const matching = wanted
        ? new Set(
            ledger.subjects
              .filter((s) => [s.canonicalName, ...s.aliases].some((a) => normalizeAlias(a).includes(wanted)))
              .map((s) => s.id),
          )
        : null;
      // Only the matching subjects' sources need a permission check.
      const candidates = matching ? ledger.decisions.filter((d) => matching.has(d.subjectId)) : ledger.decisions;
      const visible = (await visibleOnly(canView, candidates)).map(view.decision);
      const visibleIds = new Set(visible.map((d) => d.id));
      const edges = ledger.edges.filter((e) => view.showEdge(e) && visibleIds.has(e.fromId) && visibleIds.has(e.toId));
      const byId = new Map(visible.map((d) => [d.id, d]));
      const rivalled = new Set<string>();
      for (const e of edges) {
        if (e.type !== 'CONTRADICTS') continue;
        const a = byId.get(e.fromId);
        const b = byId.get(e.toId);
        if (a && b && isCurrent(a) && isCurrent(b)) rivalled.add(a.id).add(b.id);
      }

      const subjects = [];
      for (const subject of ledger.subjects) {
        if (matching && !matching.has(subject.id)) continue;
        const decisions = visible.filter((d) => d.subjectId === subject.id);
        if (decisions.length === 0) continue; // nothing this viewer may see
        const ids = new Set(decisions.map((d) => d.id));
        const current = standing(decisions.filter(isCurrent), edges).sort(newestFirst);
        subjects.push({
          subject,
          current,
          decisionCount: decisions.length,
          lastChangedAt: latest([
            subject.createdAt,
            ...decisions.flatMap((d) => [d.createdAt, d.validTo ?? d.createdAt]),
            ...edges.filter((e) => ids.has(e.fromId)).map((e) => e.at),
          ]),
          contested: current.some((d) => rivalled.has(d.id)),
        });
      }
      subjects.sort((a, b) => Date.parse(b.lastChangedAt) - Date.parse(a.lastChangedAt));
      return output('listSubjects', { subjects: subjects.slice(0, limit) });
    },

    async getBlastRadius(input) {
      const { decisionId } = ACTION_SCHEMAS.getBlastRadius.input.parse(input);
      const decision = await getDecision(decisionId);
      const { items, incomplete, cachedAt } = await blast(decision);
      return output('getBlastRadius', { decisionId: decision.id, items, cachedAt: cachedAt ?? null, incomplete });
    },

    async listReviewQueue(input) {
      const { limit } = ACTION_SCHEMAS.listReviewQueue.input.parse(input);
      // Page through the queue until `limit` decisions this viewer can see, so
      // hidden ones at the front can't empty it (re-audit R08). Bounded.
      const shown: Decision[] = [];
      const page = Math.max(limit, 25);
      for (let offset = 0, pages = 0; shown.length < limit && pages < MAX_QUEUE_PAGES; offset += page, pages++) {
        const batch = await repo.pendingReview(page, offset);
        shown.push(...(await visibleOnly(canView, batch.filter(isCurrent))));
        if (batch.length < page) break;
      }
      const items = [];
      for (const decision of shown.slice(0, limit)) {
        const conflictsWith = await rivalOf(decision);
        items.push({
          subject: await subjectOf(decision),
          decision,
          reason: conflictsWith ? ('contradiction' as const) : ('low-confidence' as const),
          conflictsWith,
        });
      }
      return output('listReviewQueue', { items });
    },

    async unfinishedReviews() {
      const results = [];
      for (const plan of await reviewLog.unfinished()) {
        const visible = await visibleOnly(canView, await repo.getDecisions(plan.before.map((s) => s.id)));
        const decision = visible.find((d) => d.id === plan.decisionId);
        if (!decision || visible.length !== plan.before.length) continue;
        results.push({ subject: await subjectOf(decision), decision, verdict: plan.verdict });
      }
      return results;
    },

    async reviewDecision(input) {
      const request = ACTION_SCHEMAS.reviewDecision.input.parse(input);
      const decision = await review(request, false) ?? await getDecision(request.decisionId);
      return output('reviewDecision', { decision });
    },

    reviewForMap({ rivalId, resume, replaces, ...input }) {
      return review({ ...ACTION_SCHEMAS.reviewDecision.input.parse(input), rivalId, resume, replaces }, true);
    },
  };

  async function review({ decisionId, verdict, rivalId, resume, replaces }: MapReview, fromMap: boolean) {
    const reviewer = deps.reviewer;
    if (!reviewer) throw new Error('reviewDecision: no reviewer in the Forge context');
    const seen = await getDecision(decisionId);
    // Closing the rival changes rivalOf(). A retry must still take the same lock.
    const original = await reviewLog.pending(seen.subjectId);
    if (resume !== undefined && resume !== !!original) return null;
    const rival = original ? null : await reviewRival(seen, rivalId);
    if (rival === undefined) return null;
    const lockKey = original?.lockKey ?? disputeKey(seen, rival);
    const token = await reviewLock.acquire(lockKey);
    if (token === null) {
      if (fromMap) throw new Error('reviewDecision: another review is in progress, try again');
      return null;
    }
    try {
      const pending = await reviewLog.pending(seen.subjectId);
      if (!!original !== !!pending) return null;
      if (pending) {
        if (pending.lockKey !== lockKey || pending.decisionId !== decisionId || pending.verdict !== verdict) {
          throw new Error('reviewDecision: finish the pending review first');
        }
        await finishReview(repo, reviewLog, pending, canView);
        const saved = await getDecision(decisionId);
        // A historical log repair must not tell the Map the old winner stands today.
        return fromMap && saved.validTo !== null ? null : saved;
      }
      return await settle(decisionId, rival?.id ?? null, verdict, reviewer, replaces);
    } finally {
      await reviewLock.release(lockKey, token);
    }
  }

  /** null means a standalone proposal. undefined means the pair changed or was ambiguous. */
  async function reviewRival(decision: Decision, expected?: string | null): Promise<Decision | null | undefined> {
    if (!isCurrent(decision)) return undefined;
    const rivals = new Map<string, Decision>();
    for (const e of await repo.edgesTouching([decision.id])) {
      if (e.type !== 'CONTRADICTS' || (e.fromId !== decision.id && e.toId !== decision.id)) continue;
      const other = await repo.getDecision(e.fromId === decision.id ? e.toId : e.fromId);
      if (!other || !isCurrent(other)) continue;
      if (!(await canSee(canView, other))) {
        throw new Error('reviewDecision: the other side of this dispute is not visible to you');
      }
      rivals.set(other.id, other);
    }
    if (expected != null) return rivals.get(expected);
    if (!rivals.size) return null;
    return expected === undefined && rivals.size === 1 ? [...rivals.values()][0] : undefined;
  }

  /** The review itself, run while holding the dispute's lock, on fresh reads. */
  async function settle(
    decisionId: string, seenRivalId: string | null, verdict: 'confirm' | 'reject', reviewer: string, expected?: string[],
  ) {
    const decision = await getDecision(decisionId);
    const rival = await reviewRival(decision, seenRivalId);
    if (rival === undefined) return null;
    // Decisions this one replaces that still stand: closed by a confirm.
    const replaces: Decision[] = [];
    for (const e of await repo.edgesTouching([decision.id])) {
      if (e.type !== 'SUPERSEDES' || e.fromId !== decision.id) continue;
      const older = await repo.getDecision(e.toId);
      if (older && isCurrent(older)) replaces.push(older);
    }
    // A confirm cut off after setting the status (Forge SQL has no
    // transactions) left a confirmed decision whose predecessor still stands;
    // confirming again finishes it (Astra re-audit R03).
    const unfinished = verdict === 'confirm' && decision.status === 'confirmed' && replaces.length > 0;
    const waiting = isCurrent(decision) && (decision.status === 'proposed' || rival !== null || unfinished);
    // Changed since the reviewer saw it (settled, or a different dispute now): leave it.
    if (!waiting) return null;
    const closes = verdict === 'confirm' ? replaces : [];
    if (verdict === 'confirm' && expected) {
      const actual = new Set(closes.map((d) => d.id));
      if (actual.size !== new Set(expected).size || expected.some((id) => !actual.has(id))) return null;
    }
    // Every decision this review changes must be one this reviewer can open (Astra re-audit R02).
    for (const d of [...(rival ? [rival] : []), ...closes]) {
      if (!(await canSee(canView, d))) throw new Error('reviewDecision: a decision this review would change is not visible to you');
    }

    const plan = planReview(decision, verdict, reviewer, rival, closes);
    await reviewLog.begin(plan);
    await finishReview(repo, reviewLog, plan, canView);
    return getDecision(decisionId);
  }

  return actions;
}
