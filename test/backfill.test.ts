import { describe, expect, it } from 'vitest';
import { backfillTick, configFromEnv, type BackfillClient, type BackfillState } from '../src/ingest/backfill';

function memoryStore() {
  let state: BackfillState | undefined;
  return { get: async () => state, set: async (s: BackfillState) => void (state = s), peek: () => state };
}

const client: BackfillClient = {
  spaceId: async (key) => (key === 'LUMENENG' ? '98' : null),
  pages: async (_spaceId, cursor) =>
    cursor
      ? { pages: [{ id: '3', version: 1 }] }
      : { pages: [{ id: '1', version: 2 }, { id: '2', version: null }], cursor: 'next-1' },
  issues: async (_key, token) => (token ? { issueIds: ['11'] } : { issueIds: ['10'], nextPageToken: 't2' }),
  commentIds: async (issueId) => (issueId === '10' ? ['100', '101'] : []),
};

describe('backfillTick', () => {
  it('walks one page per tick for the space and the project, then stops', async () => {
    const store = memoryStore();
    const config = { spaceKey: 'LUMENENG', projectKey: 'LUMEN' };

    const first = await backfillTick('c1', config, client, store);
    expect(first.map((j) => j.sourceAri)).toEqual([
      'ari:cloud:confluence:c1:page/1',
      'ari:cloud:confluence:c1:page/2',
      'ari:cloud:jira:c1:issue-comment/10/100',
      'ari:cloud:jira:c1:issue-comment/10/101',
    ]);
    expect(first[0].version).toBe(2);

    const second = await backfillTick('c1', config, client, store);
    expect(second.map((j) => j.sourceAri)).toEqual(['ari:cloud:confluence:c1:page/3']);
    expect(store.peek()).toMatchObject({ confluence: { done: true }, jira: { done: true } });

    expect(await backfillTick('c1', config, client, store)).toEqual([]);
  });

  it('restarts a walk when its key changes, and stops on an unknown space', async () => {
    const store = memoryStore();
    await backfillTick('c1', { spaceKey: 'LUMENENG' }, client, store);
    await backfillTick('c1', { spaceKey: 'OTHER' }, client, store);
    expect(store.peek()?.confluence).toEqual({ spaceKey: 'OTHER', done: true });
  });

  it('only accepts plain keys from the environment', () => {
    expect(configFromEnv({ BACKFILL_SPACE_KEY: ' LUMENENG ', BACKFILL_PROJECT_KEY: 'LUMEN" OR 1=1' })).toEqual({
      spaceKey: 'LUMENENG',
      projectKey: undefined,
    });
  });
});
