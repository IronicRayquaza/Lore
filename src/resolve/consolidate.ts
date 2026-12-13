// M3 subject consolidation (Member A, T09 follow-up). Parallel ingest jobs
// can't see each other's subjects, so the same topic ends up under several
// names ("payment provider", "card payments"). One Haiku call groups the
// subject list into topics; groups at or above 0.7 confidence are merged into
// their oldest subject. It only pays when subjects were added since the last
// run (marker in KVS), and runs in the reconcile queue, one job at a time.
import { normalizeAlias } from '../../packages/schema';
import { BudgetRefusedError, type Budget } from '../extract/budget';
import { callTool, defaultChat, toolPrompt, type LlmChat, type ToolSpec } from '../extract/llm';
import type { LedgerRepo } from '../ledger/repo';

/** Run 2 left two real topics split at 0.8 (T20). */
export const MERGE_CONFIDENCE = 0.7;
/** KVS key holding the newest subject time seen by the last consolidation. */
export const CONSOLIDATE_MARKER_KEY = 'consolidate:newest-subject-at';
const MAX_SUBJECTS = 150;
const MAX_OUTPUT_TOKENS = 1_200;
const TOOL_NAME = 'group_subjects';

const TOOL: ToolSpec = {
  name: TOOL_NAME,
  description: 'List groups of subjects that are the same topic. Leave out subjects that stand alone.',
  parameters: {
    type: 'object',
    properties: {
      groups: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            members: { type: 'array', items: { type: 'integer' }, description: 'Subject numbers, at least two.' },
            confidence: { type: 'number', description: '0 to 1.' },
          },
          required: ['members', 'confidence'],
        },
      },
    },
    required: ['groups'],
  },
};

const SYSTEM = [
  'You tidy a team\'s list of decision subjects. Each subject is a topic the team made decisions about.',
  'Group subjects that are the same topic: a decision on one could replace, refine, confirm or contradict a decision on the other.',
  'Example: "session storage", "session store" and "session expiry" are one topic; "payment provider" and "card payments" are one topic.',
  'A rule about how a chosen thing is used (a limit, timeout, expiry, exception or schedule for it) belongs with the topic of that choice: "message queue" and "queue retry policy" are one topic.',
  'Names for the same thing at a different level of detail are one topic: "internal API protocol" and "how services talk to each other"; "file uploads" and "where uploaded files are stored".',
  'Where one kind of thing is kept is one topic however it is named: "invoice archive" and "where old invoices are stored" are one topic.',
  'If a subject\'s quote says it stops, moves or replaces something another subject chose ("we stop saving them on the app servers"), they are one topic.',
  'Do not group topics that are merely related: "product search" and "product photo storage" are different topics.',
  'Use the example decisions to judge: if a choice in one subject could replace a choice in another, they are one topic. Every subject appears in at most one group.',
].join('\n');

export interface Group {
  /** 1-based subject numbers. */
  members: number[];
  confidence: number;
}

const asJson = (v: unknown): unknown => {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};

/**
 * Reads the model's groups leniently: the final run's consolidation returned
 * an answer that the strict schema threw away, so nothing merged (T20).
 * Accepts numbers sent as text, subject names instead of numbers, a
 * confidence as text or as a percentage, and a missing confidence (taken as
 * the merge threshold). Exported for tests.
 */
export function readGroups(args: unknown, subjectNames: string[]): Group[] {
  const root = asJson(args);
  const list = asJson(root && typeof root === 'object' ? (root as { groups?: unknown }).groups : root);
  if (!Array.isArray(list)) return [];
  const byName = new Map(subjectNames.map((n, i) => [normalizeAlias(n), i + 1]));
  return list.flatMap((raw) => {
    const g = asJson(raw);
    if (!g || typeof g !== 'object') return [];
    const rawMembers = asJson((g as { members?: unknown }).members);
    const members = (Array.isArray(rawMembers) ? rawMembers : []).flatMap((m) => {
      const n = typeof m === 'number' ? m : typeof m === 'string' && /^\s*\d+\s*$/.test(m) ? Number(m) : NaN;
      if (Number.isInteger(n)) return [n];
      const named = typeof m === 'string' ? byName.get(normalizeAlias(m)) : undefined;
      return named ? [named] : [];
    });
    let confidence = Number((g as { confidence?: unknown }).confidence);
    if (!Number.isFinite(confidence)) confidence = MERGE_CONFIDENCE;
    if (confidence > 1 && confidence <= 100) confidence /= 100;
    return [{ members, confidence: Math.min(1, Math.max(0, confidence)) }];
  });
}

