// M3 Supersede (Member A, T14): how does a new decision relate to the
// current decisions on its subject? One Haiku call per new decision that has
// current decisions to compare with (none when the subject is new).
//
// Each pair is put to the model as EARLIER and LATER by date, and the label
// says what the later one does to the earlier one:
//   SUPERSEDES  replaces it: the earlier one closes (valid_to = later date).
//   REFINES     adds detail; both stay current.
//   REAFFIRMS   confirms it; both stay current.
//   CONTRADICTS disagrees without replacing it; both stay live and the later
//               one goes to the owner's review queue (M9).
// A SUPERSEDES or CONTRADICTS under 0.75 confidence is recorded as an edge but
// changes nothing until an owner confirms it. So is a SUPERSEDES from a
// proposed decision, however sure: a proposal never ends a confirmed choice;
// confirming it in review does (Astra R03).
import { z } from 'zod';
import type { Decision, Edge, EdgeType } from '../../packages/schema';
import type { Budget } from '../extract/budget';
import { callTool, defaultChat, toolPrompt, type LlmChat, type ToolSpec } from '../extract/llm';
import type { LedgerRepo } from '../ledger/repo';

export const SURE = 0.75;
/** Compare with at most this many current decisions (newest first). */
export const MAX_COMPARED = 8;
const MAX_OUTPUT_TOKENS = 800;

export type Relation = EdgeType | 'UNRELATED';

export interface PairLabel {
  /** The existing decision the new one was compared with. */
  existingId: string;
  relation: Relation;
  confidence: number;
}

export interface Classification {
  labels: PairLabel[];
  tokens: number;
}

export type Classify = (subject: string, incoming: Decision, existing: Decision[]) => Promise<Classification>;

const TOOL_NAME = 'label_pairs';

const TOOL: ToolSpec = {
  name: TOOL_NAME,
  description: 'Label how the LATER decision in each pair relates to the EARLIER one.',
  parameters: {
    type: 'object',
    properties: {
      labels: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            pair: { type: 'integer', description: 'The pair number.' },
            relation: { type: 'string', enum: ['SUPERSEDES', 'REFINES', 'REAFFIRMS', 'CONTRADICTS', 'UNRELATED'] },
            confidence: { type: 'number', description: '0 to 1.' },
          },
          required: ['pair', 'relation', 'confidence'],
        },
      },
    },
    required: ['labels'],
  },
};

const SYSTEM = [
  'You compare two team decisions on the same subject and say what the LATER one does to the EARLIER one.',
  'SUPERSEDES: the later one replaces the earlier choice; the earlier one no longer holds.',
  'REFINES: the later one adds a detail, limit or exception and the earlier one still holds.',
  'REAFFIRMS: the later one restates or confirms the earlier one, even if it considered changing it.',
  'CONTRADICTS: the later one disagrees with the earlier one without clearly replacing it, so both claim to hold.',
  'UNRELATED: they are about different things after all.',
  'Saying "we stay with X" or "we said no to changing X" is REAFFIRMS, never SUPERSEDES.',
  'Use SUPERSEDES only when the later quote itself says the earlier choice is changed or dropped: words like "instead of", "switching from", "moving to", "no more", "no longer", "replaces", or naming the old choice as gone.',
  'A later decision that just states a different value (another number, period or tool) without saying the earlier one changed is CONTRADICTS: someone may not know about the earlier decision.',
  'Label every pair.',
].join('\n');

const describe = (d: Decision) =>
  `"${d.choice}" (decided ${d.validFrom.slice(0, 10)}${d.ownerName ? ` by ${d.ownerName}` : ''}). Quote: "${d.quote}"`;

/** Orders a pair by date; ties go to the incoming decision as the later one. */
export function order(incoming: Decision, existing: Decision): { later: Decision; earlier: Decision } {
  return existing.validFrom > incoming.validFrom
    ? { later: existing, earlier: incoming }
    : { later: incoming, earlier: existing };
}

