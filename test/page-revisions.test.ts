// Astra re-audit R05: what a page states is decided by its latest version,
// and a version Lore couldn't check never certifies the page. Runs the real
// pipeline (stub fetch and extraction, no LLM) into the real action layer.
import { describe, expect, it, vi } from 'vitest';
import { createLedgerActions } from '../src/actions';
import { allowAll } from '../src/actions/visibility';
import type { ExtractedDecision, ExtractionResult } from '../src/extract/extract';
import type { SourceDocument } from '../src/ingest/fetch';
import { processJob } from '../src/ingest/pipeline';
import { LedgerRepo } from '../src/ledger/repo';
import { reconcileSubject } from '../src/resolve/reconcile';
import type { Classify } from '../src/resolve/supersede';
import { fakeBudget } from './helpers/fake-budget';
import { createSqliteExecutor } from './helpers/sqlite-executor';

const PAGE = 'ari:cloud:confluence:c1:page/7';
const ISSUE = 'ari:cloud:jira:c1:issue/10';
const COMMENT = 'ari:cloud:jira:c1:issue-comment/10/20';

const pageDoc = (version: number, text = 'Decision: we use something for sessions.'): SourceDocument => ({
  sourceAri: PAGE,
  containerAri: PAGE,
  kind: 'confluence-page',
  version,
  url: 'https://x/wiki/p/7',
  title: 'ADR-001',
  text,
  writtenAt: '2026-12-12T10:00:00.000Z',
});

const decided = (subject: string, choice: string, decidedAt: string): ExtractedDecision => ({
  subject,
  choice,
  rationale: `Because ${choice}.`,
  owner: 'Asha Rao',
  decidedAt,
  quote: `We use ${choice}.`,
  confidence: 0.9,
});
const found = (...decisions: ExtractedDecision[]): ExtractionResult => ({ decisions, dropped: [], tokens: 100 });

async function setup() {
  let clock = Date.parse('2026-12-12T00:00:00Z');
  const db = createSqliteExecutor();
  const repo = new LedgerRepo({ db, now: () => (clock += 1000) });
  const fetchSource = vi.fn<(ari: string) => Promise<SourceDocument | null>>();
  const extract = vi.fn<(doc: SourceDocument, known: string[]) => Promise<ExtractionResult>>();
  const deps = { repo, budget: fakeBudget(), fetchSource, extract };
  const actions = createLedgerActions(repo, { canView: allowAll, blast: async () => ({ items: [], incomplete: false }) });
  /** Runs one ingest job for the page: what fetch returns, then what extraction says (or throws). */
  const ingest = async (version: number | null, doc: SourceDocument | null | Error, result?: ExtractionResult | Error) => {
    if (doc instanceof Error) fetchSource.mockRejectedValueOnce(doc);
    else fetchSource.mockResolvedValueOnce(doc);
    if (result instanceof Error) extract.mockRejectedValueOnce(result);
    else if (result) extract.mockResolvedValueOnce(result);
    return processJob({ sourceAri: PAGE, version }, deps);
  };
  const view = async (ari = PAGE) =>
    (await actions.getDecisionsForContent({ ari })).items.map((i) => `${i.subject.canonicalName}: ${i.decision.choice} (${i.state})`);

  // Redis is current from a Jira comment.
  const sessions = await repo.createSubject('session storage');
  const redis = await repo.insertDecision({
    subjectId: sessions.id,
    choice: 'Redis',
    rationale: 'r',
    quote: 'We use Redis.',
    ownerAri: null,
    ownerName: 'Ben Ortiz',
    confidence: 0.9,
    status: 'confirmed',
    validFrom: '2026-11-20T00:00:00.000Z',
    source: { ari: COMMENT, containerAri: ISSUE, kind: 'jira-comment', version: null, url: 'https://x/browse/L-3', title: 'L-3' },
  });
  return { db, repo, actions, ingest, view, sessions, redis, extract };
}

