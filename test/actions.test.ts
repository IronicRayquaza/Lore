import { describe, expect, it, vi } from 'vitest';
import { ACTION_SCHEMAS } from '../packages/schema';
import { choiceWords, createLedgerActions, singular, subjectWords, wordForms } from '../src/actions';
import { draftToStorage } from '../src/actions/confluence';
import { readUse } from '../src/actions/plan-reading';
import { memoryReviewLock, memoryReviewLog, undoReviews } from '../src/actions/review-log';
import { allowAll, type CanView } from '../src/actions/visibility';
import { LedgerRepo, type NewDecision } from '../src/ledger/repo';
import { applyLabels } from '../src/resolve/supersede';
import { createSqliteExecutor } from './helpers/sqlite-executor';
import { createMockActions, MOCK_IDS } from '../src/agent/mock';
import { createSeedLedger } from '../src/agent/mock/seed-ledger';
import { checkPlan } from '../frontend/lib/ledger';

const PAGE = 'ari:cloud:confluence:c1:page/1';
const ISSUE = 'ari:cloud:jira:c1:issue/10';
const COMMENT = 'ari:cloud:jira:c1:issue-comment/10/20';

/** A signed-in reviewer with in-memory review log and lock (Astra R02). */
const reviewing = (reviewer = 'acct-asha') => ({ reviewer, reviewLog: memoryReviewLog(), reviewLock: memoryReviewLock() });

async function ledger() {
  let clock = Date.parse('2026-12-12T00:00:00Z');
  const repo = new LedgerRepo({ db: createSqliteExecutor(), now: () => (clock += 1000) });
  const add = (subjectId: string, choice: string, date: string, extra: Partial<NewDecision> = {}) =>
    repo.insertDecision({
      subjectId,
      choice,
      rationale: `Because of ${choice}.`,
      quote: `We use ${choice}.`,
      ownerAri: null,
      ownerName: 'Asha Rao',
      confidence: 0.9,
      status: 'confirmed',
      validFrom: `${date}T00:00:00.000Z`,
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/wiki/p/1', title: 'ADR-001' },
      ...extra,
    });

  const sessions = await repo.createSubject('session storage', ['session store']);
  const postgres = await add(sessions.id, 'Postgres', '2026-09-14');
  const redis = await add(sessions.id, 'Redis', '2026-11-20', {
    source: { ari: COMMENT, containerAri: ISSUE, kind: 'jira-comment', version: null, url: 'https://x/browse/L-3', title: 'L-3' },
  });
  await repo.closeValidity(postgres.id, redis.validFrom);
  await repo.addEdge({ fromId: redis.id, toId: postgres.id, type: 'SUPERSEDES', classifiedBy: 'llm', confidence: 0.95 });

  const rate = await repo.createSubject('public API rate limit');
  const r100 = await add(rate.id, '100 requests per minute', '2026-10-01');
  const r600 = await add(rate.id, '600 requests per minute', '2026-12-01', { status: 'proposed' });
  await repo.addEdge({ fromId: r600.id, toId: r100.id, type: 'CONTRADICTS', classifiedBy: 'llm', confidence: 0.85 });

  return { repo, actions: createLedgerActions(repo, { canView: allowAll, blast: async () => ({ items: [], incomplete: false }), ...reviewing() }), ids: { postgres, redis, r100, r600, sessions, rate } };
}

