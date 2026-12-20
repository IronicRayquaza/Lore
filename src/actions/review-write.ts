import { randomUUID } from 'node:crypto';
import type { Decision, Edge } from '../../packages/schema';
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

/** Only a recorded successor can explain why a confirmed winner has since closed. */
async function successorAfterReview(repo: LedgerRepo, plan: PendingReview, winner: Decision) {
  if (plan.verdict !== 'confirm' || winner.status !== 'confirmed' || !winner.validTo) return null;
  const successor = await repo.supersededBy(winner.id);
  return successor?.subjectId === plan.subjectId && successor.status === 'confirmed' &&
    successor.validFrom === winner.validTo && successor.validFrom >= winner.validFrom ? successor : null;
}

/** SQL changes are provisional until the log is saved. Project the last
 * committed status and edges for readers only. Never restore an old dispute
 * over a newer confirmed successor. Source visibility is still checked by the caller. */
export async function committedView(repo: LedgerRepo, plans: PendingReview[]) {
  const before = new Map<string, DecisionSnapshot>();
  const historical = new Map<string, { from: DecisionSnapshot; to: DecisionSnapshot }>();
  const hidden = new Set<string>();
  const winners = new Map((await repo.getDecisions(plans.map((p) => p.decisionId))).map((d) => [d.id, d]));
  for (const plan of plans) {
    const winner = winners.get(plan.decisionId);
    if (winner && await successorAfterReview(repo, plan, winner)) {
      // A newer decision already ended the winner. Don't also approve an
      // untouched predecessor while its original close is waiting for retry.
      plan.before.forEach((from, i) => {
        if (from.id !== winner.id) historical.set(from.id, { from, to: plan.after[i] });
      });
      continue;
    }
    for (const snapshot of plan.before) before.set(snapshot.id, snapshot);
    for (const id of plan.edgesAdded) hidden.add(id);
  }
  return {
    decision(d: Decision): Decision {
      const change = historical.get(d.id);
      const snapshot = change && matches(d, change.from) ? change.to : before.get(d.id);
      return snapshot ? { ...d, status: snapshot.status, validTo: snapshot.validTo } : d;
    },
    showEdge: (e: Edge) => !hidden.has(e.id),
  };
}

/** Retry the reserved edge only. A lost reply may mean it already exists. */
async function ensureReviewEdge(repo: LedgerRepo, plan: PendingReview) {
  if (!plan.edgeTo) return;
  const id = plan.edgesAdded[0];
  const existing = (await repo.edgesTouching([plan.decisionId])).find((e) => e.id === id);
  if (!existing) {
    await repo.addEdge({
      fromId: plan.decisionId, toId: plan.edgeTo, type: 'SUPERSEDES', classifiedBy: 'human', confidence: 1,
    }, id);
  } else if (existing.type !== 'SUPERSEDES' || existing.fromId !== plan.decisionId ||
    existing.toId !== plan.edgeTo || existing.classifiedBy !== 'human') {
    throw new Error('reviewDecision: decision changed during review');
  }
}

/** Resume only the intended changes, even when a write succeeded but its reply was lost. */
export async function finishReview(repo: LedgerRepo, log: ReviewLog, plan: PendingReview, canView: CanView) {
  const ids = plan.before.map((d) => d.id);
  const current = new Map((await repo.getDecisions(ids)).map((d) => [d.id, d]));
  const winner = current.get(plan.decisionId);
  const successor = winner && await successorAfterReview(repo, plan, winner);
  const preserved = new Set<string>();
  for (const [i, before] of plan.before.entries()) {
    const d = current.get(before.id);
    if (!d || d.subjectId !== plan.subjectId || !(await canSee(canView, d))) {
      throw new Error('reviewDecision: a decision this review would change is not visible to you');
    }
    if (matches(d, before) || matches(d, plan.after[i])) continue;
    // The same confirmed successor may have closed both sides while the
    // review was interrupted. Preserve those dates, including during undo.
    if (successor && d.validTo === successor.validFrom &&
        (d.id === plan.decisionId || (d.status === before.status && plan.after[i].validTo &&
          (await repo.supersededBy(d.id))?.id === successor.id))) {
      preserved.add(d.id);
      continue;
    }
    throw new Error('reviewDecision: decision changed during review');
  }
  if (preserved.size) {
    const skipEdge = plan.edgeTo && preserved.has(plan.edgeTo);
    plan = {
      ...plan, preservedIds: [...preserved],
      after: plan.after.map((d) => preserved.has(d.id) ? { ...d, validTo: successor!.validFrom } : d),
      ...(skipEdge ? { edgeTo: null, edgesAdded: [] } : {}),
    };
  }
  // Confirm the replacement before closing its predecessor. Never leave a gap.
  for (const target of plan.after) {
    const d = current.get(target.id)!;
    if (d.status !== target.status) await repo.setStatus(target.id, target.status);
    if (target.validTo && d.validTo === null) await repo.closeValidity(target.id, target.validTo);
  }
  await ensureReviewEdge(repo, plan);
  const saved = new Map((await repo.getDecisions(ids)).map((d) => [d.id, d]));
  for (const target of plan.after) {
    const d = saved.get(target.id);
    if (!d || !matches(d, target)) throw new Error('reviewDecision: write incomplete, try again');
  }
  await log.append(plan);
}
