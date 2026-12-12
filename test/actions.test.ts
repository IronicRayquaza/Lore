import { describe, expect, it } from 'vitest';
import { ACTION_SCHEMAS } from '../packages/schema';
import { choiceWords, createLedgerActions } from '../src/actions';
import { LedgerRepo, type NewDecision } from '../src/ledger/repo';
import { createSqliteExecutor } from './helpers/sqlite-executor';

const PAGE = 'ari:cloud:confluence:c1:page/1';
const ISSUE = 'ari:cloud:jira:c1:issue/10';
const COMMENT = 'ari:cloud:jira:c1:issue-comment/10/20';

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

  return { repo, actions: createLedgerActions(repo), ids: { postgres, redis, r100, r600, sessions, rate } };
}

describe('real action layer', () => {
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

  it('drafts a page update without claiming to post it', async () => {
    const { actions, ids } = await ledger();
    const out = await actions.draftPageUpdate({ decisionId: ids.redis.id, pageAri: PAGE });
    expect(out).toMatchObject({ posted: false, commentUrl: null });
    expect(out.draft).toContain('Current decision (2026-11-20): Redis.');
    expect(ACTION_SCHEMAS.draftPageUpdate.output.parse(out)).toEqual(out);
  });

  it('picks the words that name a choice', () => {
    expect(choiceWords('Postgres full-text search')).toEqual(['postgres', 'full-text', 'search']);
    expect(choiceWords('After every merge')).toEqual(['merge']);
  });
});