describe('real action layer', () => {
  it.each([
    ['We cannot use Redis for session storage.', null],
    ['We cannot move session storage to Redis.', null],
    ['Redis is no longer allowed for session storage.', null],
    ['If approved, use Redis for session storage.', null],
    ['Cache in Redis and use DynamoDB for sessions.', null],
    ['Use Redis as a cache and store sessions in DynamoDB.', null],
    ['Store carts in Redis and sessions in Postgres.', 'conflicts'],
    ['Store carts in Postgres and sessions in Redis.', 'agrees'],
    ['Use Redis for session storage and add an index to the session table.', 'agrees'],
    ['Use Redis for caching, but store sessions in Postgres.', 'conflicts'],
    ['Use Redis for session storage, not Postgres.', 'agrees'],
    ['Using Redis for session storage is not allowed.', null],
    ['Redis for session storage is forbidden.', null],
    ['Use Redis for caching, DynamoDB for session storage.', null],
    ['Use Redis for caching and store sessions in DynamoDB.', null],
    ['Use Postgres for caching and store sessions in Redis.', 'agrees'],
    ['Redis must not be used for session storage.', null],
    ['Session storage: Redis is forbidden.', null],
    ['Avoid switching session storage to Redis.', null],
    ['Use Redis for caching and DynamoDB for session storage.', null],
    ['Should we use Redis for session storage and DynamoDB for caching?', null],
    ['Do not use DynamoDB for caching and Redis for session storage.', null],
    ['Use DynamoDB for session storage and Redis for caching.', null],
    ['Use Redis for caching.', null],
    ['Keep session storage in Postgres. Use Redis for session storage.', 'conflicts'],
    ['Use Redis for caching and Postgres for sessions.', 'conflicts'],
    ['Use Postgres for caching and Redis for sessions.', 'agrees'],
    ['Move session storage from Redis back to Postgres.', 'conflicts'],
    ['Move user sessions from Postgres to Redis.', 'agrees'],
    ['Use Redis or DynamoDB for session storage.', null],
    ['Do not switch session storage to Redis.', null],
    ['Use Redis for caching. Use DynamoDB for session storage.', null],
  ] as const)('checks the same plan across the app, seeded sample and playground: %s', async (plan, verdict) => {
    const { actions } = await ledger();
    for (const layer of [actions, createMockActions({ ledger: createSeedLedger() })]) {
      for (const subjects of [undefined, ['session storage']]) {
        const result = await layer.checkConflicts({ plan, subjects });
        expect.soft(result.findings.map((f) => f.verdict)).toEqual(verdict ? [verdict] : []);
      }
    }
    const site = checkPlan(plan).find((f) => f.subject === 'session storage');
    expect(site?.verdict ?? 'related').toBe(verdict === 'agrees' ? 'fits' : verdict === 'conflicts' ? 'replaced' : 'related');
  });

  it('getCurrentDecision finds subjects by alias or near name', async () => {
    const { actions, ids } = await ledger();
    const out = await actions.getCurrentDecision({ subject: 'Session stores' });
    expect(out.subject?.id).toBe(ids.sessions.id);
    expect(out.current.map((d) => d.choice)).toEqual(['Redis']);
    expect(out.contested).toBe(false);
    expect((await actions.getCurrentDecision({ subject: 'office plants' })).subject).toBeNull();
  });

  it('marks contradicted subjects as contested', async () => {
    const { actions } = await ledger();
    const out = await actions.getCurrentDecision({ subject: 'rate limit' });
    expect(out.contested).toBe(true);
    expect(out.current).toHaveLength(2);
  });

  it('getDecisionHistory returns the whole chain, oldest first, with edges', async () => {
    const { actions } = await ledger();
    const out = await actions.getDecisionHistory({ subject: 'session storage' });
    expect(out.decisions.map((d) => d.choice)).toEqual(['Postgres', 'Redis']);
    expect(out.edges.map((e) => e.type)).toEqual(['SUPERSEDES']);
  });

  it('getDecisionsForContent gives the badge its states', async () => {
    const { actions, ids } = await ledger();
    const page = await actions.getDecisionsForContent({ ari: PAGE });
    const byChoice = Object.fromEntries(page.items.map((i) => [i.decision.choice, i]));
    expect(byChoice['Postgres']).toMatchObject({ state: 'superseded', supersededBy: { id: ids.redis.id } });
    expect(byChoice['100 requests per minute']?.state).toBe('contested');
    const issue = await actions.getDecisionsForContent({ ari: ISSUE });
    expect(issue.items.map((i) => [i.decision.choice, i.state])).toEqual([['Redis', 'current']]);
  });

  it('checkConflicts flags a plan that follows a superseded decision, for free', async () => {
    const { actions } = await ledger();
    const out = await actions.checkConflicts({ plan: "We'll keep the session store in Postgres for now." });
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toMatchObject({ verdict: 'conflicts', supersededMatch: { choice: 'Postgres' } });
    expect(out.findings[0].explanation).toContain('superseded by "Redis"');
    const ok = await actions.checkConflicts({ plan: 'Session storage goes in Redis.' });
    expect(ok.findings[0]?.verdict).toBe('agrees');
  });

  it('checkConflicts reads which way a plan goes, and agrees only on evidence (R04)', async () => {
    const { actions } = await ledger();
    const verdicts = async (plan: string, subjects?: string[]) =>
      (await actions.checkConflicts({ plan, subjects })).findings.map((f) => f.verdict);
    const matrix: [string, string[]][] = [
      ['Use Postgres for session storage.', ['conflicts']],
      ['Use Redis for session storage.', ['agrees']],
      // Reversals: the target of "back to", "from X to Y" and "replace X with Y".
      ['Move session storage from Redis back to Postgres.', ['conflicts']],
      ['Move user sessions from Postgres to Redis.', ['agrees']],
      ['Replace Redis with Postgres for the session store.', ['conflicts']],
      ['Replace Postgres with Redis for the session store.', ['agrees']],
      ['Keep the session store in Postgres instead of Redis.', ['conflicts']],
      ['Keep the session store in Redis, not Postgres.', ['agrees']],
      // A choice the ledger doesn't know, a negation, a comparison, history: no verdict.
      ['Use DynamoDB for session storage.', []],
      ['Do not use Postgres for session storage.', []],
      ['Compare Redis and Postgres for session storage.', []],
      ['Should the session store move to Postgres?', []],
      ['The session store used to be Postgres; we add a dashboard for it.', []],
      // Each subject is judged on its own sentences.
      ['Use Redis for caching. Keep sessions in Postgres.', ['conflicts']],
      ['Add a footer to the settings page.', []],
      // Re-audit (17 Dec): a negation before "to" still governs the target,
      // a choice offered as one of several alternatives picks nothing, and a
      // sentence with its own purpose ("for caching") doesn't lend its choice
      // to a neighbour about sessions.
      ['Do not switch session storage to Redis.', []],
      ["Don't move our session storage over to Redis.", []],
      ['We will never migrate sessions into Postgres.', []],
      ['Use Redis or DynamoDB for session storage.', []],
      ['Use either Redis or Postgres for the session store.', []],
      ['Use DynamoDB, Redis or Postgres for session storage.', []],
      ['Use Redis for caching. Use DynamoDB for session storage.', []],
      ['Session storage needs a decision. Use Redis for caching.', []],
      // Still read as before.
      ['Sign-in needs sessions. We will use Redis.', ['agrees']],
      ['Sign-in needs sessions. We will use Redis for it.', ['agrees']],
      ['Stop using Postgres and move session storage to Redis.', ['agrees']],
      ['Use Redis for session storage or caching.', ['agrees']],
    ];
    for (const [plan, expected] of matrix) expect(await verdicts(plan), plan).toEqual(expected);
    // With and without subject hints.
    expect(await verdicts('Move session storage from Redis back to Postgres.', ['session storage'])).toEqual(['conflicts']);
    expect(await verdicts('Use DynamoDB for session storage.', ['session storage'])).toEqual([]);
    // The excerpt is the sentence that goes against the decision.
    const out = await actions.checkConflicts({ plan: 'Use Redis for caching. Keep sessions in Postgres.' });
    expect(out.findings[0]?.planExcerpt).toBe('Keep sessions in Postgres.');
    // Several subjects in one plan: each gets its own verdict.
    const both = await actions.checkConflicts({
      plan: 'Keep the session store in Redis. Raise the public API rate limit to 600 requests per minute.',
    });
    expect(Object.fromEntries(both.findings.map((f) => [f.subject.canonicalName, f.verdict]))).toEqual({
      'session storage': 'agrees',
      'public API rate limit': 'contested',
    });
  });

  it('reads how a sentence uses a choice it mentions', () => {
    const use = (sentence: string, word: string) => {
      const at = sentence.toLowerCase().indexOf(word.toLowerCase());
      return readUse(sentence, at, at + word.length);
    };
    expect(use('Keep sessions in Postgres.', 'Postgres')).toBe('uses');
    expect(use('Move sessions from Postgres to Redis.', 'Postgres')).toBe('leaves');
    expect(use('Move sessions from Postgres to Redis.', 'Redis')).toBe('uses');
    expect(use('Read sessions from Postgres.', 'Postgres')).toBe('uses');
    expect(use("We won't keep sessions in Postgres.", 'Postgres')).toBe('leaves');
    expect(use('Postgres is being replaced for sessions.', 'Postgres')).toBe('leaves');
    expect(use('Postgres was replaced by Redis.', 'Redis')).toBe('uses');
    expect(use('Stop storing sessions in Postgres.', 'Postgres')).toBe('leaves');
    expect(use('The ADR says "keep sessions in Postgres" and we follow it.', 'Postgres')).toBe('unsure');
    expect(use('Previously sessions lived in Postgres.', 'Postgres')).toBe('unsure');
    expect(use('Postgres vs Redis for sessions.', 'Postgres')).toBe('unsure');
    expect(use('Do not switch session storage to Redis.', 'Redis')).toBe('leaves');
    expect(use('Without moving sessions to Redis, we ship.', 'Redis')).toBe('leaves');
    expect(use('Replace Postgres with Redis.', 'Redis')).toBe('uses');
    expect(use('Use Redis or DynamoDB for sessions.', 'Redis')).toBe('unsure');
    expect(use('Use Redis or DynamoDB for sessions.', 'DynamoDB')).toBe('unsure');
    expect(use('Use DynamoDB, Redis or Postgres.', 'DynamoDB')).toBe('unsure');
    expect(use('Use Redis for sessions or caching.', 'Redis')).toBe('uses');
  });

  it('checkConflicts never agrees because of a proposal alone (R04)', async () => {
    const { repo, actions } = await ledger();
    const flags = await repo.createSubject('feature flag service');
    await repo.insertDecision({
      subjectId: flags.id,
      choice: 'LaunchDarkly',
      rationale: 'r',
      quote: 'q',
      ownerAri: null,
      ownerName: 'Asha Rao',
      confidence: 0.62,
      status: 'proposed',
      validFrom: '2026-12-01T00:00:00.000Z',
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/wiki/p/1', title: 'T' },
    });
    const out = await actions.checkConflicts({ plan: 'Use LaunchDarkly for the feature flag service.' });
    expect(out.findings.map((f) => f.verdict)).not.toContain('agrees');
  });

  describe('a proposed replacement (R03)', () => {
    // Redis is confirmed; a later DynamoDB proposal (extraction 0.62) gets a sure SUPERSEDES label.
    async function pending() {
      const l = await ledger();
      const dynamo = await l.repo.insertDecision({
        subjectId: l.ids.sessions.id,
        choice: 'DynamoDB',
        rationale: 'Because of DynamoDB.',
        quote: 'We use DynamoDB.',
        ownerAri: null,
        ownerName: 'Asha Rao',
        confidence: 0.62,
        status: 'proposed',
        validFrom: '2026-12-10T00:00:00.000Z',
        source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 2, url: 'https://x/wiki/p/1', title: 'ADR-001' },
      });
      await applyLabels(l.repo, dynamo, [l.ids.redis], [{ existingId: l.ids.redis.id, relation: 'SUPERSEDES', confidence: 0.99 }]);
      return { ...l, dynamo };
    }
    const choices = (ds: { choice: string }[]) => ds.map((d) => d.choice);

    it('leaves Redis authoritative and DynamoDB reviewable', async () => {
      const { actions, dynamo } = await pending();
      expect(choices((await actions.getCurrentDecision({ subject: 'session storage' })).current)).toEqual(['Redis']);
      expect((await actions.listReviewQueue({})).items.map((i) => i.decision.id)).toContain(dynamo.id);
      expect((await actions.checkConflicts({ plan: 'Use Redis for session storage.' })).findings.map((f) => f.verdict)).toEqual(['agrees']);
      expect((await actions.checkConflicts({ plan: 'Use DynamoDB for session storage.' })).findings).toEqual([]);
      const map = (await actions.listSubjects({})).subjects.find((s) => s.subject.canonicalName === 'session storage');
      expect(choices(map!.current)).toEqual(['Redis']);
      const page = await actions.getDecisionsForContent({ ari: PAGE });
      expect(page.items.find((i) => i.decision.id === dynamo.id)?.state).toBe('pending-review');
    });

    it('rejecting it, once or twice, keeps Redis and the history', async () => {
      const { actions, dynamo, ids } = await pending();
      await actions.reviewDecision({ decisionId: dynamo.id, verdict: 'reject' });
      await actions.reviewDecision({ decisionId: dynamo.id, verdict: 'reject' });
      expect(choices((await actions.getCurrentDecision({ subject: 'session storage' })).current)).toEqual(['Redis']);
      const history = await actions.getDecisionHistory({ subject: 'session storage' });
      expect(choices(history.decisions)).toEqual(['Postgres', 'Redis', 'DynamoDB']);
      expect(history.decisions.find((d) => d.id === ids.redis.id)?.validTo).toBeNull();
      const conflict = await actions.checkConflicts({ plan: 'Use Postgres for session storage.' });
      expect(conflict.findings[0]?.explanation).toContain('superseded by "Redis"');
    });

    it('confirming it closes Redis once, at the replacement date', async () => {
      const { actions, dynamo, ids, repo } = await pending();
      await actions.reviewDecision({ decisionId: dynamo.id, verdict: 'confirm' });
      expect(choices((await actions.getCurrentDecision({ subject: 'session storage' })).current)).toEqual(['DynamoDB']);
      expect((await repo.getDecision(ids.redis.id))?.validTo).toBe(dynamo.validFrom);
      expect((await actions.checkConflicts({ plan: 'Use Redis for session storage.' })).findings[0]?.verdict).toBe('conflicts');
    });

    it('a confirm cut off after its first write never leaves the subject without an answer', async () => {
      // Forge SQL has no transactions: reviewDecision sets the status, then closes Redis.
      const { actions, dynamo, repo } = await pending();
      await repo.setStatus(dynamo.id, 'confirmed');
      expect(choices((await actions.getCurrentDecision({ subject: 'session storage' })).current)).toEqual(['DynamoDB', 'Redis']);
    });
  });

  it('a proposal on its own is not presented as approved (R03)', async () => {
    const { repo, actions } = await ledger();
    const flags = await repo.createSubject('feature flag service');
    const flag = await repo.insertDecision({
      subjectId: flags.id,
      choice: 'LaunchDarkly',
      rationale: 'r',
      quote: 'q',
      ownerAri: null,
      ownerName: 'Asha Rao',
      confidence: 0.62,
      status: 'proposed',
      validFrom: '2026-12-01T00:00:00.000Z',
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/wiki/p/1', title: 'T' },
    });
    await expect(actions.draftPageUpdate({ decisionId: flag.id, pageAri: PAGE, post: false })).rejects.toThrow(/not confirmed/);
    // Not the current answer anywhere, but still reviewable and in the history (Astra re-audit R03).
    const now = await actions.getCurrentDecision({ subject: 'feature flag service' });
    expect(now.subject?.id).toBe(flags.id);
    expect(now.current).toEqual([]);
    expect((await actions.listSubjects({})).subjects.find((s) => s.subject.id === flags.id)?.current).toEqual([]);
    expect((await actions.checkConflicts({ plan: 'Use LaunchDarkly for the feature flag service.' })).findings.map((f) => f.verdict)).not.toContain('agrees');
    expect((await actions.listReviewQueue({})).items.map((i) => i.decision.id)).toContain(flag.id);
    expect((await actions.getDecisionHistory({ subject: 'feature flag service' })).decisions.map((d) => d.id)).toEqual([flag.id]);
  });

  it('both sides of an open contradiction stay visible, even when one is a proposal', async () => {
    const { actions } = await ledger();
    const out = await actions.getCurrentDecision({ subject: 'public API rate limit' });
    expect(out.contested).toBe(true);
    expect(out.current.map((d) => d.choice).sort()).toEqual(['100 requests per minute', '600 requests per minute']);
  });

  it('a failed permission check never turns a dispute into agreement (re-audit R01)', async () => {
    const { repo, ids } = await ledger(); // Redis is from a Jira comment
    const dynamo = await repo.insertDecision({
      subjectId: ids.sessions.id, choice: 'DynamoDB', rationale: 'r', quote: 'We use DynamoDB.', ownerAri: null, confidence: 0.8,
      status: 'proposed', validFrom: '2026-12-10T00:00:00.000Z',
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 2, url: 'https://x/wiki/p/1', title: 'ADR-001' },
    });
    await repo.addEdge({ fromId: dynamo.id, toId: ids.redis.id, type: 'CONTRADICTS', classifiedBy: 'llm', confidence: 0.9 });
    const plan = { plan: 'Use Redis for session storage.' };
    const blastQuiet = async () => ({ items: [], incomplete: false });
    const both = createLedgerActions(repo, { canView: allowAll, blast: blastQuiet });
    expect((await both.checkConflicts(plan)).findings.map((f) => f.verdict)).toEqual(['contested']);

    const pageCheckFails: CanView = async (ari) => {
      if (ari.startsWith('ari:cloud:confluence')) throw new Error('confluence: HTTP 503');
      return true;
    };
    const failing = createLedgerActions(repo, { canView: pageCheckFails, blast: blastQuiet });
    const out = await failing.checkConflicts(plan);
    expect(out.findings.map((f) => f.verdict)).not.toContain('agrees');
    expect(JSON.stringify(out)).not.toContain('DynamoDB');

    // A plain "no" is different: the viewer may not see DynamoDB, so the visible answer stands.
    const pageDenied: CanView = async (ari) => !ari.startsWith('ari:cloud:confluence');
    const denied = createLedgerActions(repo, { canView: pageDenied, blast: blastQuiet });
    const answer = await denied.checkConflicts(plan);
    expect(answer.findings.map((f) => f.verdict)).toEqual(['agrees']);
    expect(JSON.stringify(answer)).not.toContain('DynamoDB');
  });

  it('checkConflicts finds the conflict when the plan never names the subject', async () => {
    const { actions } = await ledger();
    const verdicts = async (plan: string) => (await actions.checkConflicts({ plan })).findings.map((f) => f.verdict);
    const plan = "We'll keep user sessions in Postgres, add an index to the session table, and run a nightly cleanup job.";
    const out = await actions.checkConflicts({ plan });
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toMatchObject({ verdict: 'conflicts', planExcerpt: plan, supersededMatch: { choice: 'Postgres' } });
    expect(await verdicts('Sign-in needs sessions.\nWe will use Postgres.')).toEqual(['conflicts']);
    expect(await verdicts('Move user sessions from Postgres to Redis.')).toEqual(['agrees']);
  });

  it('checkConflicts stays quiet when a plan only shares a word with a decision', async () => {
    const { repo, actions } = await ledger();
    const s = await repo.createSubject('user session storage');
    const d = await repo.insertDecision({
      subjectId: s.id,
      choice: 'main MySQL database (sessions table)',
      rationale: 'r',
      quote: 'q',
      ownerAri: null,
      ownerName: 'Asha Rao',
      confidence: 0.9,
      status: 'confirmed',
      validFrom: '2026-09-14T00:00:00.000Z',
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/wiki/p/1', title: 'T' },
    });
    await repo.closeValidity(d.id, '2026-10-01T00:00:00.000Z');
    for (const plan of [
      'Add a dark mode toggle to the account settings page.',
      'Store the invoice archive in Postgres.',
      'Show how long each session lasted on the user profile.',
      'Add a table of users to the main database page.',
      'Limit the public list to 20 items.',
    ]) {
      expect((await actions.checkConflicts({ plan })).findings, plan).toEqual([]);
    }
  });

  it('checkConflicts is not fooled by a subject word inside the current choice', async () => {
    // The wording on the demo site: both choices say "sessions", and so does the plan.
    const repo = new LedgerRepo({ db: createSqliteExecutor() });
    const s = await repo.createSubject('session store', ['session expiry', 'user session storage']);
    const add = (choice: string, date: string) =>
      repo.insertDecision({
        subjectId: s.id,
        choice,
        rationale: 'r',
        quote: 'q',
        ownerAri: null,
        ownerName: 'Ben Ortiz',
        confidence: 0.9,
        status: 'confirmed',
        validFrom: `${date}T00:00:00.000Z`,
        source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/wiki/p/1', title: 'T' },
      });
    const postgres = await add('main Postgres database (sessions table)', '2026-09-14');
    const redis = await add('Redis', '2026-11-20');
    await add('Redis removes sessions after 30 minutes without activity', '2026-12-01');
    await repo.closeValidity(postgres.id, redis.validFrom);
    await repo.addEdge({ fromId: redis.id, toId: postgres.id, type: 'SUPERSEDES', classifiedBy: 'llm', confidence: 0.95 });
    const actions = createLedgerActions(repo, { canView: allowAll, blast: async () => ({ items: [], incomplete: false }) });
    const plan = "We'll keep user sessions in Postgres, add an index to the session table, and run a nightly cleanup job.";
    const verdict = async (input: { plan: string; subjects?: string[] }) => (await actions.checkConflicts(input)).findings.map((f) => f.verdict);
    expect(await verdict({ plan })).toEqual(['conflicts']);
    expect(await verdict({ plan, subjects: ['session storage'] })).toEqual(['conflicts']);
    expect(await verdict({ plan: "We'll keep the session store in Postgres and delete old sessions." })).toEqual(['conflicts']);
    expect(await verdict({ plan: 'Keep user sessions in Redis.', subjects: ['session storage'] })).toEqual(['agrees']);
  });

  it('checkConflicts looks up the subjects sharing the most plan words first', async () => {
    const { repo, actions } = await ledger();
    // 16 subjects that share only "migration" with the plan, all sorted before the real one.
    for (const letter of 'abcdefghijklmnop') await repo.createSubject(`migration ${letter}`);
    const payments = await repo.createSubject('payment provider migration');
    const add = (choice: string, date: string) =>
      repo.insertDecision({
        subjectId: payments.id,
        choice,
        rationale: 'r',
        quote: 'q',
        ownerAri: null,
        ownerName: 'Dana Weiss',
        confidence: 0.9,
        status: 'confirmed',
        validFrom: `${date}T00:00:00.000Z`,
        source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/wiki/p/1', title: 'T' },
      });
    const stripe = await add('Stripe', '2026-09-18');
    const adyen = await add('Adyen', '2026-11-09');
    await repo.closeValidity(stripe.id, adyen.validFrom);
    const out = await actions.checkConflicts({ plan: "Migration plan: we'll take card payments through Stripe." });
    expect(out.findings).toEqual([expect.objectContaining({ verdict: 'conflicts', supersededMatch: expect.objectContaining({ choice: 'Stripe' }) })]);
  });

  it('subject words handle -ies and -es plurals', () => {
    expect(singular('policies')).toBe('policy');
    expect(singular('indexes')).toBe('index');
    expect(singular('classes')).toBe('class');
    expect(singular('sessions')).toBe('session');
    expect(wordForms('policy')).toContain('policies');
    expect(wordForms('cookies')).toEqual(expect.arrayContaining(['cookie', 'cookies']));
    const subject = (canonicalName: string) => ({ canonicalName, aliases: [] }) as unknown as Parameters<typeof subjectWords>[0];
    // "policy" is too common to say what a plan is about, in either spelling.
    expect(subjectWords(subject('data retention policies'))).toEqual(['retention']);
    expect(subjectWords(subject('session cookies'))).toEqual(['session', 'cookies']);
  });

  it('getBlastRadius says when the graph lookup was incomplete; checkConflicts keeps the items', async () => {
    const { repo, ids } = await ledger();
    const item = { ari: ISSUE, kind: 'jira-issue' as const, title: 'L-1', url: null, relation: 'linked issue', hops: 1 as const };
    const actions = createLedgerActions(repo, { canView: allowAll, blast: async () => ({ items: [item], incomplete: true }) });
    const out = await actions.getBlastRadius({ decisionId: ids.postgres.id });
    expect(out).toMatchObject({ decisionId: ids.postgres.id, items: [item], incomplete: true });
    const conflicts = await actions.checkConflicts({ plan: "We'll keep the session store in Postgres for now." });
    expect(conflicts.findings[0]?.atRisk).toEqual([item]);
    const fine = await createLedgerActions(repo, { canView: allowAll, blast: async () => ({ items: [], incomplete: false }) })
      .getBlastRadius({ decisionId: ids.postgres.id });
    expect(fine.incomplete).toBe(false);
    expect(ACTION_SCHEMAS.getBlastRadius.output.parse({ decisionId: 'd', items: [], cachedAt: null }).incomplete).toBe(false);
  });

  it('a page corrected to the current choice loses its warning, and keeps its history (R05)', async () => {
    const { repo, actions, ids } = await ledger();
    const onPage = (version: number) => ({
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page' as const, version, url: 'https://x/wiki/p/1', title: 'ADR-001' },
    });
    // Version 3 of ADR-001 now says Redis. A late job for version 2 then stores MySQL, already replaced.
    await repo.insertDecision({
      subjectId: ids.sessions.id, choice: 'Redis', rationale: 'r', quote: 'We use Redis.', ownerAri: null, ownerName: 'Asha Rao',
      confidence: 0.9, status: 'confirmed', validFrom: '2026-12-05T00:00:00.000Z', ...onPage(3),
    });
    const mysql = await repo.insertDecision({
      subjectId: ids.sessions.id, choice: 'MySQL', rationale: 'r', quote: 'We use MySQL.', ownerAri: null, ownerName: 'Asha Rao',
      confidence: 0.9, status: 'confirmed', validFrom: '2026-10-01T00:00:00.000Z', ...onPage(2),
    });
    await repo.closeValidity(mysql.id, ids.redis.validFrom);

    const page = await actions.getDecisionsForContent({ ari: PAGE });
    const states = Object.fromEntries(page.items.map((i) => [i.decision.choice, i.state]));
    expect(states).toEqual({ Redis: 'current', '100 requests per minute': 'contested', '600 requests per minute': 'contested' });
    // The old choice is still in the history, with what replaced it.
    const history = await actions.getDecisionHistory({ subject: 'session storage' });
    expect(history.decisions.map((d) => d.choice)).toEqual(expect.arrayContaining(['Postgres', 'MySQL', 'Redis']));
    expect(history.edges.map((e) => e.type)).toContain('SUPERSEDES');
  });

  it('a page or issue keeps every decision that still stands (R05)', async () => {
    const { repo, actions, ids } = await ledger();
    // A second, still-current decision on the same subject from the same issue (like LUMEN-16).
    await repo.insertDecision({
      subjectId: ids.sessions.id, choice: '30 minute expiry', rationale: 'r', quote: 'q', ownerAri: null, ownerName: 'Ben Ortiz',
      confidence: 0.9, status: 'confirmed', validFrom: '2026-12-02T00:00:00.000Z',
      source: { ari: 'ari:cloud:jira:c1:issue-comment/10/21', containerAri: ISSUE, kind: 'jira-comment', version: null, url: 'https://x/browse/L-3', title: 'L-3' },
    });
    const issue = await actions.getDecisionsForContent({ ari: ISSUE });
    expect(issue.items.map((i) => i.decision.choice).sort()).toEqual(['30 minute expiry', 'Redis']);
    // A page that never restated the subject still warns.
    const page = await actions.getDecisionsForContent({ ari: PAGE });
    expect(page.items.find((i) => i.decision.choice === 'Postgres')?.state).toBe('superseded');
  });

  it('checkConflicts says when linked work could not all be checked (R09)', async () => {
    const { repo } = await ledger();
    const item = { ari: ISSUE, kind: 'jira-issue' as const, title: 'L-1', url: null, relation: 'linked issue', hops: 1 as const };
    const plan = "We'll keep the session store in Postgres for now.";
    const explain = async (blast: () => Promise<{ items: (typeof item)[]; incomplete: boolean; failed?: boolean; limits?: string[] }>) =>
      (await createLedgerActions(repo, { canView: allowAll, blast }).checkConflicts({ plan })).findings[0]!.explanation;

    expect(await explain(async () => ({ items: [item], incomplete: false }))).not.toMatch(/linked work|not checked|first 25/);
    expect(await explain(async () => ({ items: [], incomplete: true }))).toMatch(/couldn't check all linked work/);
    // Teamwork Graph down, last good result shown instead: say how old it is.
    expect(await explain(async () => ({ items: [item], incomplete: true, cachedAt: '2026-12-16T15:26:00.000Z' }))).toMatch(
      /couldn't check all linked work just now, so the work at risk is from the last good check \(16 Dec 2026, 15:26 UTC\)/,
    );
    expect(await explain(async () => ({ items: [item], incomplete: false, limits: ['linked Jira work items are not checked on this site'] })))
      .toMatch(/linked Jira work items are not checked on this site/);
    // Re-audit R09: a scope limit makes the result incomplete, but nothing
    // failed "just now"; only the limit is named.
    const scoped = await explain(async () => ({
      items: [item],
      incomplete: true,
      failed: false,
      limits: ['linked Jira work items are not checked on this site'],
    }));
    expect(scoped).toMatch(/Not checked: linked Jira work items are not checked on this site\./);
    expect(scoped).not.toMatch(/just now/);
    // A failure and a limit together: both are said.
    expect(await explain(async () => ({ items: [], incomplete: true, failed: true, limits: ['there may be more than 25 linked Jira work items'] })))
      .toMatch(/couldn't check all linked work just now[\s\S]*Not checked: there may be more than 25/);
    // A failed lookup still never turns into approval.
    expect(
      (await createLedgerActions(repo, { canView: allowAll, blast: async () => { throw new Error('graph down'); } }).checkConflicts({ plan })).findings[0],
    ).toMatchObject({ verdict: 'conflicts', atRisk: [] });
  });

  it('a decision with several sources: its own source decides, hidden extras are stripped (R01 re-audit)', async () => {
    const SECOND_PAGE = 'ari:cloud:confluence:c1:page/2';
    const second = { ari: SECOND_PAGE, containerAri: SECOND_PAGE, kind: 'confluence-page' as const, version: 1, url: 'https://x/wiki/p/2', title: 'Notes' };
    const run = async (hidden: string, origin: 'comment' | 'page') => {
      const { repo, ids } = await ledger();
      if (origin === 'comment') await repo.addSource(ids.redis.id, second); // Redis came from COMMENT
      else {
        // A decision that came from SECOND_PAGE, cited later in a restricted comment too.
        const caching = await repo.createSubject('cache layer');
        const d = await repo.insertDecision({ subjectId: caching.id, choice: 'Memcached', rationale: 'r', quote: 'We use Memcached.', ownerAri: null, confidence: 0.9, status: 'confirmed', validFrom: '2026-10-01T00:00:00.000Z', source: second });
        await repo.addSource(d.id, { ari: COMMENT, containerAri: ISSUE, kind: 'jira-comment', version: null, url: 'https://x/browse/L-3?focusedCommentId=20', title: 'L-3' });
      }
      const actions = createLedgerActions(repo, { canView: async (ari) => ari !== hidden, blast: async () => ({ items: [], incomplete: false }) });
      const outputs = [
        await actions.getCurrentDecision({ subject: 'session storage' }),
        await actions.getDecisionHistory({ subject: 'session storage' }),
        await actions.getCurrentDecision({ subject: 'cache layer' }),
        await actions.getDecisionsForContent({ ari: SECOND_PAGE }),
        await actions.checkConflicts({ plan: 'Keep the session store in Redis. Use Memcached for the cache layer.' }),
        await actions.listSubjects({}),
      ];
      return { outputs, text: JSON.stringify(outputs) };
    };

    // Redis's own source (the comment) is hidden: a readable second page doesn't reveal it.
    const commentHidden = await run(COMMENT, 'comment');
    expect(commentHidden.text).not.toContain(COMMENT);
    const [current, history] = commentHidden.outputs as unknown as [{ current: unknown[] }, { decisions: { choice: string }[] }];
    expect(current.current).toEqual([]);
    expect(history.decisions.map((d) => d.choice)).toEqual(['Postgres']);
    // Memcached's own source (a page) is readable: shown, without the hidden comment.
    const extraHidden = await run(COMMENT, 'page');
    expect(extraHidden.text).toContain('Memcached');
    expect(extraHidden.text).not.toContain(COMMENT);
    expect(extraHidden.text).not.toContain('focusedCommentId');
  });

  it('listSubjects and listReviewQueue match the contract', async () => {
    const { actions, ids } = await ledger();
    const subjects = await actions.listSubjects({});
    expect(subjects.subjects.map((s) => s.subject.canonicalName).sort()).toEqual(['public API rate limit', 'session storage']);
    const queue = await actions.listReviewQueue({});
    expect(queue.items).toEqual([expect.objectContaining({ reason: 'contradiction', conflictsWith: expect.objectContaining({ id: ids.r100.id }) })]);
  });

  it('confirming the newer side of a contradiction supersedes the older', async () => {
    const { actions, repo, ids } = await ledger();
    const out = await actions.reviewDecision({ decisionId: ids.r600.id, verdict: 'confirm' });
    expect(out.decision.status).toBe('confirmed');
    expect((await repo.current(ids.rate.id)).map((d) => d.choice)).toEqual(['600 requests per minute']);
  });

  it('drafts a page update and posts it only when asked', async () => {
    const { repo, ids } = await ledger();
    const postPageComment = vi.fn(async () => ({ url: 'https://x/wiki/spaces/E/pages/1?focusedCommentId=9' }));
    const actions = createLedgerActions(repo, { postPageComment, canView: allowAll, blast: async () => ({ items: [], incomplete: false }) });

    const draftOnly = await actions.draftPageUpdate({ decisionId: ids.redis.id, pageAri: PAGE, post: false });
    expect(draftOnly).toMatchObject({ posted: false, commentUrl: null });
    expect(draftOnly.draft).toContain('Current decision (2026-11-20): Redis.');
    expect(postPageComment).not.toHaveBeenCalled();

    const posted = await actions.draftPageUpdate({ decisionId: ids.redis.id, pageAri: PAGE });
    expect(posted).toMatchObject({ posted: true, commentUrl: 'https://x/wiki/spaces/E/pages/1?focusedCommentId=9' });
    expect(postPageComment).toHaveBeenCalledWith('1', expect.stringContaining('<p>Current decision (2026-11-20): Redis.</p>'));
    expect(ACTION_SCHEMAS.draftPageUpdate.output.parse(posted)).toEqual(posted);

    await expect(actions.draftPageUpdate({ decisionId: ids.redis.id, pageAri: ISSUE })).rejects.toThrow(/not a Confluence page/);
  });

  it('turns the draft into safe Confluence storage with links', () => {
    expect(draftToStorage('Use <Redis> & more\nSource: https://x/browse/L-3')).toBe(
      '<p>Use &lt;Redis&gt; &amp; more</p><p>Source: <a href="https://x/browse/L-3">https://x/browse/L-3</a></p>',
    );
  });

  it('confirming a decision held back by an unsure SUPERSEDES closes the older one', async () => {
    const { repo, actions, ids } = await ledger();
    const old = await repo.insertDecision({
      subjectId: ids.sessions.id,
      choice: 'Memcached',
      rationale: '',
      quote: 'We use Memcached.',
      ownerAri: null,
      confidence: 0.9,
      status: 'confirmed',
      validFrom: '2026-12-01T00:00:00.000Z',
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 2, url: 'https://x/wiki/p/1', title: 'p' },
    });
    await repo.addEdge({ fromId: old.id, toId: ids.redis.id, type: 'SUPERSEDES', classifiedBy: 'llm', confidence: 0.6 });
    await repo.setStatus(old.id, 'proposed');
    await actions.reviewDecision({ decisionId: old.id, verdict: 'confirm' });
    expect((await repo.current(ids.sessions.id)).map((d) => d.choice)).toEqual(['Memcached']);
  });

  it('listSubjects reads the ledger in a few queries, however many subjects there are', async () => {
    const db = createSqliteExecutor();
    let queries = 0;
    const counted = {
      select: (q: string, p?: (string | number | null)[]) => (queries++, db.select(q, p)),
      execute: (q: string, p?: (string | number | null)[]) => db.execute(q, p),
    } as typeof db;
    const repo = new LedgerRepo({ db: counted });
    for (let i = 0; i < 12; i++) {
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
        source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/p/1', title: 'p' },
      });
    }
    queries = 0;
    const out = await createLedgerActions(repo, { canView: allowAll, blast: async () => ({ items: [], incomplete: false }) }).listSubjects({});
    expect(out.subjects).toHaveLength(12);
    expect(queries).toBeLessThanOrEqual(6);
  });

  it('listSubjects still flags contested subjects', async () => {
    const { actions } = await ledger();
    const subjects = await actions.listSubjects({});
    const contested = Object.fromEntries(subjects.subjects.map((s) => [s.subject.canonicalName, s.contested]));
    expect(contested).toEqual({ 'public API rate limit': true, 'session storage': false });
    expect((await actions.listSubjects({ query: 'rate' })).subjects.map((s) => s.subject.canonicalName)).toEqual(['public API rate limit']);
  });

  it('reopen undoes reviews exactly, putting a settled contradiction back to Contested', async () => {
    const { repo, ids } = await ledger();
    const reviewLog = memoryReviewLog();
    const actions = createLedgerActions(repo, { canView: allowAll, blast: async () => ({ items: [], incomplete: false }), ...reviewing(), reviewLog });
    const before = await actions.getCurrentDecision({ subject: 'rate limit' });
    expect(before.contested).toBe(true);

    await actions.reviewDecision({ decisionId: ids.r600.id, verdict: 'confirm' });
    expect((await actions.getCurrentDecision({ subject: 'rate limit' })).contested).toBe(false);
    expect(reviewLog.entries).toHaveLength(1);
    expect(reviewLog.entries[0].edgesAdded).toHaveLength(1);

    expect(await undoReviews(repo, reviewLog)).toEqual({ undone: 1 });
    const after = await actions.getCurrentDecision({ subject: 'rate limit' });
    expect(after.contested).toBe(true);
    expect(after.current.map((d) => [d.choice, d.status, d.validTo])).toEqual(
      before.current.map((d) => [d.choice, d.status, d.validTo]),
    );
    expect((await actions.listReviewQueue({})).items.map((i) => i.reason)).toEqual(['contradiction']);
    expect(reviewLog.entries).toEqual([]);
  });

  it('reopen also undoes a reject and a confirm that closed an older decision', async () => {
    const { repo, ids } = await ledger();
    const reviewLog = memoryReviewLog();
    const actions = createLedgerActions(repo, { canView: allowAll, blast: async () => ({ items: [], incomplete: false }), ...reviewing(), reviewLog });
    await actions.reviewDecision({ decisionId: ids.r600.id, verdict: 'reject' });
    await actions.reviewDecision({ decisionId: ids.r100.id, verdict: 'confirm' });
    await undoReviews(repo, reviewLog);
    const statuses = Object.fromEntries((await repo.exportAll()).decisions.map((d) => [d.choice, [d.status, d.validTo]]));
    expect(statuses['600 requests per minute']).toEqual(['proposed', null]);
    expect(statuses['100 requests per minute']).toEqual(['confirmed', null]);
  });

  describe('viewer permissions', () => {
    // This viewer can open the Confluence page but not the Jira issue.
    const pageOnly: CanView = async (ari) => ari.startsWith('ari:cloud:confluence');

    it('hides decisions from sources the viewer cannot open, everywhere', async () => {
      const { repo, ids } = await ledger();
      const actions = createLedgerActions(repo, { canView: pageOnly, blast: async () => ({ items: [], incomplete: false }) });

      expect((await actions.getCurrentDecision({ subject: 'session storage' })).current).toEqual([]);
      const history = await actions.getDecisionHistory({ subject: 'session storage' });
      expect(history.decisions.map((d) => d.choice)).toEqual(['Postgres']);
      expect(history.edges).toEqual([]);
      // The page view still shows its own decision, but not who replaced it.
      const page = await actions.getDecisionsForContent({ ari: PAGE });
      expect(page.items.find((i) => i.decision.id === ids.postgres.id)).toMatchObject({ state: 'superseded', supersededBy: null });
      expect((await actions.getDecisionsForContent({ ari: ISSUE })).items).toEqual([]);
      await expect(actions.draftPageUpdate({ decisionId: ids.redis.id, pageAri: PAGE, post: false })).rejects.toThrow(/no decision/);
    });

    it('leaves out subjects with nothing visible', async () => {
      const { repo } = await ledger();
      const nothing: CanView = async () => false;
      expect((await createLedgerActions(repo, { canView: nothing, blast: async () => ({ items: [], incomplete: false }) }).listSubjects({})).subjects).toEqual([]);
    });

    it('a restricted comment leaves no trace: no text, link or name (R01)', async () => {
      // This viewer can open the page and the issue, but not the comment that chose Redis.
      const { repo } = await ledger();
      const notTheComment: CanView = async (ari) => ari !== COMMENT;
      const actions = createLedgerActions(repo, { canView: notTheComment, blast: async () => ({ items: [], incomplete: false }) });
      const replies = [
        await actions.getCurrentDecision({ subject: 'session storage' }),
        await actions.getDecisionHistory({ subject: 'session storage' }),
        await actions.checkConflicts({ plan: 'Keep the session store in Postgres.' }),
        await actions.listSubjects({}),
        await actions.getDecisionsForContent({ ari: ISSUE }),
      ];
      for (const r of replies) expect(JSON.stringify(r)).not.toMatch(/Redis|browse\/L-3/);
      // The subject stays, with its visible history and no current choice.
      expect((await actions.getDecisionHistory({ subject: 'session storage' })).decisions.map((d) => d.choice)).toEqual(['Postgres']);
      const conflict = await actions.checkConflicts({ plan: 'Keep the session store in Postgres.' });
      expect(conflict.findings.map((f) => f.verdict)).toEqual(['no-current-decision']);
    });

    it('a subject with nothing visible is not named anywhere (R01)', async () => {
      const { repo } = await ledger();
      const nothing: CanView = async () => false;
      const actions = createLedgerActions(repo, { canView: nothing, blast: async () => ({ items: [], incomplete: false }) });
      expect(await actions.getCurrentDecision({ subject: 'session storage' })).toEqual({ subject: null, current: [], contested: false });
      expect(await actions.getDecisionHistory({ subject: 'session storage' })).toEqual({ subject: null, decisions: [], edges: [] });
      expect((await actions.checkConflicts({ plan: 'Keep the session store in Postgres.', subjects: ['session storage'] })).findings).toEqual([]);
    });

    it('a failed permission check hides rather than approves (R01)', async () => {
      const { repo } = await ledger();
      const failing: CanView = async (ari) => (ari === COMMENT ? Promise.reject(new Error('503')) : true);
      const actions = createLedgerActions(repo, { canView: failing, blast: async () => ({ items: [], incomplete: false }) });
      const out = await actions.checkConflicts({ plan: 'Use Redis for session storage.' });
      expect(out.findings.map((f) => f.verdict)).not.toContain('agrees');
    });
  });

  it('picks the words that name a choice', () => {
    expect(choiceWords('Postgres full-text search')).toEqual(['postgres', 'full-text', 'search']);
    expect(choiceWords('After every merge')).toEqual(['merge']);
  });
});

