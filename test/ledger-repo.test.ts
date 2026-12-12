import { beforeEach, describe, expect, it } from 'vitest';
import { Decision as DecisionSchema, Edge as EdgeSchema, Subject as SubjectSchema } from '../packages/schema';
import { LedgerRepo, type NewDecision } from '../src/ledger/repo';
import { createSqliteExecutor } from './helpers/sqlite-executor';

const PAGE = 'ari:cloud:confluence:site-1:page/100';
const ISSUE = 'ari:cloud:jira:site-1:issue/200';
const COMMENT = 'ari:cloud:jira:site-1:issue-comment/201';

function makeRepo() {
  let id = 0;
  let clock = Date.parse('2026-12-12T00:00:00.000Z');
  return new LedgerRepo({
    db: createSqliteExecutor(),
    newId: () => `id-${String(++id).padStart(3, '0')}`,
    now: () => (clock += 1000),
  });
}

function decision(subjectId: string, overrides: Partial<NewDecision> = {}): NewDecision {
  return {
    subjectId,
    choice: 'Postgres for sessions',
    rationale: 'Already run Postgres; no new infra.',
    quote: 'We will keep sessions in Postgres.',
    ownerAri: 'ari:cloud:identity::user/abc',
    confidence: 0.9,
    status: 'confirmed',
    validFrom: '2026-09-01T10:00:00.000Z',
    source: {
      ari: PAGE,
      containerAri: PAGE,
      kind: 'confluence-page',
      version: 3,
      url: 'https://example.atlassian.net/wiki/spaces/ENG/pages/100',
      title: 'ADR-7 Session storage',
    },
    ...overrides,
  };
}

