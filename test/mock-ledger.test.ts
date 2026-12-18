import { describe, expect, it } from 'vitest';
import { AtRiskItem, Decision, Edge, Subject, normalizeAlias } from '../packages/schema';
import { MOCK_IDS as ID, createMockActions, issueAri, pageAri } from '../src/agent/mock';
import { MOCK_LEDGER } from '../src/agent/mock/fixtures';

const ids = (decisions: { id: string }[]) => decisions.map((d) => d.id);

describe('mock ledger fixtures', () => {
  it('match contract-v1', () => {
    MOCK_LEDGER.subjects.forEach((s) => Subject.parse(s));
    MOCK_LEDGER.decisions.forEach((d) => Decision.parse(d));
    MOCK_LEDGER.edges.forEach((e) => Edge.parse(e));
    Object.values(MOCK_LEDGER.atRisk)
      .flat()
      .forEach((i) => AtRiskItem.parse(i));
  });

  it('are consistent: normal aliases, edges newer to older, supersession closes validity', () => {
    const byId = new Map(MOCK_LEDGER.decisions.map((d) => [d.id, d]));
    for (const s of MOCK_LEDGER.subjects) expect(s.aliases).toEqual(s.aliases.map(normalizeAlias));
    for (const e of MOCK_LEDGER.edges) {
      const from = byId.get(e.fromId)!;
      const to = byId.get(e.toId)!;
      expect(from.subjectId).toBe(to.subjectId);
      expect(Date.parse(from.validFrom)).toBeGreaterThan(Date.parse(to.validFrom));
      expect(to.validTo).toBe(e.type === 'SUPERSEDES' ? from.validFrom : null);
    }
  });
});