describe('accountable reviews (Astra R02, policy D5: record and guard)', () => {
  const quiet = { canView: allowAll, blast: async () => ({ items: [], incomplete: false }) };
  const statuses = async (repo: LedgerRepo) =>
    Object.fromEntries((await repo.exportAll()).decisions.map((d) => [d.choice, [d.status, d.validTo]]));

  it('refuses a verdict with no reviewer in the Forge context and changes nothing', async () => {
    const { repo, ids } = await ledger();
    const reviewLog = memoryReviewLog();
    const actions = createLedgerActions(repo, { ...quiet, reviewLog, reviewLock: memoryReviewLock() });
    const before = await statuses(repo);
    await expect(actions.reviewDecision({ decisionId: ids.r600.id, verdict: 'confirm' })).rejects.toThrow(/no reviewer/);
    expect(await statuses(repo)).toEqual(before);
    expect(reviewLog.entries).toEqual([]);
  });

  it('records who reviewed, when, the verdict and the state before and after', async () => {
    const { repo, ids } = await ledger();
    const reviewLog = memoryReviewLog();
    const actions = createLedgerActions(repo, { ...quiet, ...reviewing('acct-ben'), reviewLog });
    await actions.reviewDecision({ decisionId: ids.r600.id, verdict: 'confirm' });
    expect(reviewLog.entries).toHaveLength(1);
    const [entry] = reviewLog.entries;
    expect(entry).toMatchObject({ decisionId: ids.r600.id, verdict: 'confirm', reviewer: 'acct-ben' });
    expect(typeof entry!.at).toBe('number');
    expect(entry!.before).toEqual(
      expect.arrayContaining([
        { id: ids.r600.id, status: 'proposed', validTo: null },
        { id: ids.r100.id, status: 'confirmed', validTo: null },
      ]),
    );
    expect(entry!.after).toEqual(
      expect.arrayContaining([
        { id: ids.r600.id, status: 'confirmed', validTo: null },
        { id: ids.r100.id, status: 'confirmed', validTo: ids.r600.validFrom },
      ]),
    );
  });

  it('a replay changes nothing the second time', async () => {
    const { repo, ids } = await ledger();
    const reviewLog = memoryReviewLog();
    const actions = createLedgerActions(repo, { ...quiet, ...reviewing(), reviewLog });
    await actions.reviewDecision({ decisionId: ids.r600.id, verdict: 'confirm' });
    const settled = await statuses(repo);
    const edges = (await repo.exportAll()).edges.length;
    const again = await actions.reviewDecision({ decisionId: ids.r600.id, verdict: 'confirm' });
    expect(again.decision.status).toBe('confirmed');
    expect(await statuses(repo)).toEqual(settled);
    expect((await repo.exportAll()).edges).toHaveLength(edges);
    expect(reviewLog.entries).toHaveLength(1);
  });

  it('an opposite verdict after the dispute is settled is refused without a change', async () => {
    const { repo, ids } = await ledger();
    const reviewLog = memoryReviewLog();
    const actions = createLedgerActions(repo, { ...quiet, ...reviewing(), reviewLog });
    await actions.reviewDecision({ decisionId: ids.r600.id, verdict: 'confirm' });
    const settled = await statuses(repo);
    const reject = await actions.reviewDecision({ decisionId: ids.r600.id, verdict: 'reject' });
    expect(reject.decision.status).toBe('confirmed');
    const keepOld = await actions.reviewDecision({ decisionId: ids.r100.id, verdict: 'confirm' });
    expect(keepOld.decision.validTo).toBe(ids.r600.validFrom);
    expect(await statuses(repo)).toEqual(settled);
    expect(reviewLog.entries).toHaveLength(1);
    expect((await repo.current(ids.rate.id)).map((d) => d.choice)).toEqual(['600 requests per minute']);
  });

  it('two reviewers settling one dispute at once: one verdict wins, the subject keeps one answer', async () => {
    const { repo, ids } = await ledger();
    const reviewLog = memoryReviewLog();
    const reviewLock = memoryReviewLock();
    const asha = createLedgerActions(repo, { ...quiet, reviewer: 'acct-asha', reviewLog, reviewLock });
    const ben = createLedgerActions(repo, { ...quiet, reviewer: 'acct-ben', reviewLog, reviewLock });
    await Promise.all([
      asha.reviewDecision({ decisionId: ids.r600.id, verdict: 'confirm' }),
      ben.reviewDecision({ decisionId: ids.r100.id, verdict: 'confirm' }),
    ]);
    expect(reviewLog.entries).toHaveLength(1);
    expect(await repo.current(ids.rate.id)).toHaveLength(1);
    expect(reviewLock.held.size).toBe(0);
  });

  it('a dispute someone else is reviewing right now is left alone', async () => {
    const { repo, ids } = await ledger();
    const reviewLog = memoryReviewLog();
    const reviewLock = memoryReviewLock();
    await reviewLock.acquire([ids.r600.id, ids.r100.id].sort().join(':'));
    const actions = createLedgerActions(repo, { ...quiet, reviewer: 'acct-ben', reviewLog, reviewLock });
    const out = await actions.reviewDecision({ decisionId: ids.r100.id, verdict: 'confirm' });
    expect(out.decision.status).toBe('confirmed');
    expect((await repo.getDecision(ids.r600.id))?.status).toBe('proposed');
    expect(reviewLog.entries).toEqual([]);
  });

  it('releases the lock when a review fails part way', async () => {
    const { repo, ids } = await ledger();
    const reviewLock = memoryReviewLock();
    const broken = memoryReviewLog();
    broken.append = async () => {
      throw new Error('kvs down');
    };
    const actions = createLedgerActions(repo, { ...quiet, reviewer: 'acct-asha', reviewLog: broken, reviewLock });
    await expect(actions.reviewDecision({ decisionId: ids.r600.id, verdict: 'confirm' })).rejects.toThrow('kvs down');
    expect(reviewLock.held.size).toBe(0);
  });

  it('storage refusing the lock leaves the ledger untouched (re-audit R02)', async () => {
    const { repo, ids } = await ledger();
    const reviewLog = memoryReviewLog();
    const reviewLock = { acquire: async () => { throw new Error('review: storage is unavailable, so nothing was changed'); }, release: vi.fn(async () => {}) };
    const asha = createLedgerActions(repo, { ...quiet, reviewer: 'acct-asha', reviewLog, reviewLock });
    const ben = createLedgerActions(repo, { ...quiet, reviewer: 'acct-ben', reviewLog, reviewLock });
    const results = await Promise.allSettled([
      asha.reviewDecision({ decisionId: ids.r600.id, verdict: 'confirm' }),
      ben.reviewDecision({ decisionId: ids.r100.id, verdict: 'confirm' }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(reviewLog.entries).toEqual([]);
    expect(reviewLock.release).not.toHaveBeenCalled();
    expect((await repo.current(ids.rate.id)).map((d) => d.choice).sort()).toEqual(['100 requests per minute', '600 requests per minute']);
  });

  it('a reviewer who cannot open the decision a replacement would close cannot confirm it (re-audit R02)', async () => {
    const { repo, ids } = await ledger(); // Redis comes from a Jira comment
    const dynamo = await repo.insertDecision({
      subjectId: ids.sessions.id, choice: 'DynamoDB', rationale: 'r', quote: 'We use DynamoDB.', ownerAri: null, confidence: 0.62,
      status: 'proposed', validFrom: '2026-12-10T00:00:00.000Z',
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 2, url: 'https://x/wiki/p/1', title: 'ADR-001' },
    });
    await applyLabels(repo, dynamo, [ids.redis], [{ existingId: ids.redis.id, relation: 'SUPERSEDES', confidence: 0.99 }]);
    const pageOnly: CanView = async (ari) => ari.startsWith('ari:cloud:confluence');
    const reviewLog = memoryReviewLog();
    const actions = createLedgerActions(repo, { canView: pageOnly, blast: quiet.blast, reviewer: 'acct-ben', reviewLog, reviewLock: memoryReviewLock() });
    await expect(actions.reviewDecision({ decisionId: dynamo.id, verdict: 'confirm' })).rejects.toThrow(/not visible/);
    expect((await repo.getDecision(ids.redis.id))?.validTo).toBeNull();
    expect((await repo.getDecision(dynamo.id))?.status).toBe('proposed');
    expect(reviewLog.entries).toEqual([]);
  });

  it('a confirm cut off part way is finished by confirming again (re-audit R03)', async () => {
    const { repo, ids } = await ledger();
    const dynamo = await repo.insertDecision({
      subjectId: ids.sessions.id, choice: 'DynamoDB', rationale: 'r', quote: 'We use DynamoDB.', ownerAri: null, confidence: 0.62,
      status: 'proposed', validFrom: '2026-12-10T00:00:00.000Z',
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 2, url: 'https://x/wiki/p/1', title: 'ADR-001' },
    });
    await applyLabels(repo, dynamo, [ids.redis], [{ existingId: ids.redis.id, relation: 'SUPERSEDES', confidence: 0.99 }]);
    const reviewLog = memoryReviewLog();
    const actions = createLedgerActions(repo, { ...quiet, reviewer: 'acct-asha', reviewLog, reviewLock: memoryReviewLock() });
    const close = repo.closeValidity.bind(repo);
    const spy = vi.spyOn(repo, 'closeValidity').mockImplementationOnce(async () => { throw new Error('sql: connection reset'); });
    await expect(actions.reviewDecision({ decisionId: dynamo.id, verdict: 'confirm' })).rejects.toThrow('connection reset');
    expect((await repo.current(ids.sessions.id)).map((d) => d.choice).sort()).toEqual(['DynamoDB', 'Redis']);
    spy.mockImplementation(close);
    await actions.reviewDecision({ decisionId: dynamo.id, verdict: 'confirm' });
    expect((await repo.current(ids.sessions.id)).map((d) => d.choice)).toEqual(['DynamoDB']);
    expect((await repo.getDecision(ids.redis.id))?.validTo).toBe(dynamo.validFrom);
    expect(reviewLog.entries).toHaveLength(1);
    // A third confirm changes nothing.
    await actions.reviewDecision({ decisionId: dynamo.id, verdict: 'confirm' });
    expect(reviewLog.entries).toHaveLength(1);
  });

  it('a reviewer who cannot open the other side of a dispute cannot settle it', async () => {
    const { repo } = await ledger();
    const sla = await repo.createSubject('support response time');
    const base = { rationale: 'r', ownerAri: null, confidence: 0.9 } as const;
    const hidden = await repo.insertDecision({
      ...base,
      subjectId: sla.id,
      choice: '4 hours',
      quote: 'We answer in 4 hours.',
      status: 'confirmed',
      validFrom: '2026-10-01T00:00:00.000Z',
      source: { ari: COMMENT, containerAri: ISSUE, kind: 'jira-comment', version: null, url: 'https://x/browse/L-3', title: 'L-3' },
    });
    const open = await repo.insertDecision({
      ...base,
      subjectId: sla.id,
      choice: '1 hour',
      quote: 'We answer in 1 hour.',
      status: 'proposed',
      validFrom: '2026-12-01T00:00:00.000Z',
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 3, url: 'https://x/wiki/p/1', title: 'ADR-001' },
    });
    await repo.addEdge({ fromId: open.id, toId: hidden.id, type: 'CONTRADICTS', classifiedBy: 'llm', confidence: 0.9 });
    const pageOnly: CanView = async (ari) => ari.startsWith('ari:cloud:confluence');
    const reviewLog = memoryReviewLog();
    const actions = createLedgerActions(repo, { canView: pageOnly, blast: quiet.blast, reviewer: 'acct-ben', reviewLog, reviewLock: memoryReviewLock() });
    await expect(actions.reviewDecision({ decisionId: open.id, verdict: 'confirm' })).rejects.toThrow(/not visible/);
    expect((await repo.getDecision(hidden.id))?.validTo).toBeNull();
    expect((await repo.getDecision(open.id))?.status).toBe('proposed');
    expect(reviewLog.entries).toEqual([]);
  });
});

