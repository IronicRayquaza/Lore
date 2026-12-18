import { describe, expect, it, vi } from 'vitest';
import { AtRiskItem as AtRiskItemSchema, type Decision } from '../packages/schema';
import {
  blastRadius,
  isTransientGraphError,
  workItemsFrom,
  type GraphCache,
  type GraphCacheEntry,
  type GraphRequest,
} from '../src/graph/blast';

const PAGE = 'ari:cloud:confluence:c1:page/3833859';
const ISSUE = 'ari:cloud:jira:c1:issue/66401';
const COMMENT = 'ari:cloud:jira:c1:issue-comment/66401/84900';

const decision = (sources: Decision['sources']): Decision => ({
  id: 'd1',
  subjectId: 's1',
  choice: 'Postgres',
  rationale: '',
  quote: 'q',
  ownerAri: null,
  confidence: 0.9,
  status: 'confirmed',
  validFrom: '2026-09-14T00:00:00.000Z',
  validTo: '2026-11-20T00:00:00.000Z',
  createdAt: '2026-12-12T00:00:00.000Z',
  sources,
});

const pageSource = { id: 'src', decisionId: 'd1', ari: PAGE, containerAri: PAGE, kind: 'confluence-page' as const, version: 1, url: 'https://x/wiki/p', title: 'ADR-001' };

const workItems = {
  customQuery: {
    edges: [
      { node: { columns: [{ key: 'item', value: { __typename: 'CypherQueryResultNode', id: 'n1', data: { __typename: 'JiraWorkItem', id: 'ari:cloud:jira:c1:issue/66401', key: 'LUMEN-1', summary: 'Add an index to the session table', webUrl: 'https://x/browse/LUMEN-1' } } }] } },
      { node: { columns: [{ key: 'item', value: { __typename: 'CypherQueryResultNode', id: 'n2', data: { __typename: 'JiraWorkItem', id: 'ari:cloud:jira:c1:issue/66402', key: 'LUMEN-2', summary: 'Nightly job', webUrl: 'https://x/browse/LUMEN-2' } } }] } },
    ],
  },
};
const pagePeople = {
  owners: { edges: [{ node: { __typename: 'AtlassianUser', id: 'ari:cloud:identity::user/u1', name: 'Asha Rao' } }] },
  contributors: { edges: [{ node: { __typename: 'AtlassianUser', id: 'ari:cloud:identity::user/u1', name: 'Asha Rao' } }, { node: { __typename: 'AtlassianUser', id: 'ari:cloud:identity::user/u2', name: 'Ben Ortiz' } }] },
};
const userTeams = {
  atlassianUserInTeams: { edges: [{ node: { __typename: 'AtlassianTeam', id: 'ari:cloud:identity::team/t1', displayName: 'Checkout', profileUrl: 'https://x/people/team/t1' } }] },
};

function fakeGraph(overrides: Partial<Record<'items' | 'people' | 'teams', unknown>> = {}) {
  return vi.fn<GraphRequest>(async (query) => {
    const pick = query.includes('customQuery') ? 'items' : query.includes('confluencePageOwners') ? 'people' : 'teams';
    const value = pick in overrides ? overrides[pick] : { items: workItems, people: pagePeople, teams: userTeams }[pick];
    if (value instanceof Error) throw value;
    return value;
  });
}