describe('LedgerRepo', () => {
  let repo: LedgerRepo;
  beforeEach(() => {
    repo = makeRepo();
  });

  describe('subjects and aliases', () => {
    it('creates a subject whose canonical name is an alias, normalised', async () => {
      const subject = await repo.createSubject('Session Storage', ['session  store', 'SESSION STORE']);
      expect(SubjectSchema.parse(subject)).toEqual(subject);
      expect(subject.canonicalName).toBe('Session Storage');
      expect(subject.aliases).toEqual(['session storage', 'session store']);
    });

    it('finds a subject by exact alias, ignoring case and spacing', async () => {
      const subject = await repo.createSubject('Session storage');
      expect((await repo.findSubjectByAlias('  SESSION   storage '))?.id).toBe(subject.id);
      expect(await repo.findSubjectByAlias('cache')).toBeNull();
    });

    it('never moves an alias that another subject owns', async () => {
      const a = await repo.createSubject('Session storage', ['sessions']);
      const b = await repo.createSubject('Auth');
      expect(await repo.addAlias(b.id, 'Sessions')).toBe(false);
      expect((await repo.findSubjectByAlias('sessions'))?.id).toBe(a.id);
    });

    it('searches aliases by keyword', async () => {
      const a = await repo.createSubject('Session storage', ['session store']);
      await repo.createSubject('Feature flags');
      const found = await repo.searchSubjects('store');
      expect(found.map((s) => s.id)).toEqual([a.id]);
    });
  });

  describe('decisions', () => {
    it('round-trips a decision with its source as a valid contract Decision', async () => {
      const subject = await repo.createSubject('Session storage');
      const saved = await repo.insertDecision(decision(subject.id));
      expect(DecisionSchema.parse(saved)).toEqual(saved);
      expect(saved).toMatchObject({
        subjectId: subject.id,
        status: 'confirmed',
        validFrom: '2026-09-01T10:00:00.000Z',
        validTo: null,
        confidence: 0.9,
      });
      expect(saved.sources).toEqual([
        expect.objectContaining({ ari: PAGE, containerAri: PAGE, version: 3, decisionId: saved.id }),
      ]);
    });

    it('rejects quotes over 280 characters and out-of-range confidence', async () => {
      const subject = await repo.createSubject('Session storage');
      await expect(repo.insertDecision(decision(subject.id, { quote: 'x'.repeat(281) }))).rejects.toThrow(
        /max 280/,
      );
      await expect(repo.insertDecision(decision(subject.id, { confidence: 1.2 }))).rejects.toThrow(
        /confidence/,
      );
    });

    it('records a supersession: old closes, edge links new to old, current is the new one', async () => {
      const subject = await repo.createSubject('Session storage');
      const old = await repo.insertDecision(decision(subject.id));
      const next = await repo.insertDecision(
        decision(subject.id, {
          choice: 'Redis for sessions',
          validFrom: '2026-11-20T09:00:00.000Z',
          source: {
            ari: COMMENT,
            containerAri: ISSUE,
            kind: 'jira-comment',
            version: null,
            url: 'https://example.atlassian.net/browse/ENG-12?focusedCommentId=201',
            title: 'ENG-12 Move sessions to Redis',
          },
        }),
      );

      expect(await repo.closeValidity(old.id, next.validFrom)).toBe(true);
      expect(await repo.closeValidity(old.id, next.validFrom)).toBe(false);
      const edge = await repo.addEdge({
        fromId: next.id,
        toId: old.id,
        type: 'SUPERSEDES',
        classifiedBy: 'llm',
        confidence: 0.88,
      });
      expect(EdgeSchema.parse(edge)).toEqual(edge);

      expect((await repo.current(subject.id)).map((d) => d.id)).toEqual([next.id]);
      expect((await repo.supersededBy(old.id))?.id).toBe(next.id);
      expect(await repo.supersededBy(next.id)).toBeNull();

      const timeline = await repo.timeline(subject.id);
      expect(timeline.decisions.map((d) => d.id)).toEqual([old.id, next.id]);
      expect(timeline.decisions[0].validTo).toBe('2026-11-20T09:00:00.000Z');
      expect(timeline.edges).toEqual([edge]);
    });

    it('leaves rejected decisions out of current but keeps them in the timeline', async () => {
      const subject = await repo.createSubject('Session storage');
      const d = await repo.insertDecision(decision(subject.id, { status: 'proposed' }));
      expect(await repo.setStatus(d.id, 'rejected')).toBe(true);
      expect(await repo.current(subject.id)).toEqual([]);
      expect((await repo.timeline(subject.id)).decisions).toHaveLength(1);
    });

    it('finds decisions by the content they came from or the container that holds it', async () => {
      const subject = await repo.createSubject('Session storage');
      const onPage = await repo.insertDecision(decision(subject.id));
      const onIssue = await repo.insertDecision(
        decision(subject.id, {
          source: {
            ari: COMMENT,
            containerAri: ISSUE,
            kind: 'jira-comment',
            version: 1,
            url: 'https://example.atlassian.net/browse/ENG-12',
            title: null,
          },
        }),
      );
      expect((await repo.decisionsForContent(PAGE)).map((d) => d.id)).toEqual([onPage.id]);
      expect((await repo.decisionsForContent(ISSUE)).map((d) => d.id)).toEqual([onIssue.id]);
      expect((await repo.decisionsForContent(COMMENT)).map((d) => d.id)).toEqual([onIssue.id]);
    });

    it('lists proposed decisions for review, oldest first', async () => {
      const subject = await repo.createSubject('Session storage');
      const first = await repo.insertDecision(decision(subject.id, { status: 'proposed' }));
      await repo.insertDecision(decision(subject.id, { status: 'confirmed' }));
      const third = await repo.insertDecision(decision(subject.id, { status: 'proposed' }));
      expect((await repo.pendingReview()).map((d) => d.id)).toEqual([first.id, third.id]);
    });
  });

  describe('conflicts', () => {
    it('reports CONTRADICTS pairs only while both decisions are current', async () => {
      const subject = await repo.createSubject('Session storage');
      const a = await repo.insertDecision(decision(subject.id));
      const b = await repo.insertDecision(decision(subject.id, { choice: 'Redis for sessions' }));
      const edge = await repo.addEdge({
        fromId: b.id,
        toId: a.id,
        type: 'CONTRADICTS',
        classifiedBy: 'llm',
        confidence: 0.7,
      });

      const [conflict, ...rest] = await repo.conflicts();
      expect(rest).toEqual([]);
      expect(conflict.edge).toEqual(edge);
      expect(conflict.newer.id).toBe(b.id);
      expect(conflict.older.id).toBe(a.id);

      await repo.setStatus(a.id, 'rejected');
      expect(await repo.conflicts()).toEqual([]);
    });

    it('refuses a self-edge', async () => {
      await expect(
        repo.addEdge({ fromId: 'x', toId: 'x', type: 'REFINES', classifiedBy: 'human', confidence: 1 }),
      ).rejects.toThrow(/two different/);
    });
  });

  describe('jobs', () => {
    it('claims a source version once, then records the outcome', async () => {
      expect(await repo.claimJob(PAGE, 3)).toBe(true);
      expect(await repo.claimJob(PAGE, 3)).toBe(false);
      expect(await repo.claimJob(PAGE, 4)).toBe(true);
      expect(await repo.claimJob(COMMENT, null)).toBe(true);
      expect(await repo.claimJob(COMMENT, null)).toBe(false);
      await repo.finishJob(PAGE, 3, { state: 'done', tokensUsed: 1234 });
    });

    it('retries a job stuck in running after 15 minutes, not before', async () => {
      let now = Date.parse('2026-12-12T00:00:00.000Z');
      const r = new LedgerRepo({ db: createSqliteExecutor(), now: () => now });
      expect(await r.claimJob(PAGE, 1)).toBe(true);
      now += 5 * 60 * 1000;
      expect(await r.claimJob(PAGE, 1)).toBe(false);
      expect(await r.listJobs('running', 10, 15 * 60 * 1000)).toEqual([]);
      now += 11 * 60 * 1000;
      expect(await r.listJobs('running', 10, 15 * 60 * 1000)).toEqual([{ sourceAri: PAGE, version: 1 }]);
      expect(await r.claimJob(PAGE, 1)).toBe(true);
    });
  });
});
