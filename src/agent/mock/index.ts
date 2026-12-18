// T11 mock ledger (Member B): contract-v1 actions over in-memory sample data, so
// the surfaces can be built before the real action layer (T15) lands.
//
// Every input and output goes through ACTION_SCHEMAS, so anything that works
// against the mock has the shape the real actions return. Nothing here calls
// Atlassian: draftPageUpdate only pretends to post. Reviews live in memory, so
// on Forge they can be lost between invocations.
import {
  ACTION_SCHEMAS,
  isCurrent,
  normalizeAlias,
  type ActionName,
  type Decision,
  type DecisionState,
  type PrecedentActions,
  type Subject,
} from '../../../packages/schema';
import { MOCK_LEDGER, type MockLedger } from './fixtures';
import { mentionsAny, usedWords } from '../../actions/plan-reading';

export { MOCK_IDS, issueAri, pageAri } from './fixtures';

export interface MockOptions {
  ledger?: MockLedger;
  now?: () => Date;
}

type Outputs = { [K in ActionName]: Awaited<ReturnType<PrecedentActions[K]>> };

const newestFirst = (a: Decision, b: Decision) => Date.parse(b.validFrom) - Date.parse(a.validFrom);
const latest = (times: string[]) =>
  times.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));

/** Whole-word match, so "rest" doesn't match "restart". */
function mentions(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(text);
}

/**
 * A sentence that says what its choice is for ("Use Redis for caching") is
 * about that purpose. Same pattern as OWN_PURPOSE in src/actions/index.ts.
 */
const OWN_PURPOSE =
  /\bfor\s+(?!(?:it|them|this|that|these|those|now|sure|good|example|instance|the time being|all)\b)(?:the\s+|our\s+|a\s+|an\s+|its\s+)?[a-z]/i;

/** Validates an output against the contract; the parse also returns a copy. */
function output<K extends ActionName>(name: K, value: Outputs[K]): Outputs[K] {
  return ACTION_SCHEMAS[name].output.parse(value) as Outputs[K];
}