describe('Decision Map review recovery', () => {
  async function fixture(relation: 'CONTRADICTS' | 'SUPERSEDES') {
    const { review } = await import('../src/ui/review');
    const { repo, ids } = await ledger();
    const deps = { ...reviewing(), canView: allowAll, blast: async () => ({ items: [], incomplete: false }) };
    const older = relation === 'CONTRADICTS' ? ids.r100 : ids.redis;
    const stalePage = 'ari:cloud:confluence:c1:page/2';
    const proposal = relation === 'CONTRADICTS' ? ids.r600 : await repo.insertDecision({
      subjectId: ids.sessions.id, choice: 'DynamoDB', rationale: 'r', quote: 'We use DynamoDB.', ownerAri: null,
      confidence: 0.62, status: 'proposed', validFrom: '2026-12-10T00:00:00.000Z',
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 2, url: 'https://x/wiki/p/1', title: 'ADR-001' },
    });
    if (relation === 'SUPERSEDES') {
      await applyLabels(repo, proposal, [older], [{ existingId: older.id, relation, confidence: 0.99 }]);
      // An older page without the new proposal would otherwise qualify for a draft.
      await repo.addSource(ids.postgres.id, {
        ari: stalePage, containerAri: stalePage, kind: 'confluence-page', version: 1, url: 'https://x/wiki/p/2', title: 'ADR-002',
      });
    }
    // Each click gets a fresh action layer, just like a new resolver invocation.
    const confirm = () => review(proposal.id, 'confirm', createLedgerActions(repo, deps), async () => new Map());
    const timeline = () => repo.timeline(proposal.subjectId);
    const original = await timeline();
    const retryAndUndo = async () => {
      await expect(confirm()).resolves.toMatchObject({ verdict: 'confirm', decision: { id: proposal.id, status: 'confirmed' } });
      expect((await repo.current(proposal.subjectId)).map((d) => d.id)).toEqual([proposal.id]);
      expect((await repo.getDecision(older.id))?.validTo).toBe(proposal.validFrom);
      expect(await confirm()).toBeNull();
      expect(deps.reviewLog.entries).toHaveLength(1);
      expect(deps.reviewLog.entries[0]).toMatchObject({
        reviewer: deps.reviewer, decisionId: proposal.id, verdict: 'confirm',
        before: expect.arrayContaining([
          { id: proposal.id, status: 'proposed', validTo: null },
          { id: older.id, status: 'confirmed', validTo: null },
        ]),
      });
      await undoReviews(repo, deps.reviewLog);
      expect(await timeline()).toEqual(original);
    };
    return { repo, ...deps, confirm, retryAndUndo, timeline, original, ids, proposal, stalePage, layer: createLedgerActions(repo, deps) };
  }

  it('does not approve both sides of an interrupted replacement before a retry', async () => {
    const { repo, confirm, layer, retryAndUndo, ids, proposal, stalePage } = await fixture('SUPERSEDES');
    const subject = ids.sessions.canonicalName;
    vi.spyOn(repo, 'closeValidity').mockRejectedValueOnce(new Error('lost connection'));
    await expect(confirm()).rejects.toThrow('lost connection');
    const answer = await layer.getCurrentDecision({ subject });
    expect.soft(answer.current.map((d) => d.id)).toEqual([ids.redis.id]);
    const map = (await layer.listSubjects({})).subjects.find((s) => s.subject.id === ids.sessions.id);
    expect.soft(map?.current.map((d) => d.id)).toEqual([ids.redis.id]);
    const history = await layer.getDecisionHistory({ subject });
    expect.soft(history.decisions.find((d) => d.id === proposal.id)?.status).toBe('proposed');
    const page = await layer.getDecisionsForContent({ ari: PAGE });
    expect.soft(page.items.find((i) => i.decision.id === proposal.id)?.state).toBe('pending-review');
    await expect.soft(layer.draftPageUpdate({ decisionId: proposal.id, pageAri: stalePage, post: false })).rejects.toThrow();
    const approved = [];
    for (const choice of ['Redis', 'DynamoDB']) {
      const { findings } = await layer.checkConflicts({ plan: 'Use ' + choice + ' for session storage.' });
      if (findings.some((f) => f.verdict === 'agrees')) approved.push(choice);
    }
    expect.soft(approved).not.toContain('DynamoDB');
    await retryAndUndo();
  });

  it('can finish saving a review after a later decision replaces its winner', async () => {
    const { getReviewQueue } = await import('../src/ui/review');
    const { repo, confirm, layer, reviewLog, proposal } = await fixture('CONTRADICTS');
    vi.spyOn(reviewLog, 'append').mockRejectedValueOnce(new Error('log down'));
    await expect(confirm()).rejects.toThrow('log down');
    const latest = await repo.insertDecision({
      subjectId: proposal.subjectId, choice: '900 requests per minute', rationale: 'r',
      quote: 'Use 900 instead.', ownerAri: null, confidence: 0.95, status: 'confirmed',
      validFrom: '2026-12-18T00:00:00.000Z',
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 2, url: 'https://x/wiki/p/1', title: 'ADR-001' },
    });
    const winner = (await repo.getDecision(proposal.id))!;
    await applyLabels(repo, latest, [winner], [{ existingId: winner.id, relation: 'SUPERSEDES', confidence: 0.99 }]);
    const standing = async () => (await layer.getCurrentDecision({ subject: 'public API rate limit' })).current.map((d) => d.id);
    expect(await standing()).toEqual([latest.id]);
    await expect(confirm()).resolves.toBeNull();
    expect(await standing()).toEqual([latest.id]);
    expect((await repo.current(proposal.subjectId)).map((d) => d.id)).toEqual([latest.id]);
    expect(reviewLog.entries.filter((e) => e.decisionId === winner.id)).toHaveLength(1);
    expect((await getReviewQueue(layer)).entries.some((e) => e.decision.id === winner.id)).toBe(false);
  });

  it('does not treat an unexplained change to the winner as a later supersession', async () => {
    const { repo, confirm, reviewLog, proposal, timeline } = await fixture('CONTRADICTS');
    vi.spyOn(reviewLog, 'append').mockRejectedValueOnce(new Error('log down'));
    await expect(confirm()).rejects.toThrow('log down');
    await repo.closeValidity(proposal.id, '2026-12-18T00:00:00.000Z');
    const changed = await timeline();
    await expect(confirm()).rejects.toThrow(/changed during review/);
    expect(await timeline()).toEqual(changed);
    expect(reviewLog.entries).toEqual([]);
    expect(await reviewLog.pending(proposal.subjectId)).toBeDefined();
  });

  it('never tells the Map a busy dispute was confirmed', async () => {
    const { confirm, reviewLock, reviewLog, timeline, original } = await fixture('CONTRADICTS');
    vi.spyOn(reviewLock, 'acquire').mockResolvedValueOnce(null);
    await expect(confirm()).rejects.toThrow(/busy|in progress|try again/i);
    expect(await timeline()).toEqual(original);
    expect(reviewLog.entries).toEqual([]);
  });

  it.each(['SUPERSEDES', 'CONTRADICTS'] as const)('retries an interrupted %s from the Map and undoes the entire review', async (relation) => {
    const { repo, confirm, retryAndUndo } = await fixture(relation);
    vi.spyOn(repo, 'closeValidity').mockRejectedValueOnce(new Error('connection reset'));
    await expect(confirm()).rejects.toThrow('connection reset');
    await retryAndUndo();
  });

  it('recovers a failed log write from the Map and keeps the original undo snapshot', async () => {
    const { reviewLog, confirm, retryAndUndo, layer, ids } = await fixture('CONTRADICTS');
    const subject = ids.rate.canonicalName;
    const disputed = await layer.getCurrentDecision({ subject });
    const history = await layer.getDecisionHistory({ subject });
    expect(disputed.contested).toBe(true);
    vi.spyOn(reviewLog, 'append').mockRejectedValueOnce(new Error('kvs down'));
    await expect(confirm()).rejects.toThrow('kvs down');
    expect.soft(await layer.getCurrentDecision({ subject })).toEqual(disputed);
    expect.soft(await layer.getDecisionHistory({ subject })).toEqual(history);
    const map = (await layer.listSubjects({})).subjects.find((s) => s.subject.id === ids.rate.id);
    expect.soft(map?.contested).toBe(true);
    const page = await layer.getDecisionsForContent({ ari: PAGE });
    expect.soft(page.items.find((i) => i.decision.id === ids.r600.id)?.state).toBe('contested');
    await retryAndUndo();
  });

  it('offers only the original verdict after a reload, even if the edge was already written', async () => {
    const { getReviewQueue } = await import('../src/ui/review');
    const { repo, layer, proposal, confirm, retryAndUndo, reviewLog } = await fixture('CONTRADICTS');
    const insert = repo.addEdge.bind(repo);
    vi.spyOn(repo, 'addEdge').mockImplementationOnce(async (input, id) => {
      await insert(input, id);
      throw new Error('lost reply');
    });
    await expect(confirm()).rejects.toThrow('lost reply');
    expect((await getReviewQueue(layer)).entries).toMatchObject([{ decision: { id: proposal.id }, resume: 'confirm' }]);
    await expect(layer.reviewDecision({ decisionId: proposal.id, verdict: 'reject' })).rejects.toThrow();
    expect(reviewLog.entries).toHaveLength(0);
    await retryAndUndo();
  });

  it('does not begin changing the ledger when the snapshot cannot be saved', async () => {
    const { confirm, timeline, original, reviewLog } = await fixture('CONTRADICTS');
    vi.spyOn(reviewLog, 'begin').mockRejectedValueOnce(new Error('storage down'));
    await expect(confirm()).rejects.toThrow('storage down');
    expect(await timeline()).toEqual(original);
  });

  it('keeps the original dispute locked after closing the rival, and rechecks access on retry', async () => {
    const { getReviewQueue } = await import('../src/ui/review');
    const { repo, ids, confirm, reviewLock, reviewLog, retryAndUndo } = await fixture('CONTRADICTS');
    vi.spyOn(reviewLog, 'append').mockRejectedValueOnce(new Error('try later'));
    await expect(confirm()).rejects.toThrow('try later');
    const key = [ids.r100.id, ids.r600.id].sort().join(':');
    const token = await reviewLock.acquire(key);
    await expect(confirm()).rejects.toThrow(/in progress/);
    await reviewLock.release(key, token!);
    const restricted = createLedgerActions(repo, { reviewLock, reviewLog, reviewer: 'other', canView: async () => false });
    expect((await getReviewQueue(restricted)).entries).toEqual([]);
    await expect(restricted.reviewDecision({ decisionId: ids.r600.id, verdict: 'confirm' })).rejects.toThrow();
    expect(reviewLog.entries).toEqual([]);
    await retryAndUndo();
  });

  it('hides a pending recovery from someone who lost access to the predecessor', async () => {
    const { getReviewQueue } = await import('../src/ui/review');
    const { repo, confirm, proposal, reviewLog, reviewLock, retryAndUndo } = await fixture('SUPERSEDES');
    vi.spyOn(reviewLog, 'append').mockRejectedValueOnce(new Error('try later'));
    await expect(confirm()).rejects.toThrow('try later');
    const restricted = createLedgerActions(repo, { reviewLock, reviewLog, reviewer: 'other', canView: async (ari) => ari !== COMMENT });
    const queue = await getReviewQueue(restricted);
    expect(queue.entries.some((e) => e.decision.id === proposal.id)).toBe(false);
    await expect(restricted.reviewDecision({ decisionId: proposal.id, verdict: 'confirm' })).rejects.toThrow(/not visible/);
    expect(reviewLog.entries).toHaveLength(0);
    await retryAndUndo();
  });
});

