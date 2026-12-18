import { describe, expect, it, vi } from 'vitest';
import { BudgetRefusedError } from '../src/extract/budget';
import type { ExtractionResult } from '../src/extract/extract';
import type { SourceDocument } from '../src/ingest/fetch';
import { processJob } from '../src/ingest/pipeline';
import { LedgerRepo } from '../src/ledger/repo';
import { reconcileSubject } from '../src/resolve/reconcile';
import type { Classify } from '../src/resolve/supersede';
import { fakeBudget } from './helpers/fake-budget';
import { createSqliteExecutor } from './helpers/sqlite-executor';

const ARI = 'ari:cloud:jira:c1:issue-comment/10001/20002';
const doc: SourceDocument = {
  sourceAri: ARI,
  containerAri: 'ari:cloud:jira:c1:issue/10001',
  kind: 'jira-comment',
  version: null,
  url: 'https://x.atlassian.net/browse/LUMEN-1?focusedCommentId=20002',
  title: 'LUMEN-1 Add an index to the session table',
  text: 'We are moving sessions to Redis instead of Postgres.\nBen Ortiz, 2 December 2026',
  writtenAt: '2026-12-12T10:00:00.000Z',
};

const extraction: ExtractionResult = {
  decisions: [
    {
      subject: 'session storage',
      choice: 'Redis',
      rationale: 'Postgres is the write hotspot.',
      owner: 'Ben Ortiz',
      decidedAt: '2026-12-02',
      quote: 'We are moving sessions to Redis instead of Postgres.',
      confidence: 0.86,
    },
    {
      subject: 'Session Storage',
      choice: 'TTL of 30 days',
      rationale: '',
      owner: 'Ben Ortiz',
      decidedAt: '2026-12-02',
      quote: 'We are moving sessions to Redis instead of Postgres.',
      confidence: 0.65,
    },
  ],
  dropped: [],
  tokens: 1100,
};

function setup(opts: { enabled?: boolean; doc?: SourceDocument | null } = {}) {
  const repo = new LedgerRepo({ db: createSqliteExecutor() });
  const budget = fakeBudget(opts.enabled === false ? 'llm-disabled' : undefined);
  const extract = vi.fn<(doc: SourceDocument, known: string[]) => Promise<ExtractionResult>>(async () => extraction);
  const classify = vi.fn<Classify>(async () => ({ labels: [], tokens: 0 }));
  const fetchSource = vi.fn(async () => (opts.doc === undefined ? doc : opts.doc));
  return { repo, budget, extract, classify, fetchSource, deps: { repo, budget, extract, fetchSource } };
}

