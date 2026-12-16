import { describe, expect, it, vi } from 'vitest';
import { AtRiskItem as AtRiskItemSchema, type Decision } from '../packages/schema';
import { blastRadius, isTransientGraphError, workItemsFrom, type GraphRequest } from '../src/graph/blast';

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
    expect(incomplete).toBe(false); // a skipped lookup isn't a failed one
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
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([300, 900]);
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