/** Closes the page's Postgres decision the way reconcile would after "Redis replaces Postgres". */
async function supersede(repo: LedgerRepo, olderId: string, newer: { id: string; validFrom: string }) {
  await repo.closeValidity(olderId, newer.validFrom);
  await repo.addEdge({ fromId: newer.id, toId: olderId, type: 'SUPERSEDES', classifiedBy: 'llm', confidence: 0.95 });
}

describe('page revisions (re-audit R05)', () => {
  it('withholds current when neither the event nor the fetch supplies a version', async () => {
    const { ingest, view } = await setup();
    await ingest(1, pageDoc(1), found(decided('release schedule', 'Weekly', '2026-09-01')));
    expect((await ingest(null, { ...pageDoc(2), version: null })).status).toBe('deferred');
    expect(await view()).toEqual([]);
  });

  it('checks a newer fetched page even when two events omit the version', async () => {
    const { ingest, view } = await setup();
    await ingest(null, pageDoc(1), found(decided('release schedule', 'Weekly', '2026-09-01')));
    await ingest(null, pageDoc(2), found());
    expect(await view()).toEqual([]);
  });

  it('does not lose a newer versionless event while an earlier fetch is running', async () => {
    const { ingest, repo } = await setup();
    const results = await Promise.all([
      ingest(null, pageDoc(1), found()),
      ingest(null, pageDoc(2), found()),
    ]);
    expect(results.map((r) => r.status)).toEqual(['done', 'done']);
    expect(await repo.pageRevision(PAGE)).toEqual({ version: 2, outcome: 'empty', checkedVersion: 2 });
  });

  it('can verify the same page again after a versionless fetch failed', async () => {
    const { ingest, view } = await setup();
    const release = found(decided('release schedule', 'Weekly', '2026-09-01'));
    await ingest(1, pageDoc(1), release);
    await ingest(null, { ...pageDoc(1), version: null });
    expect(await view()).toEqual([]);
    await ingest(0, pageDoc(1), release);
    expect(await view()).toEqual(['release schedule: Weekly (current)']);
  });

  it('records a failed version lookup and retries it without extracting twice', async () => {
    const { ingest, view, repo, extract } = await setup();
    await ingest(1, pageDoc(1), found(decided('release schedule', 'Weekly', '2026-09-01')));
    expect(await ingest(null, new Error('timeout'))).toMatchObject({ status: 'failed', error: 'timeout' });
    expect(await view()).toEqual([]);
    const [retry] = await repo.listJobs('failed');
    expect((await ingest(retry.version, pageDoc(2), found())).status).toBe('done');
    expect(await repo.listJobs('failed')).toEqual([]);
    expect(extract).toHaveBeenCalledTimes(2);
  });

  it('keeps a newer failed version unverified while advancing the last checked version', async () => {
    const { repo, ingest, view } = await setup();
    await ingest(4, null);
    await ingest(2, pageDoc(2), found(decided('release schedule', 'Weekly', '2026-09-01')));
    expect(await repo.pageRevision(PAGE)).toEqual({ version: 4, outcome: 'unverified', checkedVersion: 2 });
    expect(await view()).toEqual([]);
  });

  it('retries a versionless page job without paying again for a checked version', async () => {
    const { ingest, extract, view, repo } = await setup();
    const release = found(decided('release schedule', 'Weekly', '2026-09-01'));
    await ingest(null, pageDoc(1), release);
    expect((await ingest(null, pageDoc(1))).status).toBe('duplicate');
    expect(extract).toHaveBeenCalledOnce();
    expect((await ingest(null, { ...pageDoc(2), version: null })).status).toBe('deferred');
    expect(await view()).toEqual([]);
    const [retry] = await repo.listJobs('deferred');
    expect((await ingest(retry.version, pageDoc(2), release)).status).toBe('done');
    expect(await view()).toEqual(['release schedule: Weekly (current)']);
    expect(await repo.listJobs('deferred')).toEqual([]);
    expect((await ingest(2, pageDoc(2))).status).toBe('duplicate');
    expect(extract).toHaveBeenCalledTimes(2);
  });

  it('never publishes a checked empty version with the previous version still current', async () => {
    const { ingest, view, repo, db } = await setup();
    await ingest(1, pageDoc(1), found(decided('release schedule', 'Weekly', '2026-09-01')));
    const execute = db.execute.bind(db);
    const stale: string[] = [];
    vi.spyOn(db, 'execute').mockImplementation(async (sql, args) => {
      const count = await execute(sql, args);
      const revision = await repo.pageRevision(PAGE);
      if (revision?.version === 2 && revision.outcome === 'empty') stale.push(...await view());
      return count;
    });
    expect((await ingest(2, pageDoc(2), found())).status).toBe('done');
    expect(stale).toEqual([]);
    expect(await view()).toEqual([]);
  });

  it('leaves the page unverified and retries if saving the checked version failed', async () => {
    const { ingest, repo, view } = await setup();
    await ingest(1, pageDoc(1), found(decided('release schedule', 'Weekly', '2026-09-01')));
    vi.spyOn(repo, 'recordPageRevision').mockRejectedValueOnce(new Error('SQL timeout'));
    expect((await ingest(2, pageDoc(2), found())).status).toBe('failed');
    expect(await view()).toEqual([]);
    expect((await ingest(2, pageDoc(2), found())).status).toBe('done');
  });
  it.each([1, null])('defers v2 when the API returns version %s and retries the same job', async (version) => {
    const { repo, ingest, view, extract } = await setup();
    const release = found(decided('release schedule', 'Weekly releases', '2026-09-01'));
    await ingest(1, pageDoc(1), release);
    expect((await ingest(2, { ...pageDoc(1), version })).status).toBe('deferred');
    expect(extract).toHaveBeenCalledOnce();
    expect(await repo.pageRevision(PAGE)).toMatchObject({ version: 2, outcome: 'unverified', checkedVersion: 1 });
    expect(await view()).toEqual([]);
    expect((await ingest(2, pageDoc(2), release)).status).toBe('done');
    expect(await view()).toEqual(['release schedule: Weekly releases (current)']);
  });

  it('never offers a stale draft or certifies a page on a revision read failure', async () => {
    const { db, repo, ingest, actions, redis, view } = await setup();
    await ingest(1, pageDoc(1), found(decided('session storage', 'Postgres', '2026-09-14'), decided('release schedule', 'Weekly', '2026-10-02')));
    const pg = (await repo.decisionsForContent(PAGE)).find((d) => d.choice === 'Postgres')!;
    await supersede(repo, pg.id, redis);
    await ingest(2, pageDoc(2), found());
    const select = db.select.bind(db);
    vi.spyOn(db, 'select').mockImplementation(async (sql, args) => {
      if (sql.includes('FROM page_revisions')) throw new Error('revision read failed');
      return select(sql, args);
    });
    await expect(actions.draftPageUpdate({ decisionId: redis.id, pageAri: PAGE, post: false })).rejects.toThrow();
    await expect(view()).rejects.toThrow('revision read failed');
  });

  it('follows the latest version through correction, failures, an empty version and a reversal', async () => {
    const { repo, ingest, view, redis, sessions } = await setup();

    // v1: the page says Postgres, later replaced by Redis.
    const v1 = await ingest(1, pageDoc(1), found(decided('session storage', 'Postgres', '2026-09-14')));
    expect(v1.status).toBe('done');
    const postgres = (await repo.decisionsForContent(PAGE))[0]!;
    await supersede(repo, postgres.id, redis);
    expect(await view()).toEqual(['session storage: Postgres (superseded)']);

    // v2: corrected to Redis.
    await ingest(2, pageDoc(2), found(decided('session storage', 'Redis', '2026-12-15')));
    expect(await view()).toEqual(['session storage: Redis (current)']);

    // v3: the fetch returns nothing; v4: extraction throws. Neither may certify the page.
    expect((await ingest(3, null)).status).toBe('skipped');
    expect(await view()).toEqual([]);
    expect((await ingest(4, pageDoc(4), new Error('model down'))).status).toBe('failed');
    expect(await view()).toEqual([]);

    // v5: checked, and states no decision: the old evidence is cleared.
    await ingest(5, pageDoc(5), found());
    expect(await view()).toEqual([]);

    // v6: back to Postgres. A new decision, sent to reconcile, not skipped as a repeat.
    const v6 = await ingest(6, pageDoc(6), found(decided('session storage', 'Postgres', '2026-12-18')));
    expect(v6).toMatchObject({ status: 'done', subjectIds: [sessions.id] });
    expect(v6.status === 'done' && v6.decisionIds).toHaveLength(1);
    expect(await view()).toEqual(['session storage: Postgres (current)']);
    const classify = vi.fn<Classify>(async (_s, _incoming, existing) => ({
      labels: existing.map((e) => ({ existingId: e.id, relation: 'CONTRADICTS' as const, confidence: 0.9 })),
      tokens: 10,
    }));
    await reconcileSubject(sessions.id, { repo, classify, budget: fakeBudget() });
    expect((await view()).filter((v) => v.includes('Postgres'))).toEqual(['session storage: Postgres (contested)']);
    // History keeps every version's decision.
    expect((await repo.timeline(sessions.id)).decisions.map((d) => d.choice).sort()).toEqual(['Postgres', 'Postgres', 'Redis', 'Redis']);
  });

  it('records a repeated choice against the new version instead of skipping it', async () => {
    const { repo, ingest, view } = await setup();
    await ingest(1, pageDoc(1), found(decided('release schedule', 'Weekly releases', '2026-09-01')));
    await ingest(2, pageDoc(2), found(decided('release schedule', 'Weekly releases', '2026-09-01')));
    const decisions = await repo.decisionsForContent(PAGE);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.sources.map((s) => s.version).sort()).toEqual([1, 2]);
    expect(await view()).toEqual(['release schedule: Weekly releases (current)']);
    // The same version again (a duplicate event) adds no second citation.
    await ingest(3, pageDoc(2), found(decided('release schedule', 'Weekly releases', '2026-09-01')));
    expect((await repo.decisionsForContent(PAGE))[0]!.sources).toHaveLength(2);
  });

  it('keeps warning about another out-of-date subject the latest version still states', async () => {
    const { repo, ingest, view, redis } = await setup();
    const releases = await repo.createSubject('release schedule');
    const onMerge = await repo.insertDecision({
      subjectId: releases.id,
      choice: 'Release on every merge',
      rationale: 'r',
      quote: 'q',
      ownerAri: null,
      confidence: 0.9,
      status: 'confirmed',
      validFrom: '2026-11-01T00:00:00.000Z',
      source: { ari: COMMENT, containerAri: ISSUE, kind: 'jira-comment', version: null, url: 'https://x/browse/L-3', title: 'L-3' },
    });
    await ingest(1, pageDoc(1), found(decided('session storage', 'Postgres', '2026-09-14'), decided('release schedule', 'Weekly releases', '2026-09-01')));
    const onPage = await repo.decisionsForContent(PAGE);
    await supersede(repo, onPage.find((d) => d.choice === 'Postgres')!.id, redis);
    await supersede(repo, onPage.find((d) => d.choice === 'Weekly releases')!.id, onMerge);

    // v2 corrects sessions but still says weekly releases.
    await ingest(2, pageDoc(2), found(decided('session storage', 'Redis', '2026-12-15'), decided('release schedule', 'Weekly releases', '2026-09-01')));
    expect((await view()).sort()).toEqual(['release schedule: Weekly releases (superseded)', 'session storage: Redis (current)']);

    // v3 can't be checked: the warning stays, the certification goes.
    await ingest(3, null);
    expect(await view()).toEqual(['release schedule: Weekly releases (superseded)']);
  });

  it('a late job for an older version never moves the page back', async () => {
    const { repo, ingest, view } = await setup();
    await ingest(1, pageDoc(1), found(decided('release schedule', 'Weekly releases', '2026-09-01')));
    await ingest(5, pageDoc(5), found());
    expect(await view()).toEqual([]);
    // A late event for v3 fails to fetch: the page stays at v5, checked.
    await ingest(3, null);
    expect(await repo.pageRevision(PAGE)).toEqual({ version: 5, outcome: 'empty', checkedVersion: 5 });
    // A late event for v4 reads the page as it is now (v5): recorded at v5.
    await ingest(4, pageDoc(5), found());
    expect(await repo.pageRevision(PAGE)).toEqual({ version: 5, outcome: 'empty', checkedVersion: 5 });
    // A newer version that fails moves it forward.
    await ingest(6, null);
    expect(await repo.pageRevision(PAGE)).toEqual({ version: 6, outcome: 'unverified', checkedVersion: 5 });
    // v1's decision stays cleared: v5 was checked after it.
    expect(await view()).toEqual([]);
  });

  it('a model answer whose quotes were all dropped does not count as a checked, empty version', async () => {
    const { repo, ingest } = await setup();
    await ingest(1, pageDoc(1), { decisions: [], dropped: [{ choice: 'Postgres', reason: 'quote not in the source' }], tokens: 50 });
    expect(await repo.pageRevision(PAGE)).toEqual({ version: 1, outcome: 'unverified', checkedVersion: null });
    // Text with no decision cues is checked and empty, with no model call.
    await ingest(2, pageDoc(2, 'Lunch menu for Friday.'));
    expect(await repo.pageRevision(PAGE)).toEqual({ version: 2, outcome: 'empty', checkedVersion: 2 });
  });

  it('offers no draft for a page whose latest version is unchecked or already corrected', async () => {
    const { repo, actions, ingest, redis } = await setup();
    await ingest(1, pageDoc(1), found(decided('session storage', 'Postgres', '2026-09-14')));
    await supersede(repo, (await repo.decisionsForContent(PAGE))[0]!.id, redis);
    await expect(actions.draftPageUpdate({ decisionId: redis.id, pageAri: PAGE, post: false })).resolves.toMatchObject({ posted: false });

    await ingest(2, null);
    await expect(actions.draftPageUpdate({ decisionId: redis.id, pageAri: PAGE, post: false })).rejects.toThrow(/latest version.*couldn't be checked/);

    await ingest(3, pageDoc(3), found(decided('session storage', 'Redis', '2026-12-15')));
    await expect(actions.draftPageUpdate({ decisionId: redis.id, pageAri: PAGE, post: false })).rejects.toThrow(/no longer states/);
  });

  it('a page never re-read since this change keeps its old view', async () => {
    const { repo, view, redis, sessions } = await setup();
    const postgres = await repo.insertDecision({
      subjectId: sessions.id,
      choice: 'Postgres',
      rationale: 'r',
      quote: 'q',
      ownerAri: null,
      confidence: 0.9,
      status: 'confirmed',
      validFrom: '2026-09-14T00:00:00.000Z',
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/wiki/p/7', title: 'ADR-001' },
    });
    await supersede(repo, postgres.id, redis);
    expect(await repo.pageRevision(PAGE)).toBeNull();
    expect(await view()).toEqual(['session storage: Postgres (superseded)']);
  });

  it('orders Jira comments by when they were posted, not by the date they mention', async () => {
    const { repo, actions } = await setup();
    const email = await repo.createSubject('email provider');
    const add = (choice: string, comment: number, validFrom: string, closed = false) =>
      repo
        .insertDecision({
          subjectId: email.id,
          choice,
          rationale: 'r',
          quote: 'q',
          ownerAri: null,
          confidence: 0.9,
          status: 'confirmed',
          validFrom,
          source: { ari: `ari:cloud:jira:c1:issue-comment/10/${comment}`, containerAri: ISSUE, kind: 'jira-comment', version: null, url: 'https://x', title: 'L-3' },
        })
        .then(async (d) => (closed ? (await repo.closeValidity(d.id, '2026-12-10T00:00:00.000Z'), d) : d));
    // The earlier comment (40) names a later date; the later comment (41) corrects it.
    await add('Mailgun', 40, '2026-12-05T00:00:00.000Z', true);
    await add('SendGrid', 41, '2026-12-01T00:00:00.000Z');
    const items = (await actions.getDecisionsForContent({ ari: ISSUE })).items.filter((i) => i.subject.id === email.id);
    expect(items.map((i) => i.decision.choice)).toEqual(['SendGrid']);
  });
});
