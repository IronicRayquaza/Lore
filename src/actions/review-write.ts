import { randomUUID } from 'node:crypto';
import type { Decision } from '../../packages/schema';
import type { LedgerRepo } from '../ledger/repo';
import type { DecisionSnapshot, PendingReview, ReviewLog } from './review-log';
import { canSee, type CanView } from './visibility';

export function disputeKey(decision: Decision, rival: Decision | null) {
  return rival ? [decision.id, rival.id].sort().join(':') : decision.id;
}

/** Plan the entire change before writing. Forge SQL and KVS cannot commit together. */
export function planReview(
  decision: Decision,
  verdict: 'confirm' | 'reject',
  reviewer: string,
  rival: Decision | null,
  closes: Decision[],
): PendingReview {
  const touched = [decision, ...closes, ...(rival ? [rival] : [])];
  const before = [...new Map(touched.map(({ id, status, validTo }) => [id, { id, status, validTo }])).values()];
  const edgeTo = verdict === 'confirm' && rival && Date.parse(decision.validFrom) >= Date.parse(rival.validFrom)
    ? rival.id : null;
  const after = before.map((d): DecisionSnapshot => {
    if (d.id === decision.id) return { ...d, status: verdict === 'confirm' ? 'confirmed' : 'rejected' };
    if (verdict === 'reject') return d;
    if (d.id === rival?.id && !edgeTo) return { ...d, status: 'rejected' };
    return { ...d, validTo: decision.validFrom };
  });
  return {
    at: Date.now(), subjectId: decision.subjectId, decisionId: decision.id, verdict, reviewer,
    lockKey: disputeKey(decision, rival), before, after, edgeTo, edgesAdded: edgeTo ? [randomUUID()] : [],
  };
}

function matches(d: Decision, snapshot: DecisionSnapshot): boolean {
  return d.status === snapshot.status && d.validTo === snapshot.validTo;
}

/** Resume only the intended changes, even when a write succeeded but its reply was lost. */
export async function finishReview(repo: LedgerRepo, log: ReviewLog, plan: PendingReview, canView: CanView) {
  const ids = plan.before.map((d) => d.id);
  const current = new Map((await repo.getDecisions(ids)).map((d) => [d.id, d]));
  for (const [i, before] of plan.before.entries()) {
    const d = current.get(before.id);
    if (!d || d.subjectId !== plan.subjectId || !(await canSee(canView, d))) {
      throw new Error('reviewDecision: a decision this review would change is not visible to you');
    }
    if (!matches(d, before) && !matches(d, plan.after[i])) throw new Error('reviewDecision: decision changed during review');
  }
  // Confirm the replacement before closing its predecessor. Never leave a gap.
  for (const target of plan.after) {
    const d = current.get(target.id)!;
    if (d.status !== target.status) await repo.setStatus(target.id, target.status);
    if (target.validTo && d.validTo === null) await repo.closeValidity(target.id, target.validTo);
  }
  if (plan.edgeTo) {
    const edgeId = plan.edgesAdded[0];
    const exists = (await repo.edgesTouching([plan.decisionId])).some((e) => e.id === edgeId);
    if (!exists) {
      await repo.addEdge({
        fromId: plan.decisionId, toId: plan.edgeTo, type: 'SUPERSEDES', classifiedBy: 'human', confidence: 1,
      }, edgeId);
    }
  }
  const saved = new Map((await repo.getDecisions(ids)).map((d) => [d.id, d]));
  for (const target of plan.after) {
    const d = saved.get(target.id);
    if (!d || !matches(d, target)) throw new Error('reviewDecision: write incomplete, try again');
  }
  await log.append(plan);
}
