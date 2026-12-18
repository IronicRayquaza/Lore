import { describe, expect, it } from 'vitest';
import { Decision, Edge, Subject } from '../packages/schema';
import demoSite from '../src/agent/mock/demo-site.json';
import { createSeedLedger } from '../src/agent/mock/seed-ledger';
import { badgeFor, longDate, ownerOf } from '../src/ui/format';
import { badgeProperties, bylineProperties, getPageDecisions, pageAriOf, resolver } from '../src/ui/handlers';

const items = demoSite.items as Record<string, { type: string; id: string }>;
const onPage = (id: string, type = 'page', cloudId = demoSite.cloudId) => ({
  cloudId,
  extension: { type: 'confluence:contentBylineItem', content: { id, type } },
});
const seeded = (item: string) => onPage(items[item]!.id);

describe('seed ledger', () => {
  const ledger = createSeedLedger();

  it('matches contract-v1 and the seeded story', () => {
    ledger.subjects.forEach((s) => Subject.parse(s));
    ledger.decisions.forEach((d) => Decision.parse(d));
    ledger.edges.forEach((e) => Edge.parse(e));
    expect(ledger.decisions).toHaveLength(30);
    expect(ledger.edges.filter((e) => e.type === 'SUPERSEDES')).toHaveLength(6);
    expect(ledger.edges.filter((e) => e.type === 'CONTRADICTS')).toHaveLength(2);
    expect(ledger.decisions.filter((d) => d.validTo !== null)).toHaveLength(6);
  });

  it('lists the issues linked from the stale ADR as at risk', () => {
    expect(ledger.atRisk['session-postgres']?.map((i) => i.title.split(' ')[0])).toEqual(['LUMEN-1', 'LUMEN-2']);
  });
});

describe('badge', () => {
  // Every seeded page, so a change to the story shows up here.
  it.each([
    ['session-postgres', 'Decision: Superseded'],
    ['rpc-rest', 'Decision: Superseded'],
    ['payments-stripe', 'Decision: Superseded'],
    ['search-postgres', 'Decision: Superseded'],
    ['release-weekly', 'Decision: Superseded'],
    ['images-disk', 'Decision: Superseded'],
    ['rate-100', 'Decision: Contested'],
    ['orders-7-years', 'Decision: Contested'],
    ['frontend-react', 'Decision: Current'],
    ['rpc-grpc', 'Decision: Current'],
    ['money-cents-again', 'Decision: Current'],
    ['release-holiday', 'Decision: Current'],
    ['browsers', 'Decision: Current'],
    ['noise-status', 'No decisions'],
  ])('%s shows "%s"', async (item, title) => {
    expect(await bylineProperties(seeded(item))).toMatchObject({ title });
    // Forge passes its context as a second argument; it must not replace the loader.
    expect(await (bylineProperties as (...a: unknown[]) => Promise<unknown>)(seeded(item), { installContext: 'x' })).toMatchObject({ title });
  });

  // Re-audit R05: a page Lore couldn't check at its latest version says so,
  // unless it already warns about a replaced or disputed decision.
  it('says when Lore hasn\'t checked the latest version of the page', async () => {
    const unverified = async (aris: string[]) =>
      new Map(aris.map((ari) => [ari, { version: 9, outcome: 'unverified' as const, checkedVersion: 8 }]));
    expect(await badgeProperties(seeded('frontend-react'), unverified)).toMatchObject({
      title: 'Decision: Not checked yet',
    });
    expect(await badgeProperties(seeded('noise-status'), unverified)).toMatchObject({ title: 'Decision: Not checked yet' });
    expect(await badgeProperties(seeded('session-postgres'), unverified)).toMatchObject({ title: 'Decision: Superseded' });
    expect(await badgeProperties(seeded('rate-100'), unverified)).toMatchObject({ title: 'Decision: Contested' });
    expect((await getPageDecisions(seeded('frontend-react'), unverified)).unverified).toBe(true);
    expect((await getPageDecisions(seeded('frontend-react'))).unverified).toBe(false);
  });

  it('covers every seeded page', () => {
    expect(Object.values(items).filter((i) => i.type === 'page')).toHaveLength(14);
  });

  it('shows no decisions off the demo site, on blog posts and without a page', async () => {
    const id = items['session-postgres']!.id;
    for (const payload of [onPage(id, 'page', 'other-site'), onPage(id, 'blogpost'), {}]) {
      expect(await bylineProperties(payload)).toMatchObject({ title: 'No decisions' });
    }
  });

  it('falls back to the manifest title when the lookup fails', async () => {
    expect(await bylineProperties(onPage('x'.repeat(300)))).toEqual({});
  });

  it('warns about the most urgent state on the page', () => {
    expect(badgeFor(['current', 'superseded', 'contested']).title).toBe('Decision: Superseded');
    expect(badgeFor(['current', 'pending-review']).title).toBe('Decision: In review');
    expect(badgeFor(['rejected', 'current']).title).toBe('Decision: Current');
    expect(badgeFor(['rejected']).title).toBe('Decision: Rejected');
  });

  it('uses inline icons, which need no extra permission', () => {
    expect(badgeFor(['current']).icon).toMatch(/^data:image\/svg\+xml;base64,/);
  });
});

describe('popover', () => {
  it('shows what replaced the decision, who owns it and where it was made', async () => {
    const { items: shown, sample } = await getPageDecisions(seeded('session-postgres'));
    expect(sample).toBe(true);
    expect(shown).toHaveLength(1);
    const { state, decision, supersededBy, replacedAgain } = shown[0]!;
    expect([state, decision.choice, supersededBy?.choice, replacedAgain]).toEqual([
      'superseded',
      'Postgres',
      'Redis',
      false,
    ]);
    expect(supersededBy?.sources[0]?.url).toContain('/browse/LUMEN-3?focusedCommentId=');
    expect(ownerOf(supersededBy!)).toEqual({ name: 'Ben Ortiz' });
    expect(longDate(supersededBy!.validFrom)).toBe('20 November 2026');
  });

  it('shows the other side of a contradiction', async () => {
    const { items: shown } = await getPageDecisions(seeded('rate-100'));
    expect(shown[0]?.rivals.map((d) => d.choice)).toEqual(['600 requests per minute per customer']);
  });

  it('takes the page from the Forge context, not the payload', async () => {
    const call = (payload: unknown, context: unknown) =>
      (resolver as unknown as (p: unknown, c: unknown) => Promise<{ items: unknown[] }>)(
        { call: { functionKey: 'getPageDecisions', payload }, context },
        {},
      );
    expect((await call({}, seeded('session-postgres'))).items).toHaveLength(1);
    expect((await call(seeded('session-postgres'), seeded('noise-status'))).items).toHaveLength(0);
  });
});

describe('helpers', () => {
  it('builds the page ARI from numeric and text ids', () => {
    const want = 'ari:cloud:confluence:c1:page/12';
    expect(pageAriOf({ cloudId: 'c1', extension: { content: { id: 12, type: 'page' } } })).toBe(want);
    expect(pageAriOf({ cloudId: 'c1', extension: { content: { id: '12', type: 'page' } } })).toBe(want);
  });

  it('prefers the account, then the name in the source', () => {
    expect(ownerOf({ ownerAri: 'ari:cloud:identity::user/712020:abc-1' })).toEqual({ accountId: '712020:abc-1' });
    expect(ownerOf({ ownerAri: null, ownerName: 'Asha Rao' })).toEqual({ name: 'Asha Rao' });
    expect(ownerOf({ ownerAri: null })).toBeNull();
  });
});
