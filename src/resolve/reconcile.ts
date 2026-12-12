// M3 Reconcile (Member A, T14 follow-up). Ingest jobs run in parallel, so a
// decision is often stored before the earlier decision it changes exists, and
// two jobs can create the same subject. Reconcile runs per subject, one at a
// time (queue concurrency 1), about a minute after ingest:
//   1. merge duplicate subjects into the oldest one;
//   2. walk current decisions oldest first, and label each against the
//      earlier current ones it hasn't been compared with (one Haiku call per
//      decision that has unchecked pairs).
// Every compared pair is marked in the jobs table, so a pair labelled
// UNRELATED (which writes no edge) is never paid for twice.
import type { Decision, Subject } from '../../packages/schema';
import { BudgetRefusedError, type Budget } from '../extract/budget';
import type { LedgerRepo } from '../ledger/repo';
import { contentWords, sameSubjectName } from './resolve';
import { MAX_COMPARED, applyLabels, type Applied, type Classify } from './supersede';

/** Upper bound on LLM calls per reconcile run. */
const MAX_CALLS = 12;

export interface ReconcileDeps {
  repo: LedgerRepo;
  classify: Classify;
  budget: Budget;
}

export interface ReconcileResult {
  subjectId: string;
  merged: string[];
  calls: number;
  tokens: number;
  applied: Applied[];
  /** Why it stopped early, if it did. */
  stopped?: string;
}

export const pairKey = (a: string, b: string) => (a < b ? `pair:${a}:${b}` : `pair:${b}:${a}`);

async function duplicatesOf(repo: LedgerRepo, subject: Subject): Promise<Subject[]> {
  const seen = new Map<string, Subject>();
  for (const word of contentWords(subject.canonicalName).filter((w) => w.length >= 3)) {
    for (const s of await repo.searchSubjects(word.slice(0, 6), 20)) seen.set(s.id, s);
  }
  seen.delete(subject.id);
  const names = [subject.canonicalName, ...subject.aliases];
  return [...seen.values()].filter((s) =>
    [s.canonicalName, ...s.aliases].some((a) => names.some((n) => sameSubjectName(a, n))),
  );
}

/** Merges duplicates into the oldest subject and returns it. */
async function mergeDuplicates(repo: LedgerRepo, subject: Subject, merged: string[]): Promise<Subject> {
  const group = [subject, ...(await duplicatesOf(repo, subject))].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  const [keep, ...drop] = group;
  for (const d of drop) {
    await repo.mergeSubjects(keep.id, d.id);
    await repo.addAlias(keep.id, d.canonicalName);
    merged.push(d.id);
  }
  return keep;
}

async function pairChecked(repo: LedgerRepo, a: Decision, b: Decision): Promise<boolean> {
  return (await repo.jobState(pairKey(a.id, b.id), 0)) !== null;
}

async function markChecked(repo: LedgerRepo, pairs: Array<[Decision, Decision]>): Promise<void> {
  for (const [a, b] of pairs) {
    const key = pairKey(a.id, b.id);
    if (await repo.claimJob(key, 0)) await repo.finishJob(key, 0, { state: 'done' });
  }
}

export async function reconcileSubject(subjectId: string, deps: ReconcileDeps): Promise<ReconcileResult> {
  const { repo, classify, budget } = deps;
  const result: ReconcileResult = { subjectId, merged: [], calls: 0, tokens: 0, applied: [] };
  const subject = await repo.getSubject(subjectId);
  if (!subject) return { ...result, stopped: 'subject gone (merged earlier)' };
  const keep = await mergeDuplicates(repo, subject, result.merged);
  result.subjectId = keep.id;

  while (result.calls < MAX_CALLS) {
    const current = (await repo.current(keep.id)).sort(
      (a, b) => a.validFrom.localeCompare(b.validFrom) || a.createdAt.localeCompare(b.createdAt),
    );
    // A pair with an edge was labelled already (e.g. before reconcile existed).
    const linked = new Set((await repo.timeline(keep.id)).edges.map((e) => pairKey(e.fromId, e.toId)));
    let next: { incoming: Decision; earlier: Decision[] } | null = null;
    for (let i = 1; i < current.length && !next; i++) {
      const earlier: Decision[] = [];
      for (const e of current.slice(0, i)) {
        if (!linked.has(pairKey(current[i].id, e.id)) && !(await pairChecked(repo, current[i], e))) earlier.push(e);
      }
      if (earlier.length) next = { incoming: current[i], earlier: earlier.slice(-MAX_COMPARED) };
    }
    if (!next) return result;

    const allowed = await budget.check();
    if (!allowed.ok) return { ...result, stopped: allowed.reason };

    // The classifier's budget gate reserves and settles the tokens itself.
    let labels;
    try {
      const out = await classify(keep.canonicalName, next.incoming, next.earlier);
      labels = out.labels;
      result.tokens += out.tokens;
    } catch (error) {
      if (error instanceof BudgetRefusedError) return { ...result, stopped: error.reason };
      result.tokens += Number((error as { tokens?: number }).tokens ?? 0);
      return { ...result, calls: result.calls + 1, stopped: `classify failed: ${String(error)}` };
    }
    result.calls += 1;
    result.applied.push(await applyLabels(repo, next.incoming, next.earlier, labels));
    await markChecked(repo, next.earlier.map((e) => [next.incoming, e] as [Decision, Decision]));
  }
  return { ...result, stopped: 'call limit reached' };
}
