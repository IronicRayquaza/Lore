import { describe, expect, it } from 'vitest';
import { MARKER, OLD_MARKER, commentBody, pageBody } from '../seed/content';
import {
  STORY,
  checkStory,
  readConfig,
  seed,
  type Story,
  type StoryItem,
} from '../seed/seed';

const config = { site: 'https://demo.atlassian.net', email: 'me@example.com', token: 'test-token' };
const page = STORY.items.find((i) => i.id === 'session-postgres')!;

/** A stand-in site. `existing` is the description of an earlier space and project. */
function fakeSite(existing?: string, limitFirst = false) {
  const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  let present = existing !== undefined;
  let created = false;
  let limited = limitFirst;
  let nextId = 100;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fetch = (async (url: string, init: RequestInit) => {
    const method = init.method!;
    const path = url.replace(config.site, '');
    if (limited) {
      limited = false;
      return new Response('', { status: 429, headers: { 'Retry-After': '3' } });
    }
    calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (path === '/rest/api/3/myself') return json({ accountId: 'me' });
    if (path === '/_edge/tenant_info') return json({ cloudId: 'cloud-1' });
    if (method === 'DELETE') {
      if (path.startsWith('/wiki')) present = false;
      return new Response(null, { status: 204 });
    }
    if (method === 'POST') {
      const id = String(nextId++);
      if (path === '/rest/api/3/project') created = true;
      if (path === '/rest/api/3/issue') return json({ id, key: `LUMEN-${id}` });
      return json({ id, _links: { webui: `/spaces/LUMENENG/pages/${id}` } });
    }
    if (created) return json({ issueTypes: [{ id: '1', name: 'Task', subtask: false }] });
    if (!present) return json({}, 404);
    return path.startsWith('/wiki')
      ? json({ description: { plain: { value: existing } } })
      : json({ description: existing });
  }) as typeof globalThis.fetch;
  const waits: number[] = [];
  const options = {
    fetch,
    log: () => {},
    sleep: async (ms: number) => void waits.push(ms),
  };
  const writes = () => calls.filter((c) => c.method !== 'GET');
  return { calls, waits, options, writes };
}

describe('seed story', () => {
  it('has no broken links, targets or dates', () => {
    expect(checkStory(STORY)).toEqual([]);
  });

  it('has the mix T10 asks for', () => {
    const decisions = STORY.items.flatMap((i) => (i.decision ? [i.decision] : []));
    const count = (relation: string) => decisions.filter((d) => d.relation === relation).length;
    expect(decisions).toHaveLength(30);
    expect([count('supersedes'), count('contradicts')]).toEqual([6, 2]);
    expect(STORY.items.filter((i) => i.stale)).toHaveLength(1);
    expect(STORY.items.some((i) => i.decision === null)).toBe(true);
  });

  it('links an issue from the stale page, so it has a blast radius', () => {
    expect(STORY.items.find((i) => i.stale)!.links!.length).toBeGreaterThan(0);
  });

  it('reports mistakes', () => {
    const bad: Story = {
      ...STORY,
      items: [
        { ...page, links: ['nope'] },
        { ...page, date: '2026-01-01', links: [] } as StoryItem,
      ],
    };
    expect(checkStory(bad).join()).toMatch(/unknown issue nope.*used twice.*date order/);
  });
});

describe('seed content', () => {
  it('states owner and date, escapes text and links issues', () => {
    const html = pageBody({ ...page, text: ['a < b & c'] }, ['https://x.atlassian.net/browse/A-1']);
    expect(html).toContain('Asha Rao, 14 September 2026');
    expect(html).toContain('a &lt; b &amp; c');
    expect(html).toContain('href="https://x.atlassian.net/browse/A-1"');
    expect(JSON.stringify(commentBody(page))).toContain('Asha Rao, 14 September 2026');
  });
});

describe('seed run', () => {
  it('creates everything in story order and returns the ids', async () => {
    const site = fakeSite();
    const result = await seed(config, STORY, site.options);
    expect(Object.keys(result.items)).toEqual(STORY.items.map((i) => i.id));
    expect(Object.keys(result.issues)).toHaveLength(STORY.issues.length);
    const stale = site.calls.find((c) => c.body?.title === page.title)!;
    expect(JSON.stringify(stale.body)).toContain(result.issues['session-index'].key);
    expect(site.writes().filter((c) => c.method === 'DELETE')).toEqual([]);
  });

  it('stops when the seed is already there', async () => {
    const site = fakeSite(MARKER);
    await expect(seed(config, STORY, site.options)).rejects.toThrow('--reset');
    expect(site.writes()).toEqual([]);
  });

  it('never deletes a space or project it did not make', async () => {
    const site = fakeSite('Our real project');
    await expect(seed(config, STORY, { ...site.options, reset: true })).rejects.toThrow(
      "wasn't made by this script",
    );
    expect(site.writes()).toEqual([]);
  });

  it('deletes its own earlier seed with reset', async () => {
    const site = fakeSite(MARKER);
    await seed(config, STORY, { ...site.options, reset: true });
    expect(site.writes().slice(0, 3).map((c) => `${c.method} ${c.path}`)).toEqual([
      'DELETE /wiki/rest/api/space/LUMENENG',
      'DELETE /rest/api/3/project/LUMEN?enableUndo=false',
      'POST /rest/api/3/project',
    ]);
  });

  it('still knows a seed made before the rename to Lore', async () => {
    const site = fakeSite(OLD_MARKER);
    await seed(config, STORY, { ...site.options, reset: true });
    expect(site.writes()[0]).toMatchObject({ method: 'DELETE', path: '/wiki/rest/api/space/LUMENENG' });
  });

  it('waits and retries when rate limited', async () => {
    const site = fakeSite(undefined, true);
    await seed(config, STORY, site.options);
    expect(site.waits).toEqual([3000]);
  });
});

describe('seed config', () => {
  it('accepts only an Atlassian cloud site', () => {
    const env = { SEED_EMAIL: 'a@b.c', SEED_API_TOKEN: 't' };
    expect(readConfig({ ...env, SEED_SITE: 'demo.atlassian.net/' }).site).toBe(config.site);
    expect(() => readConfig({ ...env, SEED_SITE: 'https://atlassian.net.evil.com' })).toThrow();
    expect(() => readConfig({ ...env, SEED_SITE: 'http://demo.atlassian.net' })).toThrow();
    expect(() => readConfig(env)).toThrow('SEED_SITE');
  });
});
