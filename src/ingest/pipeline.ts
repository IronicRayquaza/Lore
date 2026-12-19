// The ingest job pipeline (M1 -> M2 -> M3 -> M4, Member A):
// claim -> fetch -> free prefilter -> budget -> extract (1 LLM call)
//   -> per decision: resolve subject (free) -> store.
// Supersession happens afterwards in reconcile (src/resolve/reconcile.ts), one
// subject at a time, because jobs run in parallel and can't see each other.
import { normalizeAlias, type Decision } from '../../packages/schema';
import { BudgetRefusedError, type Budget } from '../extract/budget';
import { extractDecisions, type ExtractionResult } from '../extract/extract';
import { mightContainDecision } from '../extract/prefilter';
import type { LedgerRepo, PageRevisionOutcome } from '../ledger/repo';
import { resolveSubject } from '../resolve/resolve';
import { parseSourceAri } from './aris';
import type { IngestJob } from './events';
import type { FetchSource, SourceDocument } from './fetch';

/** Decisions at or above this confidence go live without owner review (M9). */
export const GO_LIVE_CONFIDENCE = 0.75;

export type JobOutcome =
  | { status: 'duplicate' }
  | { status: 'skipped'; reason: string }
  | { status: 'deferred'; reason: string }
  | { status: 'done'; decisionIds: string[]; subjectIds: string[]; tokens: number }
  | { status: 'failed'; error: string; tokens: number };

export interface PipelineDeps {
  repo: LedgerRepo;
  fetchSource: FetchSource;
  budget: Budget;
  extract?: (doc: SourceDocument, knownSubjects: string[]) => Promise<ExtractionResult>;
}

const tokensOf = (error: unknown) => Number((error as { tokens?: number } | null)?.tokens ?? 0);

export async function processJob(job: IngestJob, deps: PipelineDeps): Promise<JobOutcome> {
  const { repo, budget } = deps;
  // The budget gate inside callTool reserves and settles the tokens; this
  // pipeline only totals them for the job row.
  const extract = deps.extract ?? ((doc, known) => extractDecisions(doc, undefined, known, budget));
  // Two versionless page events may fetch different versions concurrently.
  // Resolve the version before deduplication. Jira comments keep key zero.
  const lookup = !job.version && parseSourceAri(job.sourceAri)?.kind === 'confluence-page'
    ? await deps.fetchSource(job.sourceAri).then((doc) => ({ doc }), (error: unknown) => ({ error }))
    : null;
  const fetchedVersion = lookup && 'doc' in lookup ? lookup.doc?.version : null;
  let refresh = lookup !== null;
  if (fetchedVersion) {
    // A failed lookup may have invalidated a previously checked version.
    const last = await repo.pageRevision(job.sourceAri);
    refresh = last?.version === fetchedVersion && last.outcome === 'unverified';
    job = { ...job, version: fetchedVersion };
  }
  const claimed = await repo.claimJob(job.sourceAri, job.version, refresh);
  if (fetchedVersion) await repo.finishJob(job.sourceAri, 0, { state: 'done' });
  if (!claimed) return { status: 'duplicate' };

  const spend = { total: 0 };
  // Which page version this job read, for the page's revision record (R05).
  // Until the fetch answers, it's the version the event named.
  let readVersion = job.version;
  const revision = (outcome: PageRevisionOutcome) => recordRevision(repo, job.sourceAri, readVersion, outcome);
  try {
    if (lookup && 'error' in lookup) throw lookup.error;
    const doc = lookup ? lookup.doc : await deps.fetchSource(job.sourceAri);
    if (!doc) {
      await revision('unverified');
      return await skip(repo, job, 'source not found or not readable');
    }
    // Events can arrive before the API serves that version. Retry without
    // paying to extract a stale copy or certifying it as the new revision.
    if (doc.kind === 'confluence-page' && (!doc.version || doc.version < (job.version ?? 0))) {
      const reason = 'page version not available yet';
      await revision('unverified');
      await repo.finishJob(job.sourceAri, job.version, { state: 'deferred', error: reason });
      return { status: 'deferred', reason };
    }
    readVersion = doc.version ?? job.version;
    if (!mightContainDecision(doc.text)) {
      await revision('empty'); // read, and nothing on it reads like a decision
      return await skip(repo, job, 'no decision cues');
    }

    const allowed = await budget.check();
    if (!allowed.ok) {
      await revision('unverified');
      await repo.finishJob(job.sourceAri, job.version, { state: 'deferred', error: allowed.reason });
      return { status: 'deferred', reason: allowed.reason };
    }

    const known = (await repo.listSubjects()).map((s) => s.canonicalName);
    let result: ExtractionResult;
    try {
      result = await extract(doc, known);
    } catch (error) {
      if (error instanceof BudgetRefusedError) {
        await revision('unverified');
        await repo.finishJob(job.sourceAri, job.version, { state: 'deferred', error: error.reason });
        return { status: 'deferred', reason: error.reason };
      }
      spend.total += tokensOf(error); // the call was billed even if unusable
      throw error;
    }
    spend.total += result.tokens;
    if (result.dropped.length > 0) console.log('extract: dropped', job.sourceAri, result.dropped);

    const stored = await store(repo, doc, result);
    // An answer whose every decision was dropped as unsupported (a quote not
    // in the page, a bad shape) is not a check that the page states nothing.
    const unsupported = result.dropped.some((d) => d.reason === 'quote not in the source' || d.reason === 'invalid shape');
    await revision(result.decisions.length > 0 ? 'stated' : unsupported ? 'unverified' : 'empty');
    await repo.finishJob(job.sourceAri, job.version, { state: 'done', tokensUsed: spend.total });
    return { status: 'done', ...stored, tokens: spend.total };
  } catch (error) {
    // Keep the job retryable even if the revision table itself is unavailable.
    await revision('unverified').catch((cause: unknown) => {
      console.warn('ingest: could not mark page unverified', job.sourceAri, readVersion, cause);
    });
    const message = error instanceof Error ? error.message : String(error);
    await repo.finishJob(job.sourceAri, job.version, {
      state: 'failed',
      error: message.slice(0, 2000),
      tokensUsed: spend.total,
    });
    return { status: 'failed', error: message, tokens: spend.total };
  }
}

