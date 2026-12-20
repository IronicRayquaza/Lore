import { describe, expect, it } from 'vitest';
import { createMockActions, MOCK_IDS as ID, pageAri } from '../src/agent/mock';
import { MOCK_LEDGER, type MockLedger } from '../src/agent/mock/fixtures';
import { getSubjectTimeline } from '../src/ui/decision-map';
import { sentence } from '../src/ui/format';
import { getReviewQueue, review, stalePagesOf, updatePage } from '../src/ui/review';

/** The mock ledger, with an unsure replacement: 30-day logs may replace an older page. */
function withUnsureReplacement(): MockLedger {
  const ledger = structuredClone(MOCK_LEDGER);
  const logs = ledger.decisions.find((d) => d.id === ID.logs30Days)!;
  ledger.decisions.push({
    ...structuredClone(logs),
    id: 'dec-logs-90d',
    choice: 'Keep application logs for 90 days',
    status: 'confirmed',
    validFrom: '2026-10-01T09:00:00.000Z',
    createdAt: '2026-10-01T09:00:00.000Z',
    sources: [
      {
        ...logs.sources[0]!,
        id: 'src-logs-90d',
        decisionId: 'dec-logs-90d',
        kind: 'confluence-page',
        ari: pageAri(1007),
        containerAri: pageAri(1007),
        title: 'Logging guide',
      },
    ],
  });
  ledger.edges.push({ ...ledger.edges[0]!, id: 'edge-logs', fromId: ID.logs30Days, toId: 'dec-logs-90d', confidence: 0.6 });
  return ledger;
}

describe('review queue', () => {
  it('lists what waits, with both sides of a contradiction', async () => {
    const { entries } = await getReviewQueue(createMockActions());
    expect(entries.map((e) => [e.decision.id, e.conflictsWith?.id])).toEqual([
      [ID.rateLimit600, ID.rateLimit100],
      [ID.logs30Days, undefined],
    ]);
  });

  it('shows a contradiction once when both sides wait', async () => {
    const ledger = structuredClone(MOCK_LEDGER);
    ledger.decisions.find((d) => d.id === ID.rateLimit100)!.status = 'proposed';
    const { entries } = await getReviewQueue(createMockActions({ ledger }));
    expect(entries.filter((e) => e.conflictsWith)).toHaveLength(1);
  });

  it('says what confirming would replace', async () => {
    const { entries } = await getReviewQueue(createMockActions({ ledger: withUnsureReplacement() }));
    expect(entries.find((e) => e.decision.id === ID.logs30Days)?.replaces.map((d) => d.id)).toEqual(['dec-logs-90d']);
  });
});

describe('review', () => {
  it('keeping the newer side replaces the older and finds its stale page', async () => {
    const layer = createMockActions();
    const outcome = await review(ID.rateLimit600, 'confirm', layer);
    expect(outcome).toMatchObject({
      decision: { id: ID.rateLimit600, status: 'confirmed' },
      dropped: [{ decision: { id: ID.rateLimit100 }, stalePages: [{ ari: pageAri(1004) }] }],
    });
    expect((await getReviewQueue(layer)).entries.map((e) => e.decision.id)).toEqual([ID.logs30Days]);
  });

  it('keeping the older side rejects the newer; a Jira comment is not a stale page', async () => {
    const outcome = await review(ID.rateLimit100, 'confirm', createMockActions());
    expect(outcome?.dropped).toMatchObject([{ decision: { id: ID.rateLimit600, status: 'rejected' }, stalePages: [] }]);
  });

  it('confirming an unsure replacement completes it', async () => {
    const outcome = await review(ID.logs30Days, 'confirm', createMockActions({ ledger: withUnsureReplacement() }));
    expect(outcome?.dropped).toMatchObject([{ decision: { id: 'dec-logs-90d' }, stalePages: [{ title: 'Logging guide' }] }]);
  });

  it('rejecting drops nothing else', async () => {
    const outcome = await review(ID.logs30Days, 'reject', createMockActions({ ledger: withUnsureReplacement() }));
    expect(outcome).toMatchObject({ decision: { status: 'rejected' }, dropped: [] });
  });

  it('refuses a decision that is not waiting', async () => {
    const layer = createMockActions();
    expect(await review(ID.redisSessions, 'reject', layer)).toBeNull();
    expect(await review(ID.logs30Days, 'confirm', layer)).not.toBeNull();
    expect(await review(ID.logs30Days, 'reject', layer)).toBeNull();
  });
});