export function buildClassifyPrompt(subject: string, incoming: Decision, existing: Decision[]) {
  const pairs = existing.map((e, i) => {
    const { later, earlier } = order(incoming, e);
    return `Pair ${i + 1}:\n  EARLIER: ${describe(earlier)}\n  LATER: ${describe(later)}`;
  });
  return toolPrompt(SYSTEM, `Subject: ${subject}\n\n${pairs.join('\n\n')}`, TOOL, MAX_OUTPUT_TOKENS);
}

// The envelope first, then each row on its own (Astra re-audit R07): one
// malformed row must not throw away the valid labels next to it.
const Envelope = z.object({ labels: z.array(z.unknown()) });
const Label = z.object({
  pair: z.number().int().min(1),
  relation: z.enum(['SUPERSEDES', 'REFINES', 'REAFFIRMS', 'CONTRADICTS', 'UNRELATED']),
  confidence: z.number().min(0).max(1),
});

/** With a budget, every call goes through the strict cap (BudgetRefusedError when refused). */
export function createClassifier(llm: LlmChat = defaultChat, budget?: Budget): Classify {
  return async (subject, incoming, existing) => {
    const { args, tokens } = await callTool(llm, buildClassifyPrompt(subject, incoming, existing), TOOL_NAME, budget);
    const parsed = Envelope.safeParse(args);
    if (!parsed.success) return { labels: [], tokens };
    // One label per pair we asked about (Astra R07): a malformed row or a pair
    // number we didn't send is ignored, a repeat keeps its most confident copy,
    // and a pair labelled two different ways counts as unlabelled. Reconcile
    // retries every pair left without a label.
    const rows = parsed.data.labels.flatMap((row) => {
      const l = Label.safeParse(row);
      return l.success ? [l.data] : [];
    });
    const byPair = new Map<number, z.infer<typeof Label> | 'conflicting'>();
    for (const l of rows) {
      if (!existing[l.pair - 1]) continue;
      const seen = byPair.get(l.pair);
      if (seen === undefined) byPair.set(l.pair, l);
      else if (seen !== 'conflicting' && seen.relation !== l.relation) byPair.set(l.pair, 'conflicting');
      else if (seen !== 'conflicting' && l.confidence > seen.confidence) byPair.set(l.pair, l);
    }
    const labels = [...byPair.entries()].flatMap(([pair, l]) =>
      l === 'conflicting' ? [] : [{ existingId: existing[pair - 1]!.id, relation: l.relation, confidence: l.confidence }],
    );
    return { labels, tokens };
  };
}

/** What applying the labels did, for logs and tests. */
export interface Applied {
  edges: Edge[];
  closed: string[];
  sentToReview: string[];
}

/** Writes the edges and the state changes the labels call for. */
export async function applyLabels(
  repo: LedgerRepo,
  incoming: Decision,
  existing: Decision[],
  labels: PairLabel[],
): Promise<Applied> {
  const applied: Applied = { edges: [], closed: [], sentToReview: [] };
  const pairs = labels.flatMap(({ existingId, relation, confidence }) => {
    const other = existing.find((e) => e.id === existingId);
    if (!other || relation === 'UNRELATED') return [];
    return [{ ...order(incoming, other), relation, confidence }];
  });
  // A single incoming decision can replace one choice but dispute another.
  // Resolve its status across the entire batch before ending any validity.
  const waiting = new Set<string>();
  for (const { later, relation, confidence } of pairs) {
    if (relation !== 'CONTRADICTS' && !(relation === 'SUPERSEDES' && confidence < SURE)) continue;
    if (waiting.has(later.id)) continue;
    waiting.add(later.id);
    if (later.status === 'confirmed' && await repo.setStatus(later.id, 'proposed')) applied.sentToReview.push(later.id);
  }
  for (const { later, earlier, relation, confidence } of pairs) {
    applied.edges.push(
      await repo.addEdge({
        fromId: later.id,
        toId: earlier.id,
        type: relation,
        classifiedBy: 'llm',
        confidence,
      }),
    );
    if (relation === 'SUPERSEDES' && later.status === 'confirmed' && !waiting.has(later.id)) {
      if (await repo.closeValidity(earlier.id, later.validFrom)) applied.closed.push(earlier.id);
    }
  }
  return applied;
}