/** Page versions only: Jira comment edits aren't read, so comments have none. */
async function recordRevision(
  repo: LedgerRepo,
  sourceAri: string,
  version: number | null,
  outcome: PageRevisionOutcome,
): Promise<void> {
  if (parseSourceAri(sourceAri)?.kind !== 'confluence-page') return;
  await repo.recordPageRevision(sourceAri, version ?? 0, outcome);
}

async function skip(repo: LedgerRepo, job: IngestJob, reason: string): Promise<JobOutcome> {
  await repo.finishJob(job.sourceAri, job.version, { state: 'skipped', error: reason });
  return { status: 'skipped', reason };
}

/**
 * Stores what this version states (Astra re-audit R05). A choice the source
 * already gave is recorded against this version too, so the page view knows
 * the page still says it, when it still stands, was rejected in review, or
 * the page said it at its last checked version as well (a page that was
 * never corrected stays out of date). A replaced choice the page had stopped
 * saying and now says again is a reversal ("back to Postgres"): a new
 * decision, which reconcile compares with the current one.
 */
async function store(
  repo: LedgerRepo,
  doc: SourceDocument,
  result: ExtractionResult,
): Promise<{ decisionIds: string[]; subjectIds: string[] }> {
  // Only decisions this source itself gave, not ones from comments inside it.
  const fromThisSource = (await repo.decisionsForContent(doc.sourceAri)).filter((e) =>
    e.sources.some((s) => s.ari === doc.sourceAri),
  );
  // The page's last checked version before this one; for a page read before
  // revisions were recorded, the newest version any of its decisions cites.
  const citedVersions = (d: Decision) => d.sources.filter((s) => s.ari === doc.sourceAri).map((s) => s.version ?? -1);
  const lastChecked =
    (doc.kind === 'confluence-page' ? (await repo.pageRevision(doc.sourceAri))?.checkedVersion : null) ??
    Math.max(-1, ...fromThisSource.flatMap(citedVersions));
  const source = {
    ari: doc.sourceAri,
    containerAri: doc.containerAri,
    kind: doc.kind,
    version: doc.version,
    url: doc.url,
    title: doc.title,
  };
  const decisionIds: string[] = [];
  const subjectIds = new Set<string>();
  for (const d of result.decisions) {
    const subject = await resolveSubject(repo, d.subject);
    const same = fromThisSource.filter(
      (e) => e.subjectId === subject.id && normalizeAlias(e.choice) === normalizeAlias(d.choice),
    );
    const standing = same.find(
      (e) => e.validTo === null || e.status === 'rejected' || citedVersions(e).some((v) => v >= lastChecked),
    );
    if (standing) {
      const cited = standing.sources.some((s) => s.ari === doc.sourceAri && s.version === doc.version);
      if (!cited) await repo.addSource(standing.id, source);
      continue;
    }
    const saved = await repo.insertDecision({
      subjectId: subject.id,
      choice: d.choice,
      rationale: d.rationale,
      quote: d.quote,
      ownerAri: null,
      ownerName: d.owner,
      confidence: d.confidence,
      status: d.confidence >= GO_LIVE_CONFIDENCE ? 'confirmed' : 'proposed',
      validFrom: `${d.decidedAt}T00:00:00.000Z`,
      source,
    });
    decisionIds.push(saved.id);
    subjectIds.add(subject.id);
  }
  return { decisionIds, subjectIds: [...subjectIds] };
}
