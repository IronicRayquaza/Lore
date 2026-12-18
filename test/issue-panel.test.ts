import { afterEach, describe, expect, it, vi } from 'vitest';
import demoSite from '../src/agent/mock/demo-site.json';
import { getIssueDecisions } from '../src/ui/handlers';
import { pageIdsFrom } from '../src/ui/linked-pages';

const requestJira = vi.hoisted(() => vi.fn());
vi.mock('@forge/api', () => ({
  default: { asUser: () => ({ requestJira }) },
  route: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw({ raw: parts }, ...values),
}));

const issues = demoSite.issues as Record<string, { id: string; key: string }>;
const items = demoSite.items as Record<string, { id: string }>;

/** Shaped like a real reply from one-atlas-ingp. */
const mention = (pageId: string, site = demoSite.site) => ({
  globalId: `appId=ee2e4b2f-306e-381a-b77c-e7cbbc66703a&pageId=${pageId}`,
  relationship: 'mentioned in',
  application: { type: 'com.atlassian.confluence', name: 'Confluence' },
  object: { url: `${site}/wiki/pages/viewpage.action?pageId=${pageId}`, title: 'A page' },
});
const linkedFrom = (...ids: string[]) =>
  requestJira.mockResolvedValue({ ok: true, json: async () => ids.map((i) => mention(items[i]!.id)) });
const onIssue = (id: string) => ({
  cloudId: demoSite.cloudId,
  siteUrl: demoSite.site,
  extension: { type: 'jira:issuePanel', issue: { id: issues[id]!.id, key: issues[id]!.key } },
});
const brief = (shown: { state: string; decision: { choice: string } }[]) =>
  shown.map((d) => `${d.state}: ${d.decision.choice}`);

afterEach(() => vi.resetAllMocks());

describe('issue panel', () => {
  it('warns that the work relies on a superseded decision', async () => {
    linkedFrom('session-postgres');
    const result = await getIssueDecisions(onIssue('session-index'));
    expect(requestJira.mock.calls[0]?.[0]).toBe(`/rest/api/3/issue/${issues['session-index']!.id}/remotelink`);
    expect(brief(result.reliesOn)).toEqual(['superseded: Postgres']);
    expect(result.reliesOn[0]?.supersededBy?.choice).toBe('Redis');
    expect(result).toMatchObject({ madeHere: [], linksChecked: true, sample: true });
  });

  // Re-audit R05: a linked page Lore couldn't check at its latest version is counted.
  it('counts linked pages whose latest version Lore couldn\'t check', async () => {
    linkedFrom('rpc-grpc', 'rpc-rest');
    expect((await getIssueDecisions(onIssue('pricing-client'))).uncheckedPages).toBe(0);
    linkedFrom('rpc-grpc', 'rpc-rest');
    const oneUnverified = async (aris: string[]) =>
      new Map([[aris[0]!, { version: 3, outcome: 'unverified' as const, checkedVersion: 2 }]]);
    expect((await getIssueDecisions(onIssue('pricing-client'), oneUnverified)).uncheckedPages).toBe(1);
  });

  it('puts stale decisions first when several pages mention the issue', async () => {
    linkedFrom('rpc-grpc', 'rpc-rest');
    const { reliesOn } = await getIssueDecisions(onIssue('pricing-client'));
    expect(brief(reliesOn)).toEqual(['superseded: REST with JSON', 'current: gRPC']);
  });

  it('shows decisions made in the issue itself', async () => {
    linkedFrom();
    const { reliesOn, madeHere } = await getIssueDecisions(onIssue('checkout-latency'));
    expect(reliesOn).toEqual([]);
    expect(brief(madeHere)).toContain('current: Redis');
  });

  it.each([
    ['an error status', () => requestJira.mockResolvedValue({ ok: false, status: 403 })],
    ['a thrown error', () => requestJira.mockRejectedValue(new Error('network'))],
  ])('says so when linked pages fail with %s', async (_, fail) => {
    fail();
    const result = await getIssueDecisions(onIssue('checkout-latency'));
    expect(result.linksChecked).toBe(false);
    expect(result.madeHere.length).toBeGreaterThan(0);
  });

  it('fails without an issue instead of showing an empty panel', async () => {
    await expect(getIssueDecisions({ cloudId: 'c' })).rejects.toThrow('no issue');
  });
});

describe('pageIdsFrom', () => {
  it('keeps each Confluence page on this site once', () => {
    const links = [
      mention('12'),
      mention('12'),
      mention('13', 'https://other.atlassian.net'),
      mention('../1'),
      { globalId: 'appId=x&pageId=14', application: { type: 'com.example' }, object: { url: demoSite.site } },
      {},
    ];
    expect(pageIdsFrom(links, `${demoSite.site}/`)).toEqual(['12']);
    expect(pageIdsFrom(links)).toEqual(['12', '13']);
  });
});
