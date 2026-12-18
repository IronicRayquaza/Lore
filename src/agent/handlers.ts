// M7/M8 actions (Member B), called by the Rovo agent and the MCP server.
//
// Inputs come from a language model, so bad ones get an explanation back
// instead of an exception. Forge actions take only text, numbers and booleans,
// which is why check-conflicts takes its subjects as one comma-separated text.
import {
  CheckConflictsInput,
  GetCurrentDecisionInput,
  GetDecisionHistoryInput,
  isCurrent,
  type CheckConflictsOutput,
  type Decision,
  type GetCurrentDecisionOutput,
  type GetDecisionHistoryOutput,
} from '../../packages/schema';
import { SAMPLE, actions } from './actions';
import { pageAriFrom } from './page-ref';

/** Tells the agent, and whoever reads its answer, that this isn't real yet. */
const SAMPLE_NOTE = 'Sample data: say so in the answer. The real ledger is not connected yet.';

type Failure = { error: string };
type Reply<T> = (T & { note?: string }) | Failure;

/**
 * No finding means Lore couldn't tell, not that the plan is fine: it may know
 * the subject and still abstain on a negation, a comparison or alternatives
 * (re-audit R04). Said in the reply, so every agent gets it, Rovo or MCP.
 */
export const NO_FINDING_NOTE =
  "Say: I couldn't establish whether this plan follows a recorded decision. This is not approval; don't say the plan is fine.";

const joinNotes = (...notes: (string | undefined)[]) => notes.filter(Boolean).join(' ') || undefined;

const SUBJECT_HELP = 'Give a subject of 1 to 200 characters, for example "session storage".';

async function answer<T extends object>(name: string, run: () => Promise<T>): Promise<Reply<T>> {
  try {
    const result = await run();
    if (!SAMPLE || 'error' in result) return result;
    const own = 'note' in result && typeof result.note === 'string' ? result.note : undefined;
    return { ...result, note: joinNotes(own, SAMPLE_NOTE) };
  } catch (error) {
    console.error(`${name} failed`, error);
    return { error: 'The decision ledger could not be read. Say that the check failed; do not guess.' };
  }
}

export async function getCurrentDecision(payload: unknown): Promise<Reply<GetCurrentDecisionOutput>> {
  const input = GetCurrentDecisionInput.safeParse(payload);
  if (!input.success) return { error: SUBJECT_HELP };
  return answer('get-current-decision', () => actions.getCurrentDecision(input.data));
}

export async function getDecisionHistory(payload: unknown): Promise<Reply<GetDecisionHistoryOutput>> {
  const input = GetDecisionHistoryInput.safeParse(payload);
  if (!input.success) return { error: SUBJECT_HELP };
  return answer('get-decision-history', async () => {
    const history = await actions.getDecisionHistory(input.data);
    if (!history.subject || !history.decisions.some((d) => d.status === 'proposed')) return history;
    // The history lists every decision; only the engine knows what stands, so say it.
    const { current, contested } = await actions.getCurrentDecision({ subject: history.subject.canonicalName });
    return { ...history, note: standsNote(current, history.decisions, contested) };
  });
}

/**
 * A decision still in review is part of the history but never what stands: an
 * answer that ends with it as "current" overstates it (found live on bjsa).
 */
export function standsNote(current: Decision[], decisions: Decision[], contested = false): string {
  if (contested) {
    const sides = current.map((d) => `${d.status === 'proposed' ? 'Proposed' : 'Confirmed'} "${d.choice}"`);
    return `Unresolved disagreement. ${sides.join('. ')}. Show both sides and say the dispute is waiting for review.`;
  }
  const stands = current.length
    ? `What stands now: ${current.map((d) => `"${d.choice}"`).join(' and ')}.`
    : 'Nothing stands now.';
  const shown = new Set(current.map((d) => d.id));
  const waiting = decisions.filter((d) => d.status === 'proposed' && !shown.has(d.id) && d.validTo === null);
  return waiting.length
    ? `${stands} Waiting for review, not current: ${waiting.map((d) => `"${d.choice}"`).join(', ')}. Lead with what stands and say the rest is waiting for review.`
    : stands;
}

export async function checkConflicts(payload: unknown): Promise<Reply<CheckConflictsOutput>> {
  const { plan, subjects } = (payload ?? {}) as { plan?: unknown; subjects?: unknown };
  const hints = typeof subjects === 'string' ? subjects.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const input = CheckConflictsInput.safeParse({ plan, ...(hints.length ? { subjects: hints } : {}) });
  if (!input.success) {
    return { error: 'Give the plan as text of 1 to 20,000 characters, and at most 20 subjects separated by commas.' };
  }
  const reply = await answer('check-conflicts', () => actions.checkConflicts(input.data));
  if ('error' in reply || reply.findings.length > 0) return reply;
  return { ...reply, note: joinNotes(NO_FINDING_NOTE, reply.note) };
}

export interface PageUpdate {
  subject: string;
  /** What the page still says. */
  outdated: Decision;
  /** What stands today. */
  replacement: Decision;
  /** Proposed comment text. */
  draft: string;
}

/** Follows replacements to the one that still stands; null if none does. */
async function standingReplacement(subject: string, decision: Decision): Promise<Decision | null> {
  const { decisions, edges } = await actions.getDecisionHistory({ subject });
  const seen = new Set<string>();
  let id: string | undefined = decision.id;
  while (id && !seen.has(id)) {
    seen.add(id);
    const at: string = id;
    id = edges.find((e) => e.type === 'SUPERSEDES' && e.toId === at)?.fromId;
    const next = decisions.find((d) => d.id === id);
    if (next && isCurrent(next)) return next;
  }
  return null;
}

/**
 * Drafts a correction for each replaced decision on a page. The page alone is
 * the input, so a model can't pair it with the wrong decision. Only a draft:
 * nothing is posted to Confluence until T21.
 */
export async function draftPageUpdate(
  payload: unknown,
  context?: unknown,
): Promise<Reply<{ posted: false; updates: PageUpdate[] }>> {
  const page = pageAriFrom(payload, context);
  if (!page) return { error: 'Give the Confluence page as a link or a page ID.' };
  return answer('draft-page-update', async () => {
    const { items } = await actions.getDecisionsForContent({ ari: page });
    const updates: PageUpdate[] = [];
    for (const { subject, decision, state } of items) {
      if (state !== 'superseded') continue;
      const replacement = await standingReplacement(subject.canonicalName, decision);
      if (!replacement) continue;
      const { draft } = await actions.draftPageUpdate({ decisionId: replacement.id, pageAri: page, post: false });
      updates.push({ subject: subject.canonicalName, outdated: decision, replacement, draft });
    }
    return { posted: false as const, updates };
  });
}
