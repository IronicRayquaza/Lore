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
    expect(await kvsReviewLock.acquire('d1:d2')).toBe(true);
    expect(await kvsReviewLock.acquire('d1:d2')).toBe(false);
    expect(await kvsReviewLock.acquire('d3')).toBe(true);
    expect(vi.mocked(kvs.set)).toHaveBeenCalledWith('review:lock:d1:d2', expect.any(Number), {
      keyPolicy: 'FAIL_IF_EXISTS',
      ttl: { value: 60, unit: 'SECONDS' },
    });
    await kvsReviewLock.release('d1:d2');
    expect(await kvsReviewLock.acquire('d1:d2')).toBe(true);
  });

  it('reviews without the lock when storage refuses it for another reason', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(kvs.set).mockRejectedValueOnce(Object.assign(new Error('ttl not supported'), { responseDetails: { status: 400 } }));
    expect(await kvsReviewLock.acquire('d9')).toBe(true);
    vi.mocked(kvs.delete).mockRejectedValueOnce(new Error('kvs down'));
    await expect(kvsReviewLock.release('d9')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