export interface ConsolidateDeps {
  repo: LedgerRepo;
  budget: Budget;
  llm?: LlmChat;
  getMarker: () => Promise<number | undefined>;
  setMarker: (value: number) => Promise<void>;
}

export interface ConsolidateResult {
  status: 'nothing new' | 'too few subjects' | 'done' | 'llm-disabled' | 'daily-cap-reached';
  /** [kept subject id, merged subject id] */
  merged: Array<[string, string]>;
  tokens: number;
}

export async function consolidateSubjects(deps: ConsolidateDeps): Promise<ConsolidateResult> {
  const { repo, budget } = deps;
  const newest = await repo.newestSubjectAt();
  if (newest === (await deps.getMarker())) return { status: 'nothing new', merged: [], tokens: 0 };

  const subjects = (await repo.listSubjects(500))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(-MAX_SUBJECTS);
  if (subjects.length < 2) {
    await deps.setMarker(newest);
    return { status: 'too few subjects', merged: [], tokens: 0 };
  }

  const allowed = await budget.check();
  if (!allowed.ok) return { status: allowed.reason, merged: [], tokens: 0 };

  const lines: string[] = [];
  for (const [i, s] of subjects.entries()) {
    const decisions = (await repo.timeline(s.id)).decisions;
    const examples = decisions.slice(-2).map((d) => `"${d.choice}"`);
    const latest = decisions.at(-1);
    const quote = latest ? ` Latest quote: "${latest.quote.slice(0, 140)}"` : '';
    lines.push(`${i + 1}. ${s.canonicalName}${examples.length ? ` (e.g. ${examples.join(', ')})` : ''}.${quote}`);
  }
  const prompt = toolPrompt(SYSTEM, `Subjects:\n${lines.join('\n')}`, TOOL, MAX_OUTPUT_TOKENS);
  let args: unknown;
  let tokens: number;
  try {
    // The budget gate reserves and settles; a refusal means nothing was sent.
    ({ args, tokens } = await callTool(deps.llm ?? defaultChat, prompt, TOOL_NAME, budget));
  } catch (error) {
    if (error instanceof BudgetRefusedError) return { status: error.reason, merged: [], tokens: 0 };
    throw error;
  }

  const groups = readGroups(args, subjects.map((s) => s.canonicalName));
  const merged: Array<[string, string]> = [];
  const used = new Set<number>();
  for (const group of groups) {
    if (group.confidence < MERGE_CONFIDENCE) continue;
    const members = [...new Set(group.members)]
      .filter((n) => n >= 1 && n <= subjects.length && !used.has(n))
      .sort((a, b) => a - b);
    if (members.length < 2) continue;
    members.forEach((n) => used.add(n));
    const [keep, ...rest] = members.map((n) => subjects[n - 1]);
    for (const drop of rest) {
      await repo.mergeSubjects(keep.id, drop.id);
      for (const alias of [drop.canonicalName, ...drop.aliases]) await repo.addAlias(keep.id, alias);
      merged.push([keep.id, drop.id]);
    }
  }
  if (merged.length === 0) {
    // Show what the model said, so a silent "nothing merged" can be diagnosed.
    console.log('consolidate: no merges', {
      subjects: subjects.length,
      groupsRead: groups.length,
      answer: JSON.stringify(args).slice(0, 2000),
    });
  }
  await deps.setMarker(await repo.newestSubjectAt());
  return { status: 'done', merged, tokens };
}