describe('rate limits after review', () => {
  it.each([
    [100, 100, 'agrees'],
    [100, 600, 'no match'],
    [100, 900, 'no match'],
    [600, 100, 'conflicts'],
    [600, 600, 'agrees'],
    [600, 900, 'no match'],
  ] as const)('after keeping %i, check a plan for %i requests per minute', async (chosen, planned, expected) => {
    const { review } = await import('../src/ui/review');
    const repo = new LedgerRepo({ db: createSqliteExecutor() });
    const subject = await repo.createSubject('public API rate limit');
    const add = (choice: string, validFrom: string, status: 'confirmed' | 'proposed') =>
      repo.insertDecision({
        subjectId: subject.id, choice, validFrom, status, confidence: 0.95, ownerAri: null,
        rationale: 'Partner quota', quote: choice,
        source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/wiki/p/1', title: 'API' },
      });
    // Exact choices and dates in seed/recorded/ledger.json.
    const older = await add('100 requests per minute per customer', '2026-10-12T00:00:00.000Z', 'confirmed');
    const newer = await add('600 requests a minute for every customer', '2026-12-03T00:00:00.000Z', 'proposed');
    await repo.addEdge({ fromId: newer.id, toId: older.id, type: 'CONTRADICTS', classifiedBy: 'llm', confidence: 0.99 });
    const actions = createLedgerActions(repo, {
      ...reviewing(), canView: allowAll, blast: async () => ({ items: [], incomplete: false }),
    });
    const winner = chosen === 600 ? newer : older;
    await review(winner.id, 'confirm', actions, async () => new Map());
    const answer = await actions.getCurrentDecision({ subject: subject.canonicalName });
    expect(answer.current.map((d) => d.id)).toEqual([winner.id]);
    const plan = 'Set the public API rate limit to ' + planned + ' requests per minute per customer.';
    const site = checkPlan(plan, { ['rate-' + chosen]: 'keep' }).find((f) => f.subject === subject.canonicalName);
    expect(site?.verdict).toBe(expected === 'agrees' ? 'fits' : expected === 'conflicts' ? 'replaced' : 'related');
    for (const subjects of [undefined, [subject.canonicalName]]) {
      const { findings } = await actions.checkConflicts({ plan, subjects });
      const verdicts = findings.map((f) => f.verdict);
      expect.soft(verdicts).toEqual(expected === 'no match' ? [] : [expected]);
    }
  });

  it.each([
    ['600 requests a minute', 'agrees', 'fits'],
    ['600 requests/minute', 'agrees', 'fits'],
    ['100 requests a minute', 'conflicts', 'replaced'],
    ['600 requests per hour', null, 'related'],
    ['1,600 requests per minute', null, 'related'],
    ['900 requests per minute for 600 customers', null, 'related'],
    ['600 requests per minute or 900 requests per minute', null, 'related'],
    ['900 requests per minute, not 600 requests per minute', null, 'related'],
  ] as const)('checks the whole rate in the ledger, sample and playground for %s', async (rate, verdict, site) => {
    const { actions, ids } = await ledger();
    const mock = createMockActions();
    const plan = 'Set the public API rate limit to ' + rate + '.';
    for (const [layer, decisionId] of [[actions, ids.r600.id], [mock, MOCK_IDS.rateLimit600]] as const) {
      await layer.reviewDecision({ decisionId, verdict: 'confirm' });
      const { findings } = await layer.checkConflicts({ plan });
      expect.soft(findings.map((f) => f.verdict)).toEqual(verdict ? [verdict] : []);
    }
    expect(checkPlan(plan, { 'rate-600': 'keep' })[0]?.verdict).toBe(site);
  });
});

