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

  it('retries only a pair the answer left out, a bounded number of times (R07)', async () => {
    const { repo, budget, add } = setup();
    const s = await repo.createSubject('session storage');
    const postgres = await add(s.id, 'Postgres', '2026-09-14');
    const mysql = await add(s.id, 'MySQL', '2026-10-01', { status: 'proposed' });
    const redis = await add(s.id, 'Redis', '2026-11-20');
    // MySQL > Postgres is labelled; Redis's answer covers Postgres but leaves MySQL out.
    const answers: Record<string, { existingId: string; relation: Relation; confidence: number }[]> = {
      MySQL: [{ existingId: postgres.id, relation: 'UNRELATED', confidence: 0.9 }],
      Redis: [{ existingId: postgres.id, relation: 'UNRELATED', confidence: 0.9 }],
    };
    const classify = vi.fn<Classify>(async (_s, incoming) => ({ labels: answers[incoming.choice] ?? [], tokens: 100 }));

    const first = await reconcileSubject(s.id, { repo, classify, budget });
    // One call per decision, and no second try in the same run.
    expect(first.calls).toBe(2);
    expect(await repo.jobState(pairKey(redis.id, postgres.id), 0)).toBe('done');
    expect(await repo.jobState(pairKey(redis.id, mysql.id), 0)).toBeNull();

    // The next run asks again about the missing pair only.
    await reconcileSubject(s.id, { repo, classify, budget });
    expect(classify.mock.calls.at(-1)?.[2].map((d) => d.choice)).toEqual(['MySQL']);

    // A later good answer repairs it, without a duplicate edge or another call.
    answers.Redis = [{ existingId: mysql.id, relation: 'CONTRADICTS', confidence: 0.9 }];
    await reconcileSubject(s.id, { repo, classify, budget });
    const calls = classify.mock.calls.length;
    await reconcileSubject(s.id, { repo, classify, budget });
    expect(classify.mock.calls.length).toBe(calls);
    expect((await repo.timeline(s.id)).edges.map((e) => e.type)).toEqual(['CONTRADICTS']);
  });

  it('gives up on a pair that is never labelled after three tries, so it stops costing money (R07)', async () => {
    const { repo, budget, add } = setup();
    const s = await repo.createSubject('session storage');
    const a = await add(s.id, 'Postgres', '2026-09-14');
    const b = await add(s.id, 'Redis', '2026-11-20');
    const classify = vi.fn<Classify>(async () => ({ labels: [], tokens: 100 })); // unreadable every time
    for (let run = 0; run < 5; run++) await reconcileSubject(s.id, { repo, classify, budget });
    expect(classify).toHaveBeenCalledTimes(3);
    expect(await repo.jobState(pairKey(b.id, a.id), 0)).toBe('done');
  });

  it('counts a classifier that throws as a miss, so it also gives up after three tries (R07 re-audit)', async () => {
    const { repo, budget, add } = setup();
    const s = await repo.createSubject('session storage');
    const a = await add(s.id, 'Postgres', '2026-09-14');
    const b = await add(s.id, 'Redis', '2026-11-20');
    const classify = vi.fn<Classify>(async () => {
      throw Object.assign(new Error('provider 500'), { tokens: 40 });
    });
    for (let run = 0; run < 5; run++) {
      const out = await reconcileSubject(s.id, { repo, classify, budget });
      if (run < 3) expect(out.stopped).toMatch(/classify failed/);
    }
    expect(classify).toHaveBeenCalledTimes(3);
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
    expect(await repo.subjectsToReconcile()).toEqual([two.id]);
  });

  describe('every subject gets a turn (Astra R08)', () => {
    /** 25 subjects whose pairs were all compared (refinements and disagreements stay current), then one fresh one. */
    async function crowded() {
      const ctx = setup();
      const { repo, add } = ctx;
      const settled: string[] = [];
      for (let i = 0; i < 25; i++) {
        // "a…" ids sort before the fresh subject's, as in the audit's fixture.
        const s = await repo.createSubject(`topic ${String(i).padStart(2, '0')}`);
        const x = await add(s.id, `choice ${i}a`, '2026-10-01');
        const y = await add(s.id, `choice ${i}b`, '2026-11-01');
        if (i % 2) await repo.addEdge({ fromId: y.id, toId: x.id, type: 'REFINES', classifiedBy: 'llm', confidence: 0.9 });
        else await repo.addEdge({ fromId: y.id, toId: x.id, type: 'CONTRADICTS', classifiedBy: 'llm', confidence: 0.9 });
        settled.push(s.id);
      }
      const fresh = await repo.createSubject('zz fresh topic');
      await add(fresh.id, 'Postmark', '2026-12-01');
      await add(fresh.id, 'Mailgun', '2026-12-10');
      return { ...ctx, settled, fresh };
    }

    it('a subject with an unchecked pair is picked even behind 25 already compared', async () => {
      const { repo, fresh } = await crowded();
      expect(await repo.subjectsToReconcile(25)).toEqual([fresh.id]);
    });

    it('once its pairs are compared it drops out, and an UNRELATED answer (no edge) counts', async () => {
      const { repo, budget, fresh } = await crowded();
      const classify = scripted({});
      await reconcileSubject(fresh.id, { repo, classify, budget });
      expect(classify).toHaveBeenCalledTimes(1);
      expect(await repo.subjectsToReconcile(25)).toEqual([]);
      // A second sweep costs nothing.
      for (const id of await repo.subjectsToReconcile(25)) await reconcileSubject(id, { repo, classify, budget });
      expect(classify).toHaveBeenCalledTimes(1);
    });

    it('a pair the answer left out stays eligible for a retry', async () => {
      const { repo, budget, fresh } = await crowded();
      const silent = vi.fn<Classify>(async () => ({ labels: [], tokens: 10 }));
      await reconcileSubject(fresh.id, { repo, classify: silent, budget });
      expect(await repo.subjectsToReconcile(25)).toEqual([fresh.id]);
    });

    it('recently changed subjects come first when more than the batch need work', async () => {
      const { repo, add } = setup();
      const ids: string[] = [];
      for (let i = 0; i < 4; i++) {
        const s = await repo.createSubject(`topic ${i}`);
        await add(s.id, `x${i}`, '2026-10-01');
        await add(s.id, `y${i}`, '2026-11-01');
        ids.push(s.id);
      }
      await add(ids[0]!, 'z0', '2026-12-01'); // topic 0 changed last
      expect(await repo.subjectsToReconcile(2)).toEqual([ids[0], ids[3]]);
    });

    it('a merged-away subject is not listed; its decisions are compared under the kept one', async () => {
      const { repo, add } = setup();
      const keep = await repo.createSubject('email provider');
      const dup = await repo.createSubject('email providers');
      await add(keep.id, 'Postmark', '2026-12-01');
      await add(dup.id, 'Mailgun', '2026-12-10');
      expect(await repo.subjectsToReconcile()).toEqual([]);
      await repo.mergeSubjects(keep.id, dup.id);
      expect(await repo.subjectsToReconcile()).toEqual([keep.id]);
    });
  });
});
