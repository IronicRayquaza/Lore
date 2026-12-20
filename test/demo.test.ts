import { describe, expect, it } from 'vitest';
import { MARKER } from '../seed/content';
import story from '../seed/story.json';
import { ReplyError, getDemoStatus, loadDemo, type DemoClient, type DemoDeps, type DemoState } from '../src/ui/demo';
import type { IngestJob } from '../src/ingest/events';

const who = { cloudId: 'cloud-1', accountId: 'me', siteUrl: 'https://demo.atlassian.net' };

/** A stand-in site. Every product call takes `callMs`. */
function fakeSite(over: Partial<DemoDeps> = {}, callMs = 100) {
  let time = 1_000_000;
  let nextId = 100;
  let state: DemoState | undefined;
  let project: string | null = null;
  let space: string | null = null;
  const titles = new Map<string, string>();
  const made: string[] = [];
  const pages: string[] = [];
  const queued: IngestJob[] = [];
  const fail: { next?: Error } = {};
  const call = (what?: string) => {
    time += callMs;
    if (what && fail.next) {
      const error = fail.next;
      fail.next = undefined;
      throw error;
    }
    if (what) made.push(what);
    return String(nextId++);
  };
  const client: DemoClient = {
    project: async () => {
      call();
      return project === null ? null : { description: project, issueTypes: [{ id: '1', name: 'Task', subtask: false }] };
    },
    space: async () => {
      call();
      return space === null ? null : { id: '7', description: space };
    },
    createProject: async () => {
      call('project');
      project = MARKER;
    },
    createSpace: async () => {
      call('space');
      space = MARKER;
      return { id: '7' };
    },
    createIssue: async () => {
      const id = call('issue');
      return { id, key: `LUMEN-${id}` };
    },
    createComment: async () => ({ id: call('comment') }),
    createPage: async (body) => {
      const { title } = body as { title: string };
      if (titles.has(title)) throw new ReplyError('title taken', 400);
      const id = call('page');
      titles.set(title, id);
      pages.push(JSON.stringify(body));
      return { id };
    },
    pageByTitle: async (_space, title) => (titles.has(title) ? { id: titles.get(title)! } : null),
  };
  const deps: DemoDeps = {
    client,
    load: async () => structuredClone(state),
    save: async (s) => void (state = structuredClone(s)),
    enqueue: async (jobs) => void queued.push(...jobs),
    now: () => time,
    story,
    allowed: () => true,
    reads: () => true,
    ...over,
  };
  return {
    deps,
    made,
    pages,
    queued,
    fail,
    existing: (text: string) => void (project = text),
    state: () => state!,
    patch: (change: Partial<DemoState>) => void (state = { ...state!, ...change }),
    async finish() {
      let calls = 0;
      let status;
      do {
        status = await loadDemo(who, deps);
        if (++calls > 50) throw new Error('never finishes');
      } while (status.phase !== 'loaded');
      return { calls, status };
    },
  };
}

const count = (list: string[], what: string) => list.filter((x) => x === what).length;

describe('demo loader', () => {
  it('makes everything once, over several short calls, and queues all of it', async () => {
    const site = fakeSite({}, 800);
    const { calls, status } = await site.finish();
    expect(calls).toBeGreaterThan(2);
    expect(status).toMatchObject({ done: status.total, problem: null, waitSeconds: 0 });
    expect([count(site.made, 'project'), count(site.made, 'space')]).toEqual([1, 1]);
    expect(count(site.made, 'issue')).toBe(story.issues.length);
    expect(count(site.made, 'page') + count(site.made, 'comment')).toBe(story.items.length);
    expect(new Set(site.queued.map((j) => j.sourceAri)).size).toBe(story.items.length);
    expect(site.pages.join()).toContain('https://demo.atlassian.net/browse/LUMEN-');
  });

  it('does nothing after it has loaded', async () => {
    const site = fakeSite();
    await site.finish();
    const before = site.made.length;
    expect((await loadDemo(who, site.deps)).phase).toBe('loaded');
    expect(site.made).toHaveLength(before);
  });

  it("never touches a project it didn't make", async () => {
    const site = fakeSite();
    site.existing('Our real project');
    expect(await loadDemo(who, site.deps)).toMatchObject({ phase: 'ready', problem: 'exists' });
    expect(site.made).toEqual([]);
  });

  it('says the key is held when a trashed project still has it', async () => {
    const site = fakeSite();
    // Lookups can't see the trashed project, but Jira still refuses its key.
    site.fail.next = new ReplyError(
      'create project: HTTP 400 {"errors":{"projectKey":"A project with that project key already exists."}}',
      400,
    );
    expect(await loadDemo(who, site.deps)).toMatchObject({ problem: 'exists', done: 0 });
    expect(site.state().busyUntil).toBe(0);
    expect((await site.finish()).status.phase).toBe('loaded');
  });

  it('waits when rate limited, then carries on without repeating anything', async () => {
    const site = fakeSite({}, 800);
    await loadDemo(who, site.deps);
    site.fail.next = new ReplyError('slow down', 429, 7);
    expect(await loadDemo(who, site.deps)).toMatchObject({ phase: 'started', waitSeconds: 7 });
    await site.finish();
    expect(count(site.made, 'issue')).toBe(story.issues.length);
  });

  it('says when the person may not create things', async () => {
    const site = fakeSite();
    site.fail.next = new ReplyError('no', 403);
    expect(await loadDemo(who, site.deps)).toMatchObject({ problem: 'forbidden', done: 0 });
  });

  it("passes Forge's request for consent on, and frees the lock", async () => {
    const site = fakeSite();
    site.fail.next = new Error('Authentication Required');
    await expect(loadDemo(who, site.deps)).rejects.toThrow('Authentication Required');
    expect(site.state().busyUntil).toBe(0);
    expect((await site.finish()).status.phase).toBe('loaded');
  });

  it('lets only one call work at a time', async () => {
    const site = fakeSite({}, 800);
    await loadDemo(who, site.deps);
    const before = site.made.length;
    site.patch({ busyUntil: site.deps.now() + 1000 });
    expect((await loadDemo(who, site.deps)).waitSeconds).toBeGreaterThan(0);
    expect(site.made).toHaveLength(before);
  });

  it('reuses what a stopped call made but could not save', async () => {
    const site = fakeSite();
    await site.finish();
    site.patch({ loadedAt: undefined, issueTypeId: undefined, spaceId: undefined, items: 0, jobs: [] });
    await site.finish();
    expect([count(site.made, 'project'), count(site.made, 'space')]).toEqual([1, 1]);
    expect(count(site.made, 'page')).toBe(story.items.filter((i) => i.type === 'page').length);
  });

  it('stays hidden and does nothing without the permissions', async () => {
    const site = fakeSite({ allowed: () => false });
    expect((await getDemoStatus(site.deps)).phase).toBe('unavailable');
    expect((await loadDemo(who, site.deps)).phase).toBe('unavailable');
    expect(site.made).toEqual([]);
  });
});