describe('posting a reviewed correction', () => {
  async function correction(canView: CanView = allowAll) {
    const { updatePage } = await import('../src/ui/review');
    const { repo, ids } = await ledger();
    const postPageComment = vi.fn(async () => ({ url: null }));
    const pageVersion = vi.fn(async () => 1);
    const actions = createLedgerActions(repo, { ...reviewing(), canView, postPageComment, pageVersion });
    const request = { subject: 'session storage', decisionId: ids.postgres.id, pageAri: PAGE };
    const call = (post: boolean, previewId?: string) =>
      updatePage({ ...request, post, previewId }, actions, false, async () => repo.pageRevisions([PAGE]));
    const change = async (relation: 'SUPERSEDES' | 'CONTRADICTS') => {
      const next = await repo.insertDecision({
        subjectId: ids.sessions.id, choice: 'DynamoDB', rationale: 'r', quote: 'Use DynamoDB.',
        status: 'confirmed', validFrom: '2026-12-18T00:00:00.000Z', confidence: 0.99, ownerAri: null,
        source: { ari: COMMENT + '1', containerAri: ISSUE, kind: 'jira-comment', version: null, url: 'https://x/browse/L-3', title: 'L-3' },
      });
      await applyLabels(repo, next, [ids.redis], [{ existingId: ids.redis.id, relation, confidence: 0.99 }]);
    };
    return { call, change, postPageComment, actions, repo, ids, pageVersion };
  }

  it('requires a new preview when the replacement changed between clicks', async () => {
    const { call, change, postPageComment } = await correction();
    const first = await call(false);
    expect(first?.draft).toContain('Redis');
    expect(postPageComment).not.toHaveBeenCalled();
    await change('SUPERSEDES');
    const fresh = await call(true, first?.previewId);
    expect(fresh?.draft).toContain('DynamoDB');
    expect(fresh?.posted).toBe(false);
    expect(postPageComment).not.toHaveBeenCalled();
    expect((await call(true, fresh?.previewId))?.posted).toBe(true);
    expect(postPageComment).toHaveBeenCalledExactlyOnceWith('1', draftToStorage(fresh!.draft));
  });

  it('requires an approved preview and a checked revision even when the draft stays identical', async () => {
    const { call, repo, ids, postPageComment, pageVersion } = await correction();
    const first = await call(true);
    expect(first?.posted).toBe(false);
    pageVersion.mockResolvedValue(2);
    await expect(call(true, first?.previewId)).rejects.toThrow(/version/);
    await repo.addSource(ids.postgres.id, { ...ids.postgres.sources[0], version: 2 });
    await repo.recordPageRevision(PAGE, 2, 'stated');
    const refreshed = await call(true, first?.previewId);
    expect(refreshed).toMatchObject({ draft: first?.draft, posted: false });
    expect(refreshed?.previewId).not.toBe(first?.previewId);
    expect(postPageComment).not.toHaveBeenCalled();
    expect((await call(true, refreshed?.previewId))?.posted).toBe(true);
    expect(postPageComment).toHaveBeenCalledTimes(1);
  });

  it('rechecks the winner after waiting for Confluence', async () => {
    const { call, change, pageVersion, postPageComment } = await correction();
    const preview = await call(false);
    pageVersion.mockImplementationOnce(async () => {
      await change('SUPERSEDES');
      return 1;
    });
    await expect(call(true, preview?.previewId)).rejects.toThrow(/current/);
    expect(postPageComment).not.toHaveBeenCalled();
  });

  it('rechecks access to the decision source on the second click', async () => {
    let allowed = true;
    const { call, postPageComment } = await correction(async (ari) => allowed || ari !== COMMENT);
    const preview = await call(false);
    expect(preview?.draft).toContain('Redis');
    allowed = false;
    expect(await call(true, preview?.previewId)).toBeNull();
    expect(postPageComment).not.toHaveBeenCalled();
  });

  it('blocks posting even if the viewer cannot see the new rival', async () => {
    const { call, change, postPageComment } = await correction(async (ari) => ari !== COMMENT + '1');
    const first = await call(false);
    await change('CONTRADICTS');
    await expect(call(true, first?.previewId)).rejects.toThrow('draftPageUpdate: decision is unresolved');
    expect(postPageComment).not.toHaveBeenCalled();
  });

  it('does not present a disputed replacement as a settled correction', async () => {
    const { call, change, postPageComment, actions, ids } = await correction();
    const first = await call(false);
    await change('CONTRADICTS');
    expect((await actions.getCurrentDecision({ subject: 'session storage' })).contested).toBe(true);
    expect(await call(false)).toBeNull();
    expect(await call(true, first?.previewId)).toBeNull();
    await expect(actions.draftPageUpdate({ decisionId: ids.redis.id, pageAri: PAGE })).rejects.toThrow(/unresolved/);
    expect(postPageComment).not.toHaveBeenCalled();
  });
});

