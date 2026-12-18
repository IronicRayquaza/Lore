// Astra R08, "also measure": the Decision Map lists up to 200 subjects, and
// every decision's source is checked as the viewer before it is shown. On a
// big ledger those checks must stay bounded (no flood of parallel requests to
// Jira or Confluence), survive a rate limit, and the 200 cut must come after
// the access rules, never before.
import { describe, expect, it, vi } from 'vitest';
import { createLedgerActions } from '../src/actions';
import { createUserCanView, limiter, MAX_CHECKS_IN_FLIGHT } from '../src/actions/visibility';
import { LedgerRepo } from '../src/ledger/repo';
import { createSqliteExecutor } from './helpers/sqlite-executor';

const ok = { ok: true, status: 200 };
const notFound = { ok: false, status: 404 };
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A fake permission endpoint that records how many requests are in flight. */
function endpoint(answer: (pageId: string) => { ok: boolean; status: number }, latencyMs = 2) {
  const stats = { requests: 0, inFlight: 0, maxInFlight: 0 };
  const checkPage = vi.fn(async (pageId: string) => {
    stats.requests++;
    stats.inFlight++;
    stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
    await wait(latencyMs);
    stats.inFlight--;
    return answer(pageId);
  });
  return { stats, checkPage };
}

describe('viewer checks at scale (Astra R08)', () => {
  it('limiter never runs more than its limit at once and runs everything', async () => {
    const run = limiter(3);
    let active = 0;
    let peak = 0;
    const done = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        run(async () => {
          peak = Math.max(peak, ++active);
          await wait(1);
          active--;
          return i;
        }),
      ),
    );
    expect(peak).toBe(3);
    expect(done).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  it('checks each source once, with a bounded number in flight', async () => {
    const { stats, checkPage } = endpoint(() => ok);
    const canView = createUserCanView({ checkPage });
    const aris = Array.from({ length: 300 }, (_, i) => `ari:cloud:confluence:c1:page/${i}`);
    expect((await Promise.all([...aris, ...aris].map(canView))).every(Boolean)).toBe(true);
    expect(stats.requests).toBe(300);
    expect(stats.maxInFlight).toBeLessThanOrEqual(MAX_CHECKS_IN_FLIGHT);
  });

  it('retries once after a 429, honouring Retry-After up to a cap; a second 429 is a failed check', async () => {
    const sleep = vi.fn(async () => {});
    const headers = { get: (h: string) => (h === 'Retry-After' ? '30' : null) };
    const answers = [{ ok: false, status: 429, headers }, ok];
    const canView = createUserCanView({ checkPage: async () => answers.shift()!, sleep });
    expect(await canView('ari:cloud:confluence:c1:page/1')).toBe(true);
    expect(sleep).toHaveBeenCalledWith(2000);

    const limited = createUserCanView({ checkPage: async () => ({ ok: false, status: 429, headers }), sleep });
    await expect(limited('ari:cloud:confluence:c1:page/2')).rejects.toThrow(/HTTP 429/); // hidden by canSee, and reported as unchecked
  });

  it('a Map over 250 subjects: few queries, one check per source, bounded, cut after access', async () => {
    const db = createSqliteExecutor();
    let queries = 0;
    const counted = { select: (q: string, p?: never[]) => (queries++, db.select(q, p)), execute: db.execute } as typeof db;
    const repo = new LedgerRepo({ db: counted });
    for (let i = 0; i < 250; i++) {
      const s = await repo.createSubject(`topic ${i}`);
      await repo.insertDecision({
        subjectId: s.id,
        choice: `choice ${i}`,
        rationale: '',
        quote: 'q',
        ownerAri: null,
        confidence: 0.9,
        status: 'confirmed',
        validFrom: '2026-10-01T00:00:00.000Z',
        source: { ari: `ari:cloud:confluence:c1:page/${i}`, containerAri: `ari:cloud:confluence:c1:page/${i}`, kind: 'confluence-page', version: 1, url: `https://x/p/${i}`, title: 'p' },
      });
    }
    // This viewer can't open every fifth page.
    const { stats, checkPage } = endpoint((id) => (Number(id) % 5 === 0 ? notFound : ok));
    const actions = createLedgerActions(repo, { canView: createUserCanView({ checkPage }), blast: async () => ({ items: [], incomplete: false }) });
    queries = 0;
    const started = performance.now();
    const out = await actions.listSubjects({ limit: 200 });
    const elapsed = performance.now() - started;

    // 200 visible subjects returned out of 200 visible in all: the cut follows the access rules.
    expect(out.subjects).toHaveLength(200);
    expect(out.subjects.every((s) => Number(s.subject.canonicalName.split(' ')[1]) % 5 !== 0)).toBe(true);
    expect(queries).toBeLessThanOrEqual(6);
    expect(stats.requests).toBe(250);
    expect(stats.maxInFlight).toBeLessThanOrEqual(MAX_CHECKS_IN_FLIGHT);
    // 250 checks at 2 ms each, 8 at a time, is about 63 ms of waiting; logged for the record.
    console.log(`listSubjects over 250 subjects: ${queries} queries, ${stats.requests} checks, peak ${stats.maxInFlight} in flight, ${Math.round(elapsed)} ms`);

    // A search is cut after the access rules too (re-audit R08: it used to
    // take the first 200 matches by name, then hide some, and return 159).
    const searching = createLedgerActions(repo, {
      canView: createUserCanView({ checkPage: endpoint((id) => (Number(id) % 5 === 0 ? notFound : ok)).checkPage }),
      blast: async () => ({ items: [], incomplete: false }),
    });
    expect((await searching.listSubjects({ query: 'topic', limit: 200 })).subjects).toHaveLength(200);
    // "topic 1" matches topic 1, 10-19 and 100-199 (111); 22 of those are hidden.
    const narrow = endpoint((id) => (Number(id) % 5 === 0 ? notFound : ok));
    const one = createLedgerActions(repo, { canView: createUserCanView({ checkPage: narrow.checkPage }), blast: async () => ({ items: [], incomplete: false }) });
    expect((await one.listSubjects({ query: 'topic 1', limit: 200 })).subjects).toHaveLength(89);
    // Only the matching subjects' sources are checked.
    expect(narrow.stats.requests).toBe(111);
  });

  it('the review queue fills its limit from decisions the viewer can see (re-audit R08)', async () => {
    let clock = Date.parse('2026-12-01T00:00:00Z');
    const repo = new LedgerRepo({ db: createSqliteExecutor(), now: () => (clock += 1000) });
    for (let i = 0; i < 40; i++) {
      const s = await repo.createSubject(`queue topic ${i}`);
      await repo.insertDecision({
        subjectId: s.id,
        choice: `choice ${i}`,
        rationale: '',
        quote: 'q',
        ownerAri: null,
        confidence: 0.62,
        status: 'proposed',
        validFrom: '2026-10-01T00:00:00.000Z',
        source: { ari: `ari:cloud:confluence:c1:page/${i}`, containerAri: `ari:cloud:confluence:c1:page/${i}`, kind: 'confluence-page', version: 1, url: `https://x/p/${i}`, title: 'p' },
      });
    }
    // The 30 oldest are on pages this viewer can't open.
    const canView = async (ari: string) => Number(ari.split('/').at(-1)) >= 30;
    const actions = createLedgerActions(repo, { canView, blast: async () => ({ items: [], incomplete: false }) });
    const queue = await actions.listReviewQueue({ limit: 5 });
    expect(queue.items.map((i) => i.decision.choice)).toEqual(['choice 30', 'choice 31', 'choice 32', 'choice 33', 'choice 34']);
    expect((await actions.listReviewQueue({ limit: 25 })).items).toHaveLength(10);
  });
});
