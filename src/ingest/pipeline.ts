// The ingest job pipeline (M1 -> M2 -> M3 -> M4, Member A):
// claim -> fetch -> free prefilter -> budget -> extract (1 LLM call)
//   -> per decision: resolve subject (free) -> store.
// Supersession happens afterwards in reconcile (src/resolve/reconcile.ts), one
// subject at a time, because jobs run in parallel and can't see each other.
import { normalizeAlias } from '../../packages/schema';
import { BudgetRefusedError, type Budget } from '../extract/budget';
import { extractDecisions, type ExtractionResult } from '../extract/extract';
import { mightContainDecision } from '../extract/prefilter';
import type { LedgerRepo } from '../ledger/repo';
import { resolveSubject } from '../resolve/resolve';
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
  if (!(await repo.claimJob(job.sourceAri, job.version))) return { status: 'duplicate' };

  const spend = { total: 0 };
  try {
    const doc = await deps.fetchSource(job.sourceAri);
    if (!doc) return await skip(repo, job, 'source not found or not readable');
    if (!mightContainDecision(doc.text)) return await skip(repo, job, 'no decision cues');

    const allowed = await budget.check();
    if (!allowed.ok) {
      await repo.finishJob(job.sourceAri, job.version, { state: 'deferred', error: allowed.reason });
      return { status: 'deferred', reason: allowed.reason };
    }

    const known = (await repo.listSubjects()).map((s) => s.canonicalName);
    let result: ExtractionResult;
    try {
      result = await extract(doc, known);
    } catch (error) {
      if (error instanceof BudgetRefusedError) {
        await repo.finishJob(job.sourceAri, job.version, { state: 'deferred', error: error.reason });
        return { status: 'deferred', reason: error.reason };
      }
      spend.total += tokensOf(error); // the call was billed even if unusable
      throw error;
    }
    spend.total += result.tokens;
    if (result.dropped.length > 0) console.log('extract: dropped', job.sourceAri, result.dropped);

    const stored = await store(repo, doc, result);
    await repo.finishJob(job.sourceAri, job.version, { state: 'done', tokensUsed: spend.total });
    return { status: 'done', ...stored, tokens: spend.total };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await repo.finishJob(job.sourceAri, job.version, {
      state: 'failed',
      error: message.slice(0, 2000),
      tokensUsed: spend.total,
    });
    return { status: 'failed', error: message, tokens: spend.total };
  }
}

async function skip(repo: LedgerRepo, job: IngestJob, reason: string): Promise<JobOutcome> {
  await repo.finishJob(job.sourceAri, job.version, { state: 'skipped', error: reason });
  return { status: 'skipped', reason };
}

/** Stores new decisions; a later version of the same source repeating a decision adds nothing. */
async function store(
  repo: LedgerRepo,
  doc: SourceDocument,
  result: ExtractionResult,
): Promise<{ decisionIds: string[]; subjectIds: string[] }> {
  const fromThisSource = await repo.decisionsForContent(doc.sourceAri);
  const decisionIds: string[] = [];
  const subjectIds = new Set<string>();
  for (const d of result.decisions) {
    const subject = await resolveSubject(repo, d.subject);
    const repeat = fromThisSource.some(
      (e) => e.subjectId === subject.id && normalizeAlias(e.choice) === normalizeAlias(d.choice),
    );
    if (repeat) continue;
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
      source: {
        ari: doc.sourceAri,
        containerAri: doc.containerAri,
        kind: doc.kind,
        version: doc.version,
        url: doc.url,
        title: doc.title,
      },
    });
    decisionIds.push(saved.id);
    subjectIds.add(subject.id);
  }
  return { decisionIds, subjectIds: [...subjectIds] };
}