describe('mock actions', () => {
  it('answers with the current decision and its source', async () => {
    const result = await createMockActions().getCurrentDecision({ subject: '  Session Storage ' });
    expect(ids(result.current)).toEqual([ID.redisSessions]);
    expect(result.contested).toBe(false);
    expect(result.current[0].sources[0].url).toContain('/browse/ENG-42');
  });

  it('returns an empty answer for an unknown subject', async () => {
    const mock = createMockActions();
    expect(await mock.getCurrentDecision({ subject: 'office plants' })).toEqual({
      subject: null,
      current: [],
      contested: false,
    });
    expect((await mock.getDecisionHistory({ subject: 'office plants' })).decisions).toEqual([]);
    expect((await mock.checkConflicts({ plan: 'Water the office plants.' })).findings).toEqual([]);
  });

  it('returns history oldest first with its edges', async () => {
    const { decisions, edges } = await createMockActions().getDecisionHistory({
      subject: 'internal api',
    });
    expect(ids(decisions)).toEqual([ID.restCalls, ID.grpcCalls, ID.grpcDeadlines]);
    expect(edges.map((e) => e.type)).toEqual(['SUPERSEDES', 'REFINES']);
  });

  it('flags a plan that follows a superseded decision', async () => {
    const { findings } = await createMockActions().checkConflicts({
      plan: 'Build the new checkout. Store session data in Postgres.',
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      verdict: 'conflicts',
      planExcerpt: 'Store session data in Postgres.',
      supersededMatch: { id: ID.postgresSessions },
    });
    expect(findings[0].explanation).toContain('Redis for session storage');
    expect(findings[0].atRisk).toHaveLength(4);
  });

  it.each([
    ['Move sessions from Postgres to Redis.', 'agrees'],
    ['Set the rate limit in the gateway.', 'contested'],
    ['Add feature flags to checkout.', 'no-current-decision'],
  ])('checks "%s" as %s', async (plan, verdict) => {
    const { findings } = await createMockActions().checkConflicts({ plan });
    expect(findings.map((f) => f.verdict)).toEqual([verdict]);
  });

  // Astra R04: naming a subject, or leaving or doubting its choice, is never approval.
  it.each([
    'Restart the internal API nightly.',
    'Do not use Redis for sessions.',
    'Compare Redis and Memcached for sessions.',
  ])('gives no finding for "%s"', async (plan) => {
    const { findings } = await createMockActions().checkConflicts({ plan });
    expect(findings.map((f) => f.verdict)).not.toContain('agrees');
  });

  // The same matrix as the real layer's test in test/actions.test.ts, so sample
  // mode and the website never approve a plan the engine wouldn't (re-audit R04).
  it('gives the same plan verdicts as the real layer', async () => {
    const actions = createMockActions();
    const verdicts = async (plan: string, subjects?: string[]) =>
      (await actions.checkConflicts({ plan, subjects })).findings.map((f) => f.verdict);
    const matrix: [string, string[]][] = [
      ['Use Postgres for session storage.', ['conflicts']],
      ['Use Redis for session storage.', ['agrees']],
      ['Move session storage from Redis back to Postgres.', ['conflicts']],
      ['Move user sessions from Postgres to Redis.', ['agrees']],
      ['Replace Redis with Postgres for the session store.', ['conflicts']],
      ['Replace Postgres with Redis for the session store.', ['agrees']],
      ['Keep the session store in Postgres instead of Redis.', ['conflicts']],
      ['Keep the session store in Redis, not Postgres.', ['agrees']],
      ['Use DynamoDB for session storage.', []],
      ['Do not use Postgres for session storage.', []],
      ['Compare Redis and Postgres for session storage.', []],
      ['Should the session store move to Postgres?', []],
      ['Use Redis for caching. Keep sessions in Postgres.', ['conflicts']],
      ['Add a footer to the settings page.', []],
      ['Do not switch session storage to Redis.', []],
      ["Don't move our session storage over to Redis.", []],
      ['We will never migrate sessions into Postgres.', []],
      ['Use Redis or DynamoDB for session storage.', []],
      ['Use either Redis or Postgres for the session store.', []],
      ['Use DynamoDB, Redis or Postgres for session storage.', []],
      ['Use Redis for caching. Use DynamoDB for session storage.', []],
      ['Session storage needs a decision. Use Redis for caching.', []],
      ['Sign-in needs sessions. We will use Redis.', ['agrees']],
      ['Sign-in needs sessions. We will use Redis for it.', ['agrees']],
      ['Stop using Postgres and move session storage to Redis.', ['agrees']],
      ['Use Redis for session storage or caching.', ['agrees']],
    ];
    const wrong: string[] = [];
    for (const [plan, expected] of matrix) {
      const got = (await verdicts(plan)).filter((v) => v !== 'no-current-decision');
      if (JSON.stringify(got) !== JSON.stringify(expected)) wrong.push(`${plan} -> ${JSON.stringify(got)}`);
    }
    expect(wrong).toEqual([]);
    expect(await verdicts('Move session storage from Redis back to Postgres.', ['session storage'])).toEqual(['conflicts']);
    expect(await verdicts('Use DynamoDB for session storage.', ['session storage'])).toEqual([]);
    const out = await actions.checkConflicts({ plan: 'Use Redis for caching. Keep sessions in Postgres.' });
    expect(out.findings[0]?.planExcerpt).toBe('Keep sessions in Postgres.');
  });

  // Astra R03: a proposal on its own waits for review and is never the answer.
  it('never gives a lone proposal as the current decision', async () => {
    const actions = createMockActions();
    const { subject, current } = await actions.getCurrentDecision({ subject: 'log retention' });
    expect(subject?.id).toBe('sub-logs');
    expect(current).toEqual([]);
    const { items } = await actions.listReviewQueue({});
    expect(items.map((i) => i.decision.id)).toContain(ID.logs30Days);
    const listed = (await actions.listSubjects({})).subjects.find((s) => s.subject.id === 'sub-logs');
    expect(listed?.current).toEqual([]);
    // A proposal on one side of a dispute still shows, so both sides are seen.
    const rate = await actions.getCurrentDecision({ subject: 'rate limit' });
    expect(rate.current.map((d) => d.id)).toContain(ID.rateLimit600);
    expect(rate.contested).toBe(true);
  });

  it('reads "back to Postgres" as following the replaced choice', async () => {
    const { findings } = await createMockActions().checkConflicts({ plan: 'Move sessions from Redis back to Postgres.' });
    expect(findings.map((f) => f.verdict)).toEqual(['conflicts']);
  });

  it('uses subject hints when the plan does not name the subject', async () => {
    const { findings } = await createMockActions().checkConflicts({
      plan: 'Keep logins in PostgreSQL.',
      subjects: ['session storage'],
    });
    expect(findings.map((f) => f.verdict)).toEqual(['conflicts']);
  });

  it.each([
    ['stale page', pageAri(1001), 'superseded', ID.redisSessions],
    ['issue with the deciding comment', issueAri(2001), 'current', undefined],
    ['contradicting issue', issueAri(2003), 'contested', undefined],
    ['low-confidence issue', issueAri(2004), 'pending-review', undefined],
    ['rejected page', pageAri(1005), 'rejected', undefined],
  ])('gives the badge state for a %s', async (_name, ari, state, replacedBy) => {
    const { items } = await createMockActions().getDecisionsForContent({ ari });
    expect(items.map((i) => i.state)).toEqual([state]);
    expect(items[0].supersededBy?.id).toBe(replacedBy);
  });

  it('lists subjects, most recently changed first', async () => {
    const mock = createMockActions();
    const { subjects } = await mock.listSubjects({});
    expect(subjects.map((s) => s.subject.id)).toEqual([
      'sub-logs',
      'sub-rate',
      'sub-rpc',
      'sub-session',
      'sub-flags',
    ]);
    expect(subjects.filter((s) => s.contested).map((s) => s.subject.id)).toEqual(['sub-rate']);
    expect((await mock.listSubjects({ limit: 2 })).subjects).toHaveLength(2);
    expect((await mock.listSubjects({ query: 'toggle' })).subjects).toHaveLength(1);
  });

  it('gives the blast radius, empty for a current decision, and rejects unknown ids', async () => {
    const mock = createMockActions();
    const { items } = await mock.getBlastRadius({ decisionId: ID.postgresSessions });
    expect(items.map((i) => i.kind)).toEqual(['jira-issue', 'confluence-page', 'user', 'team']);
    expect((await mock.getBlastRadius({ decisionId: ID.redisSessions })).items).toEqual([]);
    await expect(mock.getBlastRadius({ decisionId: 'nope' })).rejects.toThrow('no decision nope');
  });

  it('drafts a page update and posts by default', async () => {
    const mock = createMockActions();
    const input = { decisionId: ID.redisSessions, pageAri: pageAri(1001) };
    const posted = await mock.draftPageUpdate(input);
    expect(posted.posted).toBe(true);
    expect(posted.draft).toContain('Redis for session storage');
    expect(await mock.draftPageUpdate({ ...input, post: false })).toMatchObject({
      posted: false,
      commentUrl: null,
    });
  });

  it('confirming a contradiction supersedes the older side and clears the queue entry', async () => {
    const mock = createMockActions();
    const before = await mock.listReviewQueue({});
    expect(before.items.map((i) => [i.decision.id, i.reason, i.conflictsWith?.id])).toEqual([
      [ID.rateLimit600, 'contradiction', ID.rateLimit100],
      [ID.logs30Days, 'low-confidence', undefined],
    ]);

    await mock.reviewDecision({ decisionId: ID.rateLimit600, verdict: 'confirm' });
    const after = await mock.getCurrentDecision({ subject: 'rate limit' });
    expect(ids(after.current)).toEqual([ID.rateLimit600]);
    expect(after.contested).toBe(false);
    const { items } = await mock.getDecisionsForContent({ ari: pageAri(1004) });
    expect(items[0]).toMatchObject({ state: 'superseded', supersededBy: { id: ID.rateLimit600 } });
    expect((await mock.listReviewQueue({})).items).toHaveLength(1);
  });

  it('resolves a contradiction the other way too', async () => {
    for (const review of [
      { decisionId: ID.rateLimit600, verdict: 'reject' as const },
      { decisionId: ID.rateLimit100, verdict: 'confirm' as const },
    ]) {
      const mock = createMockActions();
      await mock.reviewDecision(review);
      const { current, contested } = await mock.getCurrentDecision({ subject: 'rate limit' });
      expect([ids(current), contested]).toEqual([[ID.rateLimit100], false]);
    }
  });

  it('keeps each mock separate and validates input', async () => {
    const mock = createMockActions();
    const first = await mock.getCurrentDecision({ subject: 'session storage' });
    first.current[0].choice = 'changed by a caller';
    const again = await mock.getCurrentDecision({ subject: 'session storage' });
    expect(again.current[0].choice).toBe('Redis for session storage');
    await mock.reviewDecision({ decisionId: ID.redisSessions, verdict: 'reject' });
    const fresh = await createMockActions().getCurrentDecision({ subject: 'session storage' });
    expect(fresh.current[0].status).toBe('confirmed');
    await expect(mock.getCurrentDecision({ subject: '  ' })).rejects.toThrow();
  });
});