describe('blast radius', () => {
  it('looks up each page once even when the decision cites many revisions', async () => {
    const graph = fakeGraph();
    const sources = [1, 2, 3].map((version) => ({ ...pageSource, version }));
    const result = await blastRadius(decision(sources), { graph, pageWorkItemsKey: 'k' });
    expect(result.items).toHaveLength(5);
    expect(graph).toHaveBeenCalledTimes(3); // issues, people, teams
  });

  it('collects linked issues, owners, contributors and owner teams for a page, without duplicates', async () => {
    const graph = fakeGraph();
    const { items, incomplete } = await blastRadius(decision([pageSource]), { graph, pageWorkItemsKey: 'key-1', log: () => {} });
    expect(items.map((i) => [i.title, i.relation, i.hops])).toEqual([
      ['LUMEN-1 Add an index to the session table', 'linked issue', 1],
      ['LUMEN-2 Nightly job', 'linked issue', 1],
      ['Asha Rao', 'page owner', 1],
      ['Ben Ortiz', 'contributor', 1],
      ['Checkout', "owner's team", 2],
    ]);
    items.forEach((i) => AtRiskItemSchema.parse(i));
    expect(graph.mock.calls[0][1]).toEqual({ queryKey: 'key-1', queryParams: { id: PAGE } });
    expect(incomplete).toBe(false);
  });

  it('skips linked issues until the persisted query key is set', async () => {
    const graph = fakeGraph();
    const { items, incomplete } = await blastRadius(decision([pageSource]), { graph, pageWorkItemsKey: '', log: () => {} });
    expect(items.some((i) => i.kind === 'jira-issue')).toBe(false);
    expect(graph.mock.calls.some(([q]) => q.includes('customQuery'))).toBe(false);
    // Linked work wasn't looked at, so the result can't pass for complete
    // (re-audit R09: the Map said "No linked work found"); but nothing failed.
    expect(incomplete).toBe(true);
  });

  it('marks a lookup as possibly cut only when it returns more than it lists, apart from a failure (R09 re-audit)', async () => {
    const node = (i: number) => ({
      node: { columns: [{ key: 'item', value: { __typename: 'CypherQueryResultNode', id: `n${i}`, data: { __typename: 'JiraWorkItem', id: `ari:cloud:jira:c1:issue/${7000 + i}`, key: `L-${i}`, summary: 's', webUrl: `https://x/browse/L-${i}` } } }] },
    });
    const items = (n: number) => ({ customQuery: { edges: Array.from({ length: n }, (_, i) => node(i)) } });
    const cut = await blastRadius(decision([pageSource]), { graph: fakeGraph({ items: items(25) }), pageWorkItemsKey: 'k', log: () => {} });
    expect(cut).toMatchObject({ incomplete: true, failed: false });
    expect(cut.limits).toContain('there may be more than 24 linked Jira work items');
    expect(cut.items.filter((i) => i.kind === 'jira-issue')).toHaveLength(24);
    // Exactly 24 is all of them (the query asks for 25, the graph's most).
    const exact = await blastRadius(decision([pageSource]), { graph: fakeGraph({ items: items(24) }), pageWorkItemsKey: 'k', log: () => {} });
    expect(exact.limits ?? []).not.toContain('there may be more than 24 linked Jira work items');
    // The graph refuses first > 25 on the persisted query (seen live 18 Dec).
    const asked = vi.fn<GraphRequest>(async () => items(1));
    await blastRadius(decision([pageSource]), { graph: asked, pageWorkItemsKey: 'k', log: () => {} });
    expect(asked.mock.calls.find(([q]) => q.includes('customQuery'))![0]).toMatch(/first: 25\b/);

    const user = (i: number) => ({ node: { __typename: 'AtlassianUser', id: `ari:cloud:identity::user/o${i}`, name: `Owner ${i}` } });
    const crowd = (n: number) => ({ owners: { edges: Array.from({ length: n }, (_, i) => user(i)) }, contributors: { edges: [] } });
    const people = await blastRadius(decision([pageSource]), { graph: fakeGraph({ people: crowd(11) }), pageWorkItemsKey: 'k', log: () => {} });
    expect(people.incomplete).toBe(true);
    expect(people.limits).toEqual(['there may be more page owners or contributors than listed', 'teams are checked for the first 3 page owners only']);
    expect(people.items.filter((i) => i.relation === 'page owner')).toHaveLength(10);
    // Teams checked for only 3 of 10 owners: named, but not incomplete (the
    // owners themselves are all listed).
    const ten = await blastRadius(decision([pageSource]), { graph: fakeGraph({ people: crowd(10) }), pageWorkItemsKey: 'k', log: () => {} });
    expect(ten.limits).toEqual(['teams are checked for the first 3 page owners only']);
    expect(ten.incomplete).toBe(false);

    // An owner in more teams than listed (kfqm's Session store, 18 Dec): the
    // linked work and people are all there, so it is not incomplete.
    const team = (i: number) => ({ node: { __typename: 'AtlassianTeam', id: `ari:cloud:identity::team/t${i}`, displayName: `T${i}`, profileUrl: null } });
    const busy = (n: number) => ({ atlassianUserInTeams: { edges: Array.from({ length: n }, (_, i) => team(i)) } });
    const teams = await blastRadius(decision([pageSource]), { graph: fakeGraph({ teams: busy(11) }), pageWorkItemsKey: 'k', log: () => {} });
    expect(teams.limits).toEqual(['a page owner may be in more teams than listed']);
    expect(teams).toMatchObject({ incomplete: false, failed: false });
    expect(teams.items.filter((i) => i.relation === "owner's team")).toHaveLength(10);
    // A team lookup that fails is still an outage: incomplete.
    const teamsDown = await blastRadius(decision([pageSource]), { graph: fakeGraph({ teams: new Error('HTTP 403') }), pageWorkItemsKey: 'k', log: () => {} });
    expect(teamsDown).toMatchObject({ incomplete: true, failed: true });
    // The overall 25-item cut dropping only teams (3 owners x 10 teams): not incomplete.
    const manyOwners = { owners: { edges: [user(1), user(2), user(3)] }, contributors: { edges: [] } };
    let next = 0;
    const perOwner = vi.fn<GraphRequest>(async (query) => {
      if (query.includes('customQuery')) return workItems;
      if (query.includes('confluencePageOwners')) return manyOwners;
      return { atlassianUserInTeams: { edges: Array.from({ length: 10 }, () => team(next++)) } };
    });
    const overflow = await blastRadius(decision([pageSource]), { graph: perOwner, pageWorkItemsKey: 'k', log: () => {} });
    expect(overflow.items).toHaveLength(25);
    expect(overflow.items.filter((i) => i.kind === 'jira-issue')).toHaveLength(2);
    expect(overflow).toMatchObject({ incomplete: false, limits: ["only the first 25 linked items are listed; the rest are owners' teams"] });
    // Exactly 10 teams is complete, no warning.
    const tenTeams = await blastRadius(decision([pageSource]), { graph: fakeGraph({ teams: busy(10) }), pageWorkItemsKey: 'k', log: () => {} });
    expect(tenTeams).toMatchObject({ incomplete: false, failed: false });

    const fine = await blastRadius(decision([pageSource]), { graph: fakeGraph(), pageWorkItemsKey: 'k', log: () => {} });
    expect(fine).toMatchObject({ incomplete: false, failed: false });
  });

  it('says what it could not check: linked issues without a query key, items past the cap (R09)', async () => {
    const noKey = await blastRadius(decision([pageSource]), { graph: fakeGraph(), pageWorkItemsKey: '', log: () => {} });
    expect(noKey.limits).toEqual(['linked Jira work items are not checked on this site']);
    const ok = await blastRadius(decision([pageSource]), { graph: fakeGraph(), pageWorkItemsKey: 'k', log: () => {} });
    expect(ok.limits).toBeUndefined();
    // 30 comment sources, each naming a different issue: only 25 fit.
    const many = Array.from({ length: 30 }, (_, i) => ({
      ...pageSource,
      id: `s${i}`,
      ari: `ari:cloud:jira:c1:issue-comment/${i}/1`,
      containerAri: `ari:cloud:jira:c1:issue/${i}`,
      kind: 'jira-comment' as const,
      url: `https://x/browse/L-${i}`,
    }));
    const capped = await blastRadius(decision(many), { graph: fakeGraph(), pageWorkItemsKey: 'k', log: () => {} });
    expect(capped.items).toHaveLength(25);
    expect(capped.limits).toEqual(['only the first 25 linked items are listed']);
    expect(capped.incomplete).toBe(true);
  });

  it('keeps the rest when one lookup fails', async () => {
    const log = vi.fn();
    const graph = fakeGraph({ people: new Error('Unknown type AtlassianUser') });
    const { items, incomplete } = await blastRadius(decision([pageSource]), { graph, pageWorkItemsKey: 'k', log });
    expect(items.map((i) => i.relation)).toEqual(['linked issue', 'linked issue']);
    expect(log).toHaveBeenCalledWith('blast radius: page people failed', expect.any(Error));
    expect(incomplete).toBe(true);
  });

  const unavailable = () =>
    new Error('teamwork graph: Permission checks are temporarily unavailable. Please retry after a short delay.');

  it('retries a lookup when the graph says permission checks are temporarily unavailable', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    let peopleCalls = 0;
    const base = fakeGraph();
    const graph = vi.fn<GraphRequest>(async (query, variables) => {
      if (query.includes('confluencePageOwners') && peopleCalls++ === 0) throw unavailable();
      return base(query, variables);
    });
    const { items, incomplete } = await blastRadius(decision([pageSource]), { graph, pageWorkItemsKey: 'k', log: () => {}, sleep });
    expect(items.map((i) => i.relation)).toEqual(['linked issue', 'linked issue', 'page owner', 'contributor', "owner's team"]);
    expect(peopleCalls).toBe(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(incomplete).toBe(false); // the retry worked, so nothing is missing
  });

  it('gives up after two retries and keeps the other lookups', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    const log = vi.fn();
    const graph = fakeGraph({ people: unavailable() });
    const { items, incomplete } = await blastRadius(decision([pageSource]), { graph, pageWorkItemsKey: 'k', log, sleep });
    expect(items.map((i) => i.relation)).toEqual(['linked issue', 'linked issue']);
    expect(graph.mock.calls.filter(([q]) => q.includes('confluencePageOwners'))).toHaveLength(3);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([500, 2000]);
    expect(log).toHaveBeenLastCalledWith('blast radius: page people failed', expect.any(Error));
    expect(incomplete).toBe(true);
  });

  it('shares one retry budget across all lookups in a call', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    const graph = vi.fn<GraphRequest>(async () => {
      throw unavailable();
    });
    const second = { ...pageSource, id: 'src2', ari: 'ari:cloud:confluence:c1:page/2', containerAri: 'ari:cloud:confluence:c1:page/2' };
    const { items, incomplete } = await blastRadius(decision([pageSource, second]), { graph, pageWorkItemsKey: 'k', log: () => {}, sleep });
    expect(sleep).toHaveBeenCalledTimes(4);
    expect(graph).toHaveBeenCalledTimes(4 + 4); // 4 lookups (2 per page), plus 4 retries
    expect(items).toEqual([]);
    expect(incomplete).toBe(true); // empty because the graph failed, not because nothing is linked
  });

  describe('last good result, for Teamwork Graph outages', () => {
    const memoryCache = () => {
      const saved = new Map<string, GraphCacheEntry>();
      const cache: GraphCache = {
        get: vi.fn(async (key: string) => saved.get(key)),
        set: vi.fn(async (key: string, entry: GraphCacheEntry) => void saved.set(key, entry)),
      };
      return { cache, saved };
    };
    const quiet = { pageWorkItemsKey: 'k', log: () => {}, sleep: async () => {} };
    const down = () => vi.fn<GraphRequest>(async () => { throw unavailable(); });
    const at = (iso: string) => () => new Date(iso);

    it('saves only the linked-issues lookup and says the result is fresh', async () => {
      const { cache, saved } = memoryCache();
      const result = await blastRadius(decision([pageSource]), { ...quiet, graph: fakeGraph(), cache, now: at('2026-12-16T15:26:00.000Z') });
      expect(result.cachedAt).toBeNull();
      // People and teams are never saved: nothing can recheck them for another viewer (Astra re-audit §05).
      expect(saved.size).toBe(1);
      for (const key of saved.keys()) expect(key).toMatch(/^twg:[a-z]+:[0-9a-f]{64}$/);
    });

    it('falls back to the last good result when the graph is down, and says when it is from', async () => {
      const { cache } = memoryCache();
      await blastRadius(decision([pageSource]), { ...quiet, graph: fakeGraph(), cache, now: at('2026-12-16T15:26:00.000Z') });
      const result = await blastRadius(decision([pageSource]), {
        ...quiet, graph: down(), cache, canOpenIssue: async () => true, now: at('2026-12-16T17:11:00.000Z'),
      });
      expect(result.items.map((i) => i.relation)).toEqual(['linked issue', 'linked issue']); // no saved people or teams
      expect(result.cachedAt).toBe('2026-12-16T15:26:00.000Z');
      expect(result.incomplete).toBe(true); // still not checked just now
    });

    it('never reuses a saved result after a denial, only after a temporary failure', async () => {
      const { cache } = memoryCache();
      // Viewer A fills the cache.
      await blastRadius(decision([pageSource]), { ...quiet, graph: fakeGraph(), cache, now: at('2026-12-16T15:26:00.000Z') });
      // Viewer B is refused by the graph; even if Jira would let B open the issues, nothing saved is shown.
      const denied = vi.fn<GraphRequest>(async () => { throw new Error('teamwork graph: HTTP 403'); });
      const canOpenIssue = vi.fn(async () => true);
      const result = await blastRadius(decision([pageSource]), { ...quiet, graph: denied, cache, canOpenIssue, now: at('2026-12-16T17:11:00.000Z') });
      expect(result).toMatchObject({ items: [], incomplete: true, cachedAt: null });
      expect(canOpenIssue).not.toHaveBeenCalled();
    });

    it('shows viewer B no saved people or teams from viewer A, and only the issues B can open', async () => {
      const { cache } = memoryCache();
      await blastRadius(decision([pageSource]), { ...quiet, graph: fakeGraph(), cache, now: at('2026-12-16T15:26:00.000Z') });
      const result = await blastRadius(decision([pageSource]), {
        ...quiet, graph: down(), cache, canOpenIssue: async () => false, now: at('2026-12-16T17:11:00.000Z'),
      });
      expect(result.items).toEqual([]);
      expect(result.incomplete).toBe(true);
    });

    it('ignores a malformed saved result', async () => {
      const bad: unknown[] = [
        { at: '2026-12-16T15:26:00.000Z', items: [{ ari: ISSUE, kind: 'jira-issue', title: 'Missing fields' }] },
        { at: '2026-12-16', items: [] },
        { at: '2026-12-16T15:26:00.000Z' }, // no items
        { at: 'not a date', items: [] },
        { at: '2026-12-20T00:00:00.000Z', items: [] }, // from the future
        { at: '2026-12-16T15:26:00.000Z', items: [{ ari: 'ari:cloud:identity::user/u1', kind: 'user', title: 'Asha', url: null, relation: 'page owner', hops: 1 }] },
        { at: '2026-12-16T15:26:00.000Z', items: 'nope' },
      ];
      for (const entry of bad) {
        const cache: GraphCache = { get: async () => entry as GraphCacheEntry, set: async () => {} };
        const result = await blastRadius(decision([pageSource]), {
          ...quiet, graph: down(), cache, canOpenIssue: async () => true, now: at('2026-12-16T17:11:00.000Z'),
        });
        expect(result).toMatchObject({ items: [], incomplete: true, cachedAt: null });
      }
    });

    it('does not hold the answer open while a save is slow', async () => {
      const cache: GraphCache = { get: async () => undefined, set: () => new Promise<void>(() => {}) }; // never settles
      const result = await blastRadius(decision([pageSource]), { ...quiet, graph: fakeGraph(), cache });
      expect(result.items).toHaveLength(5);
    });

    it('uses saved results only for the lookups that failed', async () => {
      const { cache } = memoryCache();
      await blastRadius(decision([pageSource]), { ...quiet, graph: fakeGraph(), cache, now: at('2026-12-16T15:26:00.000Z') });
      const fewerPeople = { owners: pagePeople.owners, contributors: { edges: [] } };
      const result = await blastRadius(decision([pageSource]), {
        ...quiet, graph: fakeGraph({ items: unavailable(), people: fewerPeople }), cache, canOpenIssue: async () => true, now: at('2026-12-16T17:11:00.000Z'),
      });
      expect(result.items.map((i) => i.title)).toEqual([
        'LUMEN-1 Add an index to the session table', 'LUMEN-2 Nightly job', 'Asha Rao', 'Checkout',
      ]); // fresh people (Ben Ortiz gone) and teams, saved linked issues
      expect(result.cachedAt).toBe('2026-12-16T15:26:00.000Z');
    });

    it('shows a saved Jira work item only if this viewer can open it, and drops it if the check fails', async () => {
      const { cache } = memoryCache();
      await blastRadius(decision([pageSource]), { ...quiet, graph: fakeGraph(), cache, now: at('2026-12-16T15:26:00.000Z') });
      const canOpenIssue = vi.fn(async (ari: string) => {
        if (ari.endsWith('/66402')) throw new Error('jira: HTTP 500');
        return ari.endsWith('/66401');
      });
      const result = await blastRadius(decision([pageSource]), { ...quiet, graph: down(), cache, canOpenIssue, now: at('2026-12-16T17:11:00.000Z') });
      expect(result.items.filter((i) => i.kind === 'jira-issue').map((i) => i.title)).toEqual(['LUMEN-1 Add an index to the session table']);
      expect(canOpenIssue).toHaveBeenCalledTimes(2);
    });

    it('ignores a saved result older than a week', async () => {
      const { cache } = memoryCache();
      await blastRadius(decision([pageSource]), { ...quiet, graph: fakeGraph(), cache, now: at('2026-12-08T10:00:00.000Z') });
      const result = await blastRadius(decision([pageSource]), { ...quiet, graph: down(), cache, canOpenIssue: async () => true, now: at('2026-12-16T17:11:00.000Z') });
      expect(result.items).toEqual([]);
      expect(result.cachedAt).toBeNull();
      expect(result.incomplete).toBe(true);
    });

    it('carries on when the cache itself fails', async () => {
      const cache: GraphCache = { get: async () => { throw new Error('kvs down'); }, set: async () => { throw new Error('kvs down'); } };
      const fresh = await blastRadius(decision([pageSource]), { ...quiet, graph: fakeGraph(), cache });
      expect(fresh.items).toHaveLength(5);
      const failed = await blastRadius(decision([pageSource]), { ...quiet, graph: down(), cache });
      expect(failed).toMatchObject({ items: [], incomplete: true, cachedAt: null });
    });
  });

  it('does not retry errors that are not transient', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    const graph = fakeGraph({ people: new Error('Unknown type AtlassianUser') });
    await blastRadius(decision([pageSource]), { graph, pageWorkItemsKey: 'k', log: () => {}, sleep });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('treats unavailable, rate-limit and 5xx errors as transient', () => {
    expect(isTransientGraphError(unavailable())).toBe(true);
    expect(isTransientGraphError(new Error('teamwork graph: HTTP 503'))).toBe(true);
    expect(isTransientGraphError(new Error('teamwork graph: HTTP 429'))).toBe(true);
    expect(isTransientGraphError(new Error('teamwork graph: HTTP 403'))).toBe(false);
    expect(isTransientGraphError(new Error('Unknown type AtlassianUser'))).toBe(false);
  });

  it('names the issue a Jira-comment decision was made in, with no graph call', async () => {
    const graph = fakeGraph();
    const { items, incomplete } = await blastRadius(
      decision([{ id: 's', decisionId: 'd1', ari: COMMENT, containerAri: ISSUE, kind: 'jira-comment', version: null, url: 'https://x/browse/LUMEN-1?focusedCommentId=84900', title: 'LUMEN-1 Session index' }]),
      { graph, pageWorkItemsKey: 'k' },
    );
    expect(items).toEqual([
      { ari: ISSUE, kind: 'jira-issue', title: 'LUMEN-1 Session index', url: 'https://x/browse/LUMEN-1', relation: 'where it was decided', hops: 1 },
    ]);
    expect(graph).not.toHaveBeenCalled();
    expect(incomplete).toBe(false);
  });

  it('ignores rows that are not work items', () => {
    expect(workItemsFrom({ customQuery: { edges: [{ node: { columns: [{ key: 'x', value: { __typename: 'CypherQueryResultStringObject' } }] } }] } })).toEqual([]);
    expect(workItemsFrom(null)).toEqual([]);
  });
});