/** A fresh mock with its own copy of the data. */
export function createMockActions(options: MockOptions = {}): PrecedentActions {
  const ledger = structuredClone(options.ledger ?? MOCK_LEDGER);
  const now = options.now ?? (() => new Date());

  // ---- Lookups ----

  const onSubject = (id: string) => ledger.decisions.filter((d) => d.subjectId === id);
  const openOn = (id: string) => onSubject(id).filter(isCurrent);
  /**
   * What stands on a subject, by the real layer's rule (standing in
   * src/actions, Astra R03): confirmed decisions, plus a proposal only as one
   * side of an open contradiction, and never one waiting to replace a
   * confirmed decision. A lone proposal stays in the review queue.
   */
  function currentOn(id: string): Decision[] {
    const open = openOn(id);
    const ids = new Set(open.map((d) => d.id));
    const confirmed = new Set(open.filter((d) => d.status === 'confirmed').map((d) => d.id));
    const waiting = new Set(
      ledger.edges.filter((e) => e.type === 'SUPERSEDES' && confirmed.has(e.toId)).map((e) => e.fromId),
    );
    const disputed = new Set(
      ledger.edges
        .filter((e) => e.type === 'CONTRADICTS' && e.fromId !== e.toId && ids.has(e.fromId) && ids.has(e.toId))
        .flatMap((e) => [e.fromId, e.toId]),
    );
    return open
      .filter((d) => d.status !== 'proposed' || (disputed.has(d.id) && !waiting.has(d.id)))
      .sort(newestFirst);
  }

  function getDecision(id: string): Decision {
    const found = ledger.decisions.find((d) => d.id === id);
    if (!found) throw new Error(`mock ledger: no decision ${id}`);
    return found;
  }

  function subjectOf(decision: Decision): Subject {
    const found = ledger.subjects.find((s) => s.id === decision.subjectId);
    if (!found) throw new Error(`mock ledger: no subject ${decision.subjectId}`);
    return found;
  }

  /** Exact alias first, then an alias containing the text. */
  function findSubject(text: string): Subject | null {
    const wanted = normalizeAlias(text);
    return (
      ledger.subjects.find((s) => s.aliases.includes(wanted)) ??
      ledger.subjects.find((s) => s.aliases.some((a) => a.includes(wanted))) ??
      null
    );
  }

  /** The other side of an unresolved contradiction, if there is one. */
  function rivalOf(decision: Decision): Decision | null {
    if (!isCurrent(decision)) return null;
    for (const e of ledger.edges) {
      if (e.type !== 'CONTRADICTS') continue;
      if (e.fromId !== decision.id && e.toId !== decision.id) continue;
      const other = getDecision(e.fromId === decision.id ? e.toId : e.fromId);
      if (isCurrent(other)) return other;
    }
    return null;
  }

  function supersededBy(decision: Decision): Decision | null {
    const e = ledger.edges.filter((x) => x.type === 'SUPERSEDES' && x.toId === decision.id).at(-1);
    return e ? getDecision(e.fromId) : null;
  }

  function stateOf(decision: Decision): DecisionState {
    if (decision.status === 'rejected') return 'rejected';
    if (decision.validTo !== null) return 'superseded';
    if (rivalOf(decision)) return 'contested';
    return decision.status === 'proposed' ? 'pending-review' : 'current';
  }

  const isContested = (current: Decision[]) => current.some((d) => rivalOf(d) !== null);
  // A sentence follows a decision only when it uses one of its words, read the
  // same way as the real plan check (Astra R04): "back to Postgres" or "not
  // Redis" don't follow Redis.
  const follows = (sentence: string, d: Decision) =>
    usedWords(sentence.toLowerCase(), ledger.keywords[d.id] ?? [], (w) => [w]).length > 0;
  const picksAny = (sentence: string, subjectId: string) =>
    onSubject(subjectId).some((d) => mentionsAny(sentence.toLowerCase(), ledger.keywords[d.id] ?? [], (w) => [w]));

  /**
   * The sentences that speak about a subject, chosen as the real plan check
   * does (re-audit R04): those naming it, plus a neighbour that picks a choice
   * without naming it ("Sign-in needs sessions. We will use Redis."), unless
   * that neighbour says what its choice is for ("Use Redis for caching.") or
   * the naming sentence already picks one. A plan found only through a hint
   * is read whole.
   */
  function sentencesAbout(sentences: string[], subject: Subject): string[] {
    const about = sentences.map((s) => subject.aliases.some((a) => mentions(s.toLowerCase(), a)));
    if (!about.some(Boolean)) return sentences;
    return sentences.filter(
      (s, i) =>
        about[i] ||
        (!OWN_PURPOSE.test(s) &&
          [i - 1, i + 1].some((j) => about[j] === true && !picksAny(sentences[j]!, subject.id))),
    );
  }

  // ---- Actions ----

  return {
    async getCurrentDecision(input) {
      const { subject: text } = ACTION_SCHEMAS.getCurrentDecision.input.parse(input);
      const subject = findSubject(text);
      const current = subject ? currentOn(subject.id) : [];
      return output('getCurrentDecision', { subject, current, contested: isContested(current) });
    },

    async getDecisionHistory(input) {
      const { subject: text } = ACTION_SCHEMAS.getDecisionHistory.input.parse(input);
      const subject = findSubject(text);
      const decisions = subject ? onSubject(subject.id).sort((a, b) => newestFirst(b, a)) : [];
      const ids = new Set(decisions.map((d) => d.id));
      const edges = ledger.edges.filter((e) => ids.has(e.fromId) && ids.has(e.toId));
      return output('getDecisionHistory', { subject, decisions, edges });
    },

    async checkConflicts(input) {
      const { plan, subjects: hints = [] } = ACTION_SCHEMAS.checkConflicts.input.parse(input);
      const text = plan.toLowerCase();
      const hinted = new Set(hints.map((h) => findSubject(h)?.id));
      const matched = ledger.subjects.filter(
        (s) => hinted.has(s.id) || s.aliases.some((a) => mentions(text, a)),
      );
      const sentences = plan.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim());

      const findings = matched.map((subject) => {
        const current = currentOn(subject.id);
        const own = sentencesAbout(sentences, subject);
        const followed = (d: Decision) => own.some((s) => follows(s, d));
        const match = current.find((d) => d.status === 'confirmed' && followed(d));
        const stale = current.some(followed)
          ? undefined
          : onSubject(subject.id).find((d) => d.validTo !== null && followed(d));
        const excerpt =
          (stale && own.find((s) => follows(s, stale))) ??
          sentences.find((s) => subject.aliases.some((a) => mentions(s.toLowerCase(), a))) ??
          plan;
        const base = {
          subject,
          planExcerpt: excerpt.trim().slice(0, 500),
          current,
          supersededMatch: stale ?? null,
          atRisk: stale ? (ledger.atRisk[stale.id] ?? []) : [],
        };
        const name = subject.canonicalName;
        const top = current.at(0);
        if (!top) {
          return {
            ...base,
            verdict: 'no-current-decision' as const,
            explanation: `There is no current decision on ${name}.`,
          };
        }
        if (isContested(current)) {
          return {
            ...base,
            verdict: 'contested' as const,
            explanation: `Current decisions on ${name} contradict each other: ${current
              .map((d) => `"${d.choice}"`)
              .join(' and ')}. Ask the owners before building on either.`,
          };
        }
        if (stale) {
          const winner = supersededBy(stale) ?? top;
          return {
            ...base,
            verdict: 'conflicts' as const,
            explanation: `The plan follows "${stale.choice}", which was superseded by "${winner.choice}" on ${winner.validFrom.slice(0, 10)}.`,
          };
        }
        // Agree only when the plan clearly uses a confirmed current choice;
        // otherwise no finding, which is never approval.
        if (!match) return null;
        return {
          ...base,
          verdict: 'agrees' as const,
          explanation: `The plan matches the current decision on ${name}: "${match.choice}".`,
        };
      });
      return output('checkConflicts', { findings: findings.filter((f) => f !== null) });
    },

    async draftPageUpdate(input) {
      const { decisionId, pageAri, post } = ACTION_SCHEMAS.draftPageUpdate.input.parse(input);
      const decision = getDecision(decisionId);
      const source = decision.sources.at(0);
      const draft = [
        `This page may be out of date on ${subjectOf(decision).canonicalName}.`,
        `Current decision (${decision.validFrom.slice(0, 10)}): ${decision.choice}.`,
        `Why: ${decision.rationale || decision.quote}`,
        ...(source ? [`Source: ${source.url}`] : []),
      ].join('\n');
      return output('draftPageUpdate', {
        pageAri,
        draft,
        posted: post,
        commentUrl: post ? 'https://example.atlassian.net/wiki/mock-comment' : null,
      });
    },

    async getDecisionsForContent(input) {
      const { ari } = ACTION_SCHEMAS.getDecisionsForContent.input.parse(input);
      const items = ledger.decisions
        .filter((d) => d.sources.some((s) => s.ari === ari || s.containerAri === ari))
        .sort(newestFirst)
        .map((decision) => {
          const state = stateOf(decision);
          return {
            subject: subjectOf(decision),
            decision,
            state,
            supersededBy: state === 'superseded' ? supersededBy(decision) : null,
          };
        });
      return output('getDecisionsForContent', { items });
    },

    async listSubjects(input) {
      const { query, limit } = ACTION_SCHEMAS.listSubjects.input.parse(input);
      const wanted = normalizeAlias(query ?? '');
      const subjects = ledger.subjects
        .filter((s) => s.aliases.some((a) => a.includes(wanted)))
        .map((subject) => {
          const decisions = onSubject(subject.id);
          const ids = new Set(decisions.map((d) => d.id));
          const current = currentOn(subject.id);
          return {
            subject,
            current,
            decisionCount: decisions.length,
            lastChangedAt: latest([
              subject.createdAt,
              ...decisions.flatMap((d) => [d.createdAt, d.validTo ?? d.createdAt]),
              ...ledger.edges.filter((e) => ids.has(e.fromId)).map((e) => e.at),
            ]),
            contested: isContested(current),
          };
        })
        .sort((a, b) => Date.parse(b.lastChangedAt) - Date.parse(a.lastChangedAt))
        .slice(0, limit);
      return output('listSubjects', { subjects });
    },

    async getBlastRadius(input) {
      const { decisionId } = ACTION_SCHEMAS.getBlastRadius.input.parse(input);
      const { id } = getDecision(decisionId);
      return output('getBlastRadius', {
        decisionId: id,
        items: ledger.atRisk[id] ?? [],
        cachedAt: null,
        incomplete: false,
      });
    },

    async listReviewQueue(input) {
      const { limit } = ACTION_SCHEMAS.listReviewQueue.input.parse(input);
      const items = ledger.decisions
        .filter((d) => d.status === 'proposed' && isCurrent(d))
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
        .slice(0, limit)
        .map((decision) => {
          const conflictsWith = rivalOf(decision);
          return {
            subject: subjectOf(decision),
            decision,
            reason: conflictsWith ? ('contradiction' as const) : ('low-confidence' as const),
            conflictsWith,
          };
        });
      return output('listReviewQueue', { items });
    },

    // Same rules as the real layer (T21). Confirming one side of a contradiction
    // resolves it: the newer side supersedes the older; confirming the older
    // side rejects the newer. Confirming an unsure SUPERSEDES completes it.
    async reviewDecision(input) {
      const { decisionId, verdict } = ACTION_SCHEMAS.reviewDecision.input.parse(input);
      const decision = getDecision(decisionId);
      const rival = rivalOf(decision);
      decision.status = verdict === 'confirm' ? 'confirmed' : 'rejected';
      if (verdict === 'confirm') {
        for (const e of ledger.edges) {
          if (e.type !== 'SUPERSEDES' || e.fromId !== decision.id) continue;
          const older = getDecision(e.toId);
          older.validTo ??= decision.validFrom;
        }
      }
      if (verdict === 'confirm' && rival) {
        if (Date.parse(decision.validFrom) >= Date.parse(rival.validFrom)) {
          rival.validTo = decision.validFrom;
          ledger.edges.push({
            id: `edge-review-${ledger.edges.length + 1}`,
            fromId: decision.id,
            toId: rival.id,
            type: 'SUPERSEDES',
            classifiedBy: 'human',
            confidence: 1,
            at: now().toISOString(),
          });
        } else {
          rival.status = 'rejected';
        }
      }
      return output('reviewDecision', { decision });
    },
  };
}
