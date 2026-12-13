import { describe, expect, it, vi } from 'vitest';
import { AtRiskItem as AtRiskItemSchema, type Decision } from '../packages/schema';
import { blastRadius, workItemsFrom, type GraphRequest } from '../src/graph/blast';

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
    const items = await blastRadius(decision([pageSource]), { graph, pageWorkItemsKey: 'key-1', log: () => {} });
    expect(items.map((i) => [i.title, i.relation, i.hops])).toEqual([
      ['LUMEN-1 Add an index to the session table', 'linked issue', 1],
      ['LUMEN-2 Nightly job', 'linked issue', 1],
      ['Asha Rao', 'page owner', 1],
      ['Ben Ortiz', 'contributor', 1],
      ['Checkout', "owner's team", 2],
    ]);
    items.forEach((i) => AtRiskItemSchema.parse(i));
    expect(graph.mock.calls[0][1]).toEqual({ queryKey: 'key-1', queryParams: { id: PAGE } });
  });

  it('skips linked issues until the persisted query key is set', async () => {
    const graph = fakeGraph();
    const items = await blastRadius(decision([pageSource]), { graph, pageWorkItemsKey: '', log: () => {} });
    expect(items.some((i) => i.kind === 'jira-issue')).toBe(false);
    expect(graph.mock.calls.some(([q]) => q.includes('customQuery'))).toBe(false);
  });

  it('keeps the rest when one lookup fails', async () => {
    const log = vi.fn();
    const graph = fakeGraph({ people: new Error('Unknown type AtlassianUser') });
    const items = await blastRadius(decision([pageSource]), { graph, pageWorkItemsKey: 'k', log });
    expect(items.map((i) => i.relation)).toEqual(['linked issue', 'linked issue']);
    expect(log).toHaveBeenCalledWith('blast radius: page people failed', expect.any(Error));
  });

  it('names the issue a Jira-comment decision was made in, with no graph call', async () => {
    const graph = fakeGraph();
    const items = await blastRadius(
      decision([{ id: 's', decisionId: 'd1', ari: COMMENT, containerAri: ISSUE, kind: 'jira-comment', version: null, url: 'https://x/browse/LUMEN-1?focusedCommentId=84900', title: 'LUMEN-1 Session index' }]),
      { graph, pageWorkItemsKey: 'k' },
    );
    expect(items).toEqual([
      { ari: ISSUE, kind: 'jira-issue', title: 'LUMEN-1 Session index', url: 'https://x/browse/LUMEN-1', relation: 'where it was decided', hops: 1 },
    ]);
    expect(graph).not.toHaveBeenCalled();
  });

  it('ignores rows that are not work items', () => {
    expect(workItemsFrom({ customQuery: { edges: [{ node: { columns: [{ key: 'x', value: { __typename: 'CypherQueryResultStringObject' } }] } }] } })).toEqual([]);
    expect(workItemsFrom(null)).toEqual([]);
  });
});
