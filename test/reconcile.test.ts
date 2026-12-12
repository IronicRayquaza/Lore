import { describe, expect, it, vi } from 'vitest';
import { BudgetRefusedError } from '../src/extract/budget';
import { LedgerRepo, type NewDecision } from '../src/ledger/repo';
import { fakeBudget } from './helpers/fake-budget';
import { pairKey, reconcileSubject } from '../src/resolve/reconcile';
import type { Classify, Relation } from '../src/resolve/supersede';
import { createSqliteExecutor } from './helpers/sqlite-executor';

const PAGE = 'ari:cloud:confluence:c1:page/1';

function setup(enabled = true) {
  let clock = Date.parse('2026-12-12T00:00:00Z');
  const repo = new LedgerRepo({ db: createSqliteExecutor(), now: () => (clock += 1000) });
  const budget = fakeBudget(enabled ? undefined : 'llm-disabled');
  const spent = budget.spent;
  const add = (subjectId: string, choice: string, date: string, extra: Partial<NewDecision> = {}) =>
    repo.insertDecision({
      subjectId,
      choice,
      rationale: '',
      quote: `We use ${choice}.`,
      ownerAri: null,
      confidence: 0.9,
      status: 'confirmed',
      validFrom: `${date}T00:00:00.000Z`,
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/p/1', title: 'p' },
      ...extra,
    });
  return { repo, budget, spent, add };
}

/** A classifier that labels by choice name: { 'Redis>Postgres': 'SUPERSEDES' }. */
function scripted(table: Record<string, Relation>) {
  return vi.fn<Classify>(async (_subject, incoming, existing) => ({
    labels: existing.map((e) => ({
      existingId: e.id,
      relation: table[`${incoming.choice}>${e.choice}`] ?? 'UNRELATED',
      confidence: 0.9,
    })),
    tokens: 100,
  }));
}

describe('reconcileSubject', () => {
  it('labels a chain oldest first: weekly -> on merge (supersedes) -> holiday freeze (refines)', async () => {
    const { repo, budget, spent, add } = setup();
    const s = await repo.createSubject('release schedule');
    // Stored out of order, as parallel jobs do.
    await add(s.id, 'No releases 18 Dec to 2 Jan', '2026-12-10');
    await add(s.id, 'After every merge', '2026-11-25');
    await add(s.id, 'Weekly on Thursdays', '2026-09-28');
    const classify = scripted({
      'After every merge>Weekly on Thursdays': 'SUPERSEDES',
      'No releases 18 Dec to 2 Jan>After every merge': 'REFINES',
    });

    const result = await reconcileSubject(s.id, { repo, classify, budget });
    expect(result).toMatchObject({ calls: 2, tokens: 200 });
    // A scripted classifier bypasses the gate, so nothing is settled here.
    expect(spent).toEqual([]);
    expect(classify.mock.calls.map(([, incoming, existing]) => [incoming.choice, existing.map((e) => e.choice)])).toEqual([
      ['After every merge', ['Weekly on Thursdays']],
      ['No releases 18 Dec to 2 Jan', ['After every merge']],
    ]);
    const { decisions, edges } = await repo.timeline(s.id);
    expect(edges.map((e) => e.type).sort()).toEqual(['REFINES', 'SUPERSEDES']);
    expect(decisions.find((d) => d.choice === 'Weekly on Thursdays')?.validTo).toBe('2026-11-25T00:00:00.000Z');
  });

  it('never pays twice for the same pair, even when it was UNRELATED', async () => {
    const { repo, budget, add } = setup();
    const s = await repo.createSubject('session storage');
    const a = await add(s.id, 'Redis', '2026-11-20');
    const b = await add(s.id, '30 minute expiry', '2026-12-01');
    const classify = scripted({});
    await reconcileSubject(s.id, { repo, classify, budget });
    await reconcileSubject(s.id, { repo, classify, budget });
    expect(classify).toHaveBeenCalledOnce();
    expect(await repo.jobState(pairKey(b.id, a.id), 0)).toBe('done');
  });

  it('treats pairs that already have an edge as labelled', async () => {
    const { repo, budget, add } = setup();
    const s = await repo.createSubject('payment provider');
    const a = await add(s.id, 'Adyen', '2026-11-01');
    const b = await add(s.id, 'Adyen again', '2026-12-05');
    await repo.addEdge({ fromId: b.id, toId: a.id, type: 'REAFFIRMS', classifiedBy: 'llm', confidence: 0.9 });
    const classify = scripted({});
    expect(await reconcileSubject(s.id, { repo, classify, budget })).toMatchObject({ calls: 0 });
  });

  it('merges a duplicate subject made by a parallel job into the oldest one', async () => {
    const { repo, budget, add } = setup();
    const first = await repo.createSubject('session storage');
    const dup = await repo.createSubject('Session stores');
    await add(first.id, 'Postgres', '2026-09-14');
    await add(dup.id, 'Redis', '2026-11-20');
    const classify = scripted({ 'Redis>Postgres': 'SUPERSEDES' });

    const result = await reconcileSubject(dup.id, { repo, classify, budget });
    expect(result).toMatchObject({ subjectId: first.id, merged: [dup.id], calls: 1 });
    expect(await repo.getSubject(dup.id)).toBeNull();
    expect((await repo.findSubjectByAlias('session stores'))?.id).toBe(first.id);
    expect((await repo.current(first.id)).map((d) => d.choice)).toEqual(['Redis']);
  });

  it('makes no call while the LLM is off', async () => {
    const { repo, budget, add } = setup(false);
    const s = await repo.createSubject('log format');
    await add(s.id, 'JSON', '2026-10-01');
    await add(s.id, 'JSON again', '2026-11-01');
    const classify = scripted({});
    expect(await reconcileSubject(s.id, { repo, classify, budget })).toMatchObject({ calls: 0, stopped: 'llm-disabled' });
    expect(classify).not.toHaveBeenCalled();
  });

  it('stops cleanly when the strict cap refuses a call mid-run', async () => {
    const { repo, budget, add } = setup();
    const s = await repo.createSubject('log format');
    await add(s.id, 'JSON', '2026-10-01');
    await add(s.id, 'JSON again', '2026-11-01');
    const classify = vi.fn<Classify>(async () => {
      throw new BudgetRefusedError('daily-cap-reached');
    });
    expect(await reconcileSubject(s.id, { repo, classify, budget })).toMatchObject({ calls: 0, stopped: 'daily-cap-reached' });
    // Nothing was marked compared, so it is retried once the cap resets.
    expect(await reconcileSubject(s.id, { repo, classify, budget })).toMatchObject({ stopped: 'daily-cap-reached' });
    expect(classify).toHaveBeenCalledTimes(2);
  });

  it('lists subjects that have something to compare', async () => {
    const { repo, add } = setup();
    const one = await repo.createSubject('frontend framework');
    const two = await repo.createSubject('log format');
    await add(one.id, 'React', '2026-09-21');
    await add(two.id, 'JSON', '2026-10-01');
    await add(two.id, 'JSON again', '2026-11-01');
    expect(await repo.subjectsWithSeveralCurrent()).toEqual([two.id]);
  });
});