describe('recovering a historical review', () => {
  it.each([false, true])('recovers a missing review edge after the winner is itself replaced (lost reply: %s)', async (lostReply) => {
    const { review, getReviewQueue } = await import('../src/ui/review');
    const { repo, ids } = await ledger();
    const deps = { ...reviewing(), canView: allowAll };
    const confirm = (reviewer: string) =>
      review(ids.r600.id, 'confirm', createLedgerActions(repo, { ...deps, reviewer }), async () => new Map());
    const insert = repo.addEdge.bind(repo);
    const addEdge = vi.spyOn(repo, 'addEdge').mockRejectedValueOnce(new Error('write timeout'));
    await expect(confirm(deps.reviewer)).rejects.toThrow('write timeout');
    const reservedId = (await deps.reviewLog.pending(ids.rate.id))?.edgesAdded[0];
    expect(reservedId).toBeDefined();
    const latest = await repo.insertDecision({
      subjectId: ids.rate.id, choice: '900 requests per minute', rationale: 'r', quote: 'Use 900 instead.',
      ownerAri: null, confidence: 0.95, status: 'confirmed', validFrom: '2026-12-18T00:00:00.000Z',
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 2, url: 'https://x/wiki/p/1', title: 'ADR-001' },
    });
    const winner = (await repo.getDecision(ids.r600.id))!;
    await applyLabels(repo, latest, [winner], [{ existingId: winner.id, relation: 'SUPERSEDES', confidence: 0.99 }]);
    const layer = createLedgerActions(repo, deps);
    const current = async () => (await layer.getCurrentDecision({ subject: ids.rate.canonicalName })).current.map((d) => d.id);
    expect(await current()).toEqual([latest.id]);
    if (lostReply) {
      addEdge.mockImplementationOnce(async (input, id) => {
        await insert(input, id);
        throw new Error('lost reply');
      });
      await expect(confirm('acct-ben')).rejects.toThrow('lost reply');
      expect(await current()).toEqual([latest.id]);
      expect(deps.reviewLog.entries).toHaveLength(0);
    }
    await confirm('acct-ben');
    expect(await current()).toEqual([latest.id]);
    expect((await repo.current(ids.rate.id)).map((d) => d.id)).toEqual([latest.id]);
    const human = (await repo.timeline(ids.rate.id)).edges.filter((e) => e.classifiedBy === 'human');
    expect(human).toMatchObject([{ id: reservedId, fromId: winner.id, toId: ids.r100.id, type: 'SUPERSEDES' }]);
    expect(deps.reviewLog.entries).toMatchObject([
      { reviewer: deps.reviewer, decisionId: winner.id, verdict: 'confirm', edgesAdded: [reservedId] },
    ]);
    expect(await deps.reviewLog.pending(ids.rate.id)).toBeUndefined();
    expect((await getReviewQueue(layer)).entries.some((e) => e.decision.id === winner.id)).toBe(false);
  });
});

