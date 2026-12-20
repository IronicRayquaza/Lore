// Review undo log (Member A). Every human review records who made it, when,
// the verdict and what it changed, so the dev-only admin action
// "reopen:<nonce>" can put a site back exactly as it was before anyone
// reviewed: e.g. "Public API rate limit" back to Contested after the video is
// recorded, so judges can try the review themselves.
//
// Astra R02: each entry is its own key, so two reviews saved at once can't
// overwrite each other (the old single array was read-modify-write), and a
// short-lived lock per dispute stops two people settling it at the same time.
import { randomUUID } from 'node:crypto';
import { kvs, WhereConditions } from '@forge/kvs';
import type { DecisionStatus } from '../../packages/schema';
import type { LedgerRepo } from '../ledger/repo';

export interface DecisionSnapshot {
  id: string;
  status: DecisionStatus;
  validTo: string | null;
}

export interface ReviewEntry {
  subjectId?: string;
  at: number;
  decisionId: string;
  verdict: 'confirm' | 'reject';
  /** Atlassian account id of the person who reviewed, from the Forge context. Missing on entries from before R02. */
  reviewer?: string;
  /** Every decision the review touched, as it was before. */
  before: DecisionSnapshot[];
  /** Every decision the review touched, as it was after. */
  after?: DecisionSnapshot[];
  /** Edges the review created. */
  edgesAdded: string[];
  /** Already closed by a later, independently recorded decision. */
  preservedIds?: string[];
}

/** One durable intent per subject. A retry uses the original actor, snapshots and edge ID. */
export interface PendingReview extends ReviewEntry {
  subjectId: string;
  lockKey: string;
  after: DecisionSnapshot[];
  edgeTo: string | null;
}

export interface ReviewLog {
  begin(entry: PendingReview): Promise<void>;
  pending(subjectId: string): Promise<PendingReview | undefined>;
  unfinished(): Promise<PendingReview[]>;
  append(entry: ReviewEntry): Promise<void>;
  /** Oldest first. */
  all(): Promise<ReviewEntry[]>;
  clear(): Promise<void>;
}

/** Before R02 the whole log was one array under this key; still read and cleared. */
const LEGACY_KEY = 'review:log';
const ENTRY_PREFIX = 'review:entry:';
const PENDING_PREFIX = 'review:pending:';

const entryKey = (e: ReviewEntry) => `${ENTRY_PREFIX}${String(e.at).padStart(15, '0')}:${e.decisionId}`;

async function entryKeys<T extends ReviewEntry = ReviewEntry>(prefix = ENTRY_PREFIX): Promise<{ key: string; value: T }[]> {
  const found: { key: string; value: T }[] = [];
  let cursor: string | undefined;
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany<T>();
    found.push(...page.results);
    cursor = page.nextCursor;
  } while (cursor);
  return found;
}

export const kvsReviewLog: ReviewLog = {
  begin: (entry) => kvs.set(PENDING_PREFIX + entry.subjectId, entry, { keyPolicy: 'FAIL_IF_EXISTS' }),
  pending: (id) => kvs.get<PendingReview>(PENDING_PREFIX + id),
  unfinished: async () => (await entryKeys<PendingReview>(PENDING_PREFIX)).map((r) => r.value),
  async append(entry) {
    await kvs.set(entryKey(entry), entry);
    if (entry.subjectId) await kvs.delete(PENDING_PREFIX + entry.subjectId);
  },
  async all() {
    const legacy = (await kvs.get<ReviewEntry[]>(LEGACY_KEY)) ?? [];
    const entries = (await entryKeys()).map((r) => r.value);
    return [...legacy, ...entries].sort((a, b) => a.at - b.at);
  },
  async clear() {
    for (const prefix of [ENTRY_PREFIX, PENDING_PREFIX]) {
      for (const { key } of await entryKeys(prefix)) await kvs.delete(key);
    }
    await kvs.delete(LEGACY_KEY);
  },
};

