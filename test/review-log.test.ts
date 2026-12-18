// Astra R02: the Forge storage side of reviews. Each log entry is its own key
// (no read-modify-write array to lose concurrent entries), and the lock is an
// atomic create-if-absent that expires.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('@forge/kvs', () => {
  const kvs = {
    get: vi.fn(async (key: string) => store.get(key)),
    set: vi.fn(async (key: string, value: unknown, options?: { keyPolicy?: string }) => {
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) {
        throw Object.assign(new Error('key exists'), { code: 'KEY_ALREADY_EXISTS', responseDetails: { status: 409 } });
      }
      store.set(key, value);
    }),
    delete: vi.fn(async (key: string) => void store.delete(key)),
    query: () => {
      let prefix = '';
      const builder = {
        where: (_: string, clause: { condition: string; values: string[] }) => ((prefix = clause.values[0]!), builder),
        limit: () => builder,
        cursor: () => builder,
        getMany: async () => ({
          results: [...store].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
        }),
      };
      return builder;
    },
  };
  return {
    kvs,
    WhereConditions: { beginsWith: (v: string) => ({ condition: 'BEGINS_WITH', values: [v] }) },
    default: {},
  };
});

const { kvs } = await import('@forge/kvs');
const { kvsReviewLock, kvsReviewLog } = await import('../src/actions/review-log');

const entry = (at: number, decisionId: string) => ({
  at,
  decisionId,
  verdict: 'confirm' as const,
  reviewer: 'acct-asha',
  before: [],
  edgesAdded: [],
});

describe('review log and lock in Forge storage', () => {
  beforeEach(() => store.clear());

  it('keeps the original pending review until the audit entry is saved', async () => {
    const plan = { ...entry(1, 'a'), subjectId: 's', lockKey: 'a', after: [], edgeTo: null };
    await kvsReviewLog.begin(plan);
    await expect(kvsReviewLog.begin({ ...plan, reviewer: 'other' })).rejects.toThrow();
    expect(await kvsReviewLog.pending('s')).toEqual(plan);
    expect(await kvsReviewLog.unfinished()).toEqual([plan]);
    await kvsReviewLog.append(plan);
    await kvsReviewLog.append(plan);
    expect(await kvsReviewLog.all()).toEqual([plan]);
    expect(await kvsReviewLog.unfinished()).toEqual([]);
  });

  it('keeps every entry when two reviews are saved at once', async () => {
    await Promise.all([kvsReviewLog.append(entry(2, 'b')), kvsReviewLog.append(entry(1, 'a'))]);
    expect((await kvsReviewLog.all()).map((e) => e.decisionId)).toEqual(['a', 'b']);
  });

  it('still reads and clears the log from before R02', async () => {
    store.set('review:log', [entry(1, 'old')]);
    await kvsReviewLog.append(entry(5, 'new'));
    expect((await kvsReviewLog.all()).map((e) => e.decisionId)).toEqual(['old', 'new']);
    await kvsReviewLog.clear();
    expect(await kvsReviewLog.all()).toEqual([]);
    expect(store.size).toBe(0);
  });

  it('lets one reviewer hold a dispute at a time, with an expiry', async () => {
    const token = await kvsReviewLock.acquire('d1:d2');
    expect(token).toEqual(expect.any(String));
    expect(await kvsReviewLock.acquire('d1:d2')).toBeNull();
    expect(await kvsReviewLock.acquire('d3')).toEqual(expect.any(String));
    expect(vi.mocked(kvs.set)).toHaveBeenCalledWith('review:lock:d1:d2', token, {
      keyPolicy: 'FAIL_IF_EXISTS',
      ttl: { value: 60, unit: 'SECONDS' },
    });
    await kvsReviewLock.release('d1:d2', token!);
    expect(await kvsReviewLock.acquire('d1:d2')).toEqual(expect.any(String));
  });

  it('refuses to review when storage refuses the lock for another reason (re-audit R02)', async () => {
    vi.mocked(kvs.set).mockRejectedValueOnce(Object.assign(new Error('ttl not supported'), { responseDetails: { status: 400 } }));
    await expect(kvsReviewLock.acquire('d9')).rejects.toThrow(/nothing was changed/);
    expect(store.has('review:lock:d9')).toBe(false);
  });

  it('releases only its own lock, not one taken after it expired', async () => {
    const mine = await kvsReviewLock.acquire('d1');
    store.delete('review:lock:d1'); // expired
    const theirs = await kvsReviewLock.acquire('d1');
    await kvsReviewLock.release('d1', mine!);
    expect(store.get('review:lock:d1')).toBe(theirs);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(kvs.delete).mockRejectedValueOnce(new Error('kvs down'));
    await expect(kvsReviewLock.release('d1', theirs!)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
