// Review undo log (Member A). Every owner review records what it changed, so
// the dev-only admin action "reopen:<nonce>" can put a site back exactly as it
// was before anyone reviewed: e.g. "Public API rate limit" back to Contested
// after the video is recorded, so judges can try the review themselves.
import { kvs } from '@forge/kvs';
import type { DecisionStatus } from '../../packages/schema';
import type { LedgerRepo } from '../ledger/repo';

export interface DecisionSnapshot {
  id: string;
  status: DecisionStatus;
  validTo: string | null;
}

export interface ReviewEntry {
  at: number;
  decisionId: string;
  verdict: 'confirm' | 'reject';
  /** Every decision the review touched, as it was before. */
  before: DecisionSnapshot[];
  /** Edges the review created. */
  edgesAdded: string[];
}

export interface ReviewLog {
  append(entry: ReviewEntry): Promise<void>;
  all(): Promise<ReviewEntry[]>;
  clear(): Promise<void>;
}

const LOG_KEY = 'review:log';
const MAX_ENTRIES = 200;

export const kvsReviewLog: ReviewLog = {
  async append(entry) {
    const entries = (await kvs.get<ReviewEntry[]>(LOG_KEY)) ?? [];
    await kvs.set(LOG_KEY, [...entries, entry].slice(-MAX_ENTRIES));
  },
  all: async () => (await kvs.get<ReviewEntry[]>(LOG_KEY)) ?? [],
  clear: () => kvs.delete(LOG_KEY),
};

/** In-memory log for tests. */
export function memoryReviewLog(): ReviewLog & { entries: ReviewEntry[] } {
  const entries: ReviewEntry[] = [];
  return {
    entries,
    append: async (e) => void entries.push(e),
    all: async () => [...entries],
    clear: async () => void entries.splice(0),
  };
}

/** Undoes every logged review, newest first, then clears the log. */
export async function undoReviews(repo: LedgerRepo, log: ReviewLog): Promise<{ undone: number }> {
  const entries = await log.all();
  for (const entry of [...entries].reverse()) {
    for (const edgeId of entry.edgesAdded) await repo.deleteEdge(edgeId);
    for (const snap of entry.before) {
      await repo.setStatus(snap.id, snap.status);
      await repo.setValidTo(snap.id, snap.validTo);
    }
  }
  await log.clear();
  return { undone: entries.length };
}