describe('processJob', () => {
  it('extracts, resolves both decisions onto one subject, and stores them with their citation', async () => {
    const { repo, deps } = setup();
    const outcome = await processJob({ sourceAri: ARI, version: null }, deps);
    expect(outcome).toMatchObject({ status: 'done', tokens: 1100 });

    const subject = await repo.findSubjectByAlias('session storage');
    const current = (await repo.current(subject!.id)).sort((a, b) => a.choice.localeCompare(b.choice));
    expect(current.map((d) => [d.choice, d.status])).toEqual([
      ['Redis', 'confirmed'],
      ['TTL of 30 days', 'proposed'],
    ]);
    expect(current[0]).toMatchObject({ ownerName: 'Ben Ortiz', ownerAri: null, validFrom: '2026-12-02T00:00:00.000Z' });
    expect(current[0].sources[0]).toMatchObject({ ari: ARI, containerAri: doc.containerAri, kind: 'jira-comment' });
    expect(await repo.jobState(ARI, null)).toBe('done');
  });

  it('skips a duplicate event without fetching again', async () => {
    const { deps, fetchSource } = setup();
    await processJob({ sourceAri: ARI, version: null }, deps);
    expect(await processJob({ sourceAri: ARI, version: null }, deps)).toEqual({ status: 'duplicate' });
    expect(fetchSource).toHaveBeenCalledOnce();
  });

  it('never calls the LLM while it is disabled, and the job can be retried later', async () => {
    const off = setup({ enabled: false });
    expect(await processJob({ sourceAri: ARI, version: null }, off.deps)).toEqual({ status: 'deferred', reason: 'llm-disabled' });
    expect(off.extract).not.toHaveBeenCalled();
    expect(await off.repo.listJobs('deferred')).toEqual([{ sourceAri: ARI, version: 0 }]);

    // Same database, LLM now on: the deferred job is claimed again.
    const on = { ...off.deps, budget: fakeBudget() };
    expect(await processJob({ sourceAri: ARI, version: null }, on)).toMatchObject({ status: 'done' });
  });

  it('skips sources with no decision cues before spending anything', async () => {
    const { deps, extract } = setup({ doc: { ...doc, text: 'Thanks Ben! Closing this on Friday if nothing else comes up.' } });
    expect(await processJob({ sourceAri: ARI, version: null }, deps)).toEqual({ status: 'skipped', reason: 'no decision cues' });
    expect(extract).not.toHaveBeenCalled();
  });

  it('skips a deleted source', async () => {
    const { deps } = setup({ doc: null });
    expect(await processJob({ sourceAri: ARI, version: null }, deps)).toMatchObject({ status: 'skipped' });
  });

  it('records the job as failed, with spent tokens, when extraction breaks', async () => {
    const { repo, deps } = setup();
    deps.extract.mockRejectedValueOnce(Object.assign(new Error('model did not call record_decisions'), { tokens: 250 }));
    expect(await processJob({ sourceAri: ARI, version: null }, deps)).toMatchObject({ status: 'failed', tokens: 250 });
    expect(await repo.jobState(ARI, null)).toBe('failed');
  });

  it('supersedes an earlier decision end to end: ingest both, then reconcile', async () => {
    const { repo, deps, classify, budget } = setup();
    const page = 'ari:cloud:confluence:c1:page/7';
    const older: ExtractionResult = {
      decisions: [{ ...extraction.decisions[0], choice: 'Postgres', decidedAt: '2026-09-14', quote: 'We will store sessions in Postgres.' }],
      dropped: [],
      tokens: 900,
    };
    deps.extract.mockResolvedValueOnce(older);
    deps.fetchSource.mockResolvedValueOnce({ ...doc, sourceAri: page, containerAri: page, kind: 'confluence-page', version: 1 });
    await processJob({ sourceAri: page, version: 1 }, deps);

    deps.extract.mockResolvedValueOnce({ ...extraction, decisions: [extraction.decisions[0]] });
    const outcome = await processJob({ sourceAri: ARI, version: null }, deps);
    expect(outcome).toMatchObject({ status: 'done', tokens: 1100 });

    const subject = await repo.findSubjectByAlias('session storage');
    expect(outcome).toMatchObject({ subjectIds: [subject!.id] });
    classify.mockImplementationOnce(async (_s, _incoming, existing) => ({
      labels: [{ existingId: existing[0].id, relation: 'SUPERSEDES', confidence: 0.92 }],
      tokens: 400,
    }));
    await reconcileSubject(subject!.id, { repo, classify, budget });
    expect((await repo.current(subject!.id)).map((d) => d.choice)).toEqual(['Redis']);
    const known = deps.extract.mock.calls[1][1];
    expect(known).toEqual(['session storage']);
  });

  it('defers the job when the strict cap refuses the call, so it is retried later', async () => {
    const { repo, deps } = setup();
    deps.extract.mockRejectedValueOnce(new BudgetRefusedError('daily-cap-reached'));
    expect(await processJob({ sourceAri: ARI, version: null }, deps)).toEqual({ status: 'deferred', reason: 'daily-cap-reached' });
    expect(await repo.jobState(ARI, null)).toBe('deferred');
  });

  it('does not store the same decision twice when a page version repeats it', async () => {
    const { repo, deps } = setup();
    await processJob({ sourceAri: ARI, version: 1 }, deps);
    await processJob({ sourceAri: ARI, version: 2 }, deps);
    const subject = await repo.findSubjectByAlias('session storage');
    expect((await repo.timeline(subject!.id)).decisions).toHaveLength(2);
  });

  // Astra re-audit R07: controls that must never become decisions. The model is
  // stubbed to answer "none", as the prompt asks; what the live model does on
  // them is not measured here (that needs real, billed calls).
  it.each([
    ['proposal', 'Proposal: should we move sessions to Redis? Please vote by Friday before we decide.'],
    ['hypothetical', 'If traffic ever doubles we could consider moving sessions to Redis, but nothing is decided yet.'],
    ['quotation', 'The vendor blog says "we use Redis for all session storage" and recommends it to everyone.'],
    ['negation', 'We have not decided on a session store yet; Redis is not chosen and neither is Postgres.'],
  ])('stores nothing for a %s when extraction finds no decision', async (_kind, text) => {
    const { repo, deps } = setup({ doc: { ...doc, text } });
    deps.extract.mockResolvedValueOnce({ decisions: [], dropped: [], tokens: 300 });
    const outcome = await processJob({ sourceAri: ARI, version: null }, deps);
    expect(['done', 'skipped']).toContain(outcome.status);
    if (outcome.status === 'done') expect(outcome.decisionIds).toEqual([]);
    expect(await repo.listSubjects()).toEqual([]);
    expect((await repo.exportAll()).decisions).toEqual([]);
  });
});