describe('page update', () => {
  it('offers a single draft for a page with multiple superseded citations', () => {
    const history = structuredClone(MOCK_LEDGER);
    const pg = history.decisions.find((d) => d.id === ID.postgresSessions)!;
    pg.sources.push({ ...pg.sources[0], version: 2 });
    expect(stalePagesOf(pg, history)).toHaveLength(1);
  });

  it('does not offer a correction for a rejected proposal', async () => {
    const ledger = structuredClone(MOCK_LEDGER);
    const proposal = ledger.decisions.find((d) => d.id === ID.rateLimit600)!;
    proposal.sources = ledger.decisions.find((d) => d.id === ID.postgresSessions)!.sources;
    const result = await review(ID.rateLimit100, 'confirm', createMockActions({ ledger }));
    expect(result?.dropped[0]?.stalePages).toEqual([]);
  });

  const stale = { subject: 'session storage', decisionId: ID.postgresSessions, pageAri: pageAri(1001) };

  it('drafts from the decision that stands, and posts only when asked', async () => {
    const layer = createMockActions();
    const draft = await updatePage({ ...stale, post: false }, layer, false);
    expect(draft).toMatchObject({ posted: false, commentUrl: null });
    expect(draft?.draft).toContain('Redis for session storage');
    expect(await updatePage({ ...stale, post: true }, layer, false)).toMatchObject({ posted: false });
    expect(await updatePage({ ...stale, post: true, previewId: draft?.previewId }, layer, false)).toMatchObject({ posted: true });
  });

  it('never claims to post sample data', async () => {
    expect(await updatePage({ ...stale, post: true }, createMockActions(), true)).toMatchObject({
      posted: false,
      commentUrl: null,
    });
  });

  it('refuses other pages and decisions that still stand', async () => {
    const layer = createMockActions();
    expect(await updatePage({ ...stale, pageAri: pageAri(1002), post: true }, layer, false)).toBeNull();
    expect(await updatePage({ ...stale, decisionId: ID.redisSessions, post: true }, layer, false)).toBeNull();
  });

  it('marks the stale page in the timeline', async () => {
    const timeline = await getSubjectTimeline('session storage');
    expect(timeline?.items.map((i) => [i.state, i.stalePages.length])).toEqual(
      expect.arrayContaining([['superseded', 1], ['current', 0]]),
    );
  });
});

describe('sentence', () => {
  it.each([
    ['public api rate limit', 'Public API rate limit'],
    ['main Postgres database', 'Main Postgres database'],
    ['gRPC', 'gRPC'],
    ['gRPC between services', 'gRPC between services'],
    ['Redis', 'Redis'],
    ['30 minutes', '30 minutes'],
    ['single-page app', 'Single-page app'],
  ])('shows %s as %s', (text, shown) => expect(sentence(text)).toBe(shown));
});

describe('stale pages (Astra R05)', () => {
  it('leaves out a page that was corrected to a newer decision', async () => {
    const { stalePagesOf } = await import('../src/ui/review');
    const ledger = structuredClone(MOCK_LEDGER);
    const old = ledger.decisions.find((d) => d.id === ID.postgresSessions)!;
    const page = old.sources.find((s) => s.kind === 'confluence-page')!;
    const history = { decisions: ledger.decisions, edges: ledger.edges };
    expect(stalePagesOf(old, history).map((p) => p.ari)).toContain(page.ari);

    const fix = {
      ...structuredClone(old),
      id: 'dec-page-fixed',
      choice: 'Use Redis for session storage',
      validTo: null,
      status: 'confirmed' as const,
      validFrom: '2026-12-01T09:00:00.000Z',
      createdAt: '2026-12-01T09:00:00.000Z',
      sources: [{ ...page, id: 'src-page-fixed', decisionId: 'dec-page-fixed', version: (page.version ?? 1) + 1 }],
    };
    const corrected = { decisions: [...ledger.decisions, fix], edges: ledger.edges };
    expect(stalePagesOf(old, corrected).map((p) => p.ari)).not.toContain(page.ari);
  });

  // Re-audit R05: the page's latest read version decides, through pageStates.
  it('follows the latest version Lore read of the page', async () => {
    const { stalePagesOf } = await import('../src/ui/review');
    const ledger = structuredClone(MOCK_LEDGER);
    const old = ledger.decisions.find((d) => d.id === ID.postgresSessions)!;
    const page = old.sources.find((s) => s.kind === 'confluence-page')!;
    const v = page.version ?? 1;
    const history = { decisions: ledger.decisions, edges: ledger.edges };
    const stale = (outcome: 'stated' | 'empty' | 'unverified', version: number, checkedVersion: number | null) =>
      stalePagesOf(old, history, new Map([[page.ari, { version, outcome, checkedVersion }]])).map((p) => p.ari);

    // The version that stated the old choice is still the latest checked one.
    expect(stale('stated', v, v)).toContain(page.ari);
    // A newer version Lore couldn't read or check: no draft for it.
    expect(stale('unverified', v + 1, v)).toEqual([]);
    // A newer version that was checked and states nothing clears the old evidence.
    expect(stale('empty', v + 1, v + 1)).toEqual([]);
  });

  it('offers no draft for a page whose latest version is unverified', async () => {
    const layer = createMockActions();
    const old = MOCK_LEDGER.decisions.find((d) => d.id === ID.postgresSessions)!;
    const page = old.sources.find((s) => s.kind === 'confluence-page')!;
    const input = { subject: 'session storage', decisionId: old.id, pageAri: page.ari, post: false };
    const unverified = async () =>
      new Map([[page.ari, { version: (page.version ?? 1) + 1, outcome: 'unverified' as const, checkedVersion: page.version ?? 1 }]]);
    expect(await updatePage(input, layer, true, unverified)).toBeNull();
    expect(await updatePage(input, layer, true, async () => new Map())).not.toBeNull();


    // The Map's timeline (sample data) loads the revisions once and follows them.
    const plain = (await getSubjectTimeline('session storage'))!.items;
    const offered = plain.flatMap((i) => i.stalePages.map((p) => p.ari));
    expect(offered.length).toBeGreaterThan(0);
    const allUnverified = async (aris: string[]) =>
      new Map(aris.map((ari) => [ari, { version: 99, outcome: 'unverified' as const, checkedVersion: 1 }]));
    const items = (await getSubjectTimeline('session storage', allUnverified))!.items;
    expect(items.flatMap((i) => i.stalePages)).toEqual([]);
  });
});