/** In-memory log for tests. */
export function memoryReviewLog(): ReviewLog & { entries: ReviewEntry[] } {
  const pending = new Map<string, PendingReview>();
  const entries: ReviewEntry[] = [];
  return {
    entries,
    async begin(entry) {
      if (pending.has(entry.subjectId)) throw new Error('review already in progress');
      pending.set(entry.subjectId, entry);
    },
    pending: async (id) => pending.get(id),
    unfinished: async () => [...pending.values()],
    async append(entry) {
      if (!entries.some((e) => entryKey(e) === entryKey(entry))) entries.push(entry);
      if (entry.subjectId) pending.delete(entry.subjectId);
    },
    all: async () => [...entries],
    async clear() {
      entries.splice(0);
      pending.clear();
    },
  };
}

/**
 * One review of a dispute at a time. acquire is atomic: it returns a token,
 * or null when someone else holds the lock, and throws when storage can't
 * say (so no review runs unguarded; Astra re-audit R02). A lock left behind by
 * a crashed call expires. release frees the lock only if it still holds this
 * token, so a slow review can't free a lock someone took after it expired.
 */
export interface ReviewLock {
  acquire(key: string): Promise<string | null>;
  release(key: string, token: string): Promise<void>;
}

const LOCK_PREFIX = 'review:lock:';

export const kvsReviewLock: ReviewLock = {
  async acquire(key) {
    const token = randomUUID();
    try {
      await kvs.set(LOCK_PREFIX + key, token, {
        keyPolicy: 'FAIL_IF_EXISTS',
        ttl: { value: 60, unit: 'SECONDS' },
      });
      return token;
    } catch (err) {
      if (isKeyConflict(err)) return null; // someone else is reviewing this dispute
      console.warn('review lock unavailable:', err instanceof Error ? err.message : err);
      throw new Error('review: storage is unavailable, so nothing was changed; try again in a moment', { cause: err });
    }
  },
  async release(key, token) {
    try {
      // Not atomic, but only a lock that expired between these two calls is at risk.
      if ((await kvs.get(LOCK_PREFIX + key)) !== token) return;
      await kvs.delete(LOCK_PREFIX + key);
    } catch (err) {
      console.warn('review lock not released (it expires):', err instanceof Error ? err.message : err);
    }
  },
};

/** FAIL_IF_EXISTS hit an existing key (HTTP 409, or a conflict/exists error code). */
function isKeyConflict(err: unknown): boolean {
  const e = err as { responseDetails?: { status?: number }; code?: unknown } | null;
  return e?.responseDetails?.status === 409 || /exist|conflict/i.test(String(e?.code ?? ''));
}

/** In-process lock for tests. */
export function memoryReviewLock(): ReviewLock & { held: Map<string, string> } {
  const held = new Map<string, string>();
  let next = 0;
  return {
    held,
    acquire: async (key) => {
      if (held.has(key)) return null;
      const token = `t${++next}`;
      held.set(key, token);
      return token;
    },
    release: async (key, token) => {
      if (held.get(key) === token) held.delete(key);
    },
  };
}

/** Undoes every logged review, newest first, then clears the log. */
export async function undoReviews(repo: LedgerRepo, log: ReviewLog): Promise<{ undone: number }> {
  // A crash after writing the entry but before clearing the intent leaves both.
  const byKey = new Map((await log.all()).map((e) => [entryKey(e), e]));
  for (const entry of await log.unfinished()) byKey.set(entryKey(entry), entry);
  const entries = [...byKey.values()].sort((a, b) => a.at - b.at);
  for (const entry of [...entries].reverse()) {
    for (const edgeId of entry.edgesAdded) await repo.deleteEdge(edgeId);
    for (const snap of entry.before) {
      if (entry.preservedIds?.includes(snap.id)) continue;
      await repo.setStatus(snap.id, snap.status);
      await repo.setValidTo(snap.id, snap.validTo);
    }
  }
  await log.clear();
  return { undone: entries.length };
}