describe('20 Dec follow-up: plan evidence', () => {
  async function recordedPair(orders: boolean) {
    const { review } = await import('../src/ui/review');
    const { default: recorded } = await import('../seed/recorded/ledger.json');
    const repo = new LedgerRepo({ db: createSqliteExecutor() });
    const subject = orders
      ? await repo.createSubject('how long we keep orders', ['order retention', 'keep orders'])
      : await repo.createSubject('public API rate limit');
    const add = (n: number, status: 'confirmed' | 'proposed') => {
      const prefix = orders ? 'keep orders for ' + n + ' years' : n + ' requests';
      const d = recorded.decisions.find((d) => d.choice.startsWith(prefix))!;
      return repo.insertDecision({
        subjectId: subject.id, choice: d.choice, validFrom: d.validFrom, rationale: d.rationale, quote: d.quote,
        status, confidence: d.confidence, ownerAri: null,
        source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/wiki/p/1', title: subject.canonicalName },
      });
    };
    const older = await add(orders ? 7 : 100, 'confirmed');
    const newer = await add(orders ? 2 : 600, 'proposed');
    await repo.addEdge({ fromId: newer.id, toId: older.id, type: 'CONTRADICTS', classifiedBy: 'llm', confidence: 0.8 });
    const layer = createLedgerActions(repo, {
      ...reviewing(), canView: allowAll, blast: async () => ({ items: [], incomplete: false }),
    });
    return { older, newer, layer, subject, review };
  }

  it.each([
    [7, '7 years', 'agrees'],
    [7, '2 years', null],
    [2, '2 years', 'agrees'],
    [2, '7 years', 'conflicts'],
    [2, '10 years', null],
    [2, '2 days', null],
    [2, 'two years', 'agrees'],
    [2, '12 years', null],
  ] as const)('kept %i years, check %s', async (kept, term, expected) => {
    const { older, newer, layer, subject, review } = await recordedPair(true);
    const chosen = kept === 7 ? older : newer;
    await review(chosen.id, 'confirm', layer, async () => new Map());
    const current = await layer.getCurrentDecision({ subject: subject.canonicalName });
    expect(current.current.map((d) => d.id)).toEqual([chosen.id]);
    const mock = createMockActions({ ledger: createSeedLedger() });
    const decisionId = 'orders-' + kept + '-years';
    await mock.reviewDecision({ decisionId, verdict: 'confirm' });
    const plan = 'Keep orders for ' + term + '.';
    for (const app of [layer, mock]) {
      const { findings } = await app.checkConflicts({ plan });
      expect.soft(findings.map((f) => f.verdict)).toEqual(expected ? [expected] : []);
    }
    const site = checkPlan(plan, { [decisionId]: 'keep' }).find((f) => f.subject === subject.canonicalName);
    expect.soft(site?.verdict).toBe(expected === 'agrees' ? 'fits' : expected === 'conflicts' ? 'replaced' : 'related');
  });

  it.each([
    ['Set the public API rate limit to 600 requests per minute per customer.', 'agrees'],
    ['Set the public API rate limit to 600 requests per minute globally across all customers.', null],
    ['Set the public API rate limit to 600 requests per minute per IP address.', null],
    ['Replace the public API rate limit of 600 requests per minute with 900 requests per minute.', null],
    ['Set the public API rate limit to 900 requests per minute and cap internal traffic at 600 requests per minute.', null],
    ['Set the public API rate limit to 900 requests per minute. The backup worker sends 600 requests per minute.', null],
    ['Set the public API rate limit to 900 requests per minute. Set the internal API rate limit to 600 requests per minute.', null],
    ['The public API rate limit was 600 requests per minute but is now 900 requests per minute.', null],
    ['The public API rate limit was 100 requests per minute but is now 600 requests per minute.', 'agrees'],
  ] as const)('bind rates to scope and time: %s', async (plan, expected) => {
    const { newer, layer, review } = await recordedPair(false);
    await review(newer.id, 'confirm', layer, async () => new Map());
    const mock = createMockActions({ ledger: createSeedLedger() });
    await mock.reviewDecision({ decisionId: 'rate-600', verdict: 'confirm' });
    for (const app of [layer, mock]) {
      const { findings } = await app.checkConflicts({ plan });
      expect.soft(findings.map((f) => f.verdict)).toEqual(expected ? [expected] : []);
    }
    expect.soft(checkPlan(plan, { 'rate-600': 'keep' })[0]?.verdict).toBe(expected ? 'fits' : 'related');
  });
});

describe('20 Dec follow-up: overlapping reviews and reconciliation', () => {
  const nextRate = (repo: LedgerRepo, subjectId: string) => repo.insertDecision({
    subjectId, choice: '900 requests per minute', rationale: 'r', quote: 'Use 900 instead.',
    ownerAri: null, confidence: 0.95, status: 'confirmed', validFrom: '2026-12-18T00:00:00.000Z',
    source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 2, url: 'https://x/wiki/p/1', title: 'API' },
  });

  it('does not reject 600 when keeping 100 on the 900 card', async () => {
    const { review, getReviewQueue } = await import('../src/ui/review');
    const { repo, ids, actions } = await ledger();
    const latest = await nextRate(repo, ids.rate.id);
    await applyLabels(repo, latest, [ids.r100], [{ existingId: ids.r100.id, relation: 'CONTRADICTS', confidence: 0.99 }]);
    const queue = await getReviewQueue(actions);
    const card = queue.entries.find((e) => e.decision.id === latest.id)!;
    expect(card.conflictsWith?.id).toBe(ids.r100.id);
    const keep = (rivalId?: string) => review(ids.r100.id, 'confirm', actions, async () => new Map(), {
      rivalId, resume: false, replaces: [],
    });
    expect.soft(await keep()).toBeNull(); // ambiguous legacy tab
    const result = await keep(latest.id);
    expect(result?.dropped.map((d) => d.decision.id)).toEqual([latest.id]);
    expect(await keep(latest.id)).toBeNull(); // stale tab must not target the remaining card
    expect((await repo.getDecision(ids.r600.id))?.status).toBe('proposed');
    expect((await keep(ids.r600.id))?.dropped.map((d) => d.decision.id)).toEqual([ids.r600.id]);
  });

  it.each([true, false])('a proposed replacement cannot close 100 (reverse labels: %s)', async (reverse) => {
    const { getReviewQueue } = await import('../src/ui/review');
    const { repo, ids, actions } = await ledger();
    const latest = await nextRate(repo, ids.rate.id);
    const labels = [
      { existingId: ids.r100.id, relation: 'SUPERSEDES' as const, confidence: 0.99 },
      { existingId: ids.r600.id, relation: 'CONTRADICTS' as const, confidence: 0.99 },
    ];
    await applyLabels(repo, latest, [ids.r100, ids.r600], reverse ? labels.reverse() : labels);
    expect((await repo.getDecision(latest.id))?.status).toBe('proposed');
    expect((await repo.getDecision(ids.r100.id))?.validTo).toBeNull();
    const card = (await getReviewQueue(actions)).entries.find((e) => e.decision.id === latest.id);
    expect(card?.replaces.map((d) => d.id)).toEqual([ids.r100.id]);
    const click = { decisionId: latest.id, rivalId: ids.r600.id, verdict: 'confirm' as const, resume: false };
    expect(await actions.reviewForMap({ ...click, replaces: [] })).toBeNull();
    expect((await repo.getDecision(ids.r100.id))?.validTo).toBeNull();
    expect(await actions.reviewForMap({ ...click, replaces: [ids.r100.id] })).toMatchObject({ id: latest.id });
    expect((await repo.current(ids.rate.id)).map((d) => d.id)).toEqual([latest.id]);
  });

  it.each([false, true])('retry after the first close failed (900 supersedes both: %s)', async (both) => {
    const { review, getReviewQueue } = await import('../src/ui/review');
    const { reconcileSubject } = await import('../src/resolve/reconcile');
    const { fakeBudget } = await import('./helpers/fake-budget');
    const { repo, ids } = await ledger();
    const deps = { ...reviewing(), canView: allowAll, blast: async () => ({ items: [], incomplete: false }) };
    const layer = createLedgerActions(repo, deps);
    const confirm = () => review(ids.r600.id, 'confirm', layer, async () => new Map());
    vi.spyOn(repo, 'closeValidity').mockRejectedValueOnce(new Error('write timeout'));
    await expect(confirm()).rejects.toThrow('write timeout');
    const latest = await nextRate(repo, ids.rate.id);
    await reconcileSubject(ids.rate.id, {
      repo, budget: fakeBudget(),
      classify: async (_name, _incoming, existing) => ({
        tokens: 0,
        labels: existing.filter((d) => both || d.id === ids.r600.id)
          .map((d) => ({ existingId: d.id, relation: 'SUPERSEDES' as const, confidence: 0.99 })),
      }),
    });
    const approved = [];
    for (const n of [100, 900]) {
      const { findings } = await layer.checkConflicts({ plan: 'Set the public API rate limit to ' + n + ' requests per minute.' });
      if (findings.some((f) => f.verdict === 'agrees')) approved.push(n);
    }
    expect.soft(approved.length).toBeLessThan(2);
    await confirm();
    expect((await repo.current(ids.rate.id)).map((d) => d.id)).toEqual([latest.id]);
    expect((await repo.getDecision(ids.r100.id))?.validTo).toBe(both ? latest.validFrom : ids.r600.validFrom);
    expect(deps.reviewLog.entries).toMatchObject([{ reviewer: deps.reviewer, decisionId: ids.r600.id }]);
    expect((await repo.getDecision(latest.id))?.validTo).toBeNull();
    expect(await deps.reviewLog.pending(ids.rate.id)).toBeUndefined();
    expect((await getReviewQueue(layer)).entries.some((e) => e.resume && e.decision.id === ids.r600.id)).toBe(false);
    await undoReviews(repo, deps.reviewLog);
    expect((await repo.getDecision(ids.r600.id))?.validTo).toBe(latest.validFrom);
    if (both) expect((await repo.getDecision(ids.r100.id))?.validTo).toBe(latest.validFrom);
  });
});
