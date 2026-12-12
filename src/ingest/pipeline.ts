// The ingest job pipeline (M1 -> M2 -> M3 -> M4, Member A):
// claim -> fetch -> free prefilter -> budget check -> one LLM call -> resolve -> store.
// T14 adds supersession after resolve.
import { normalizeAlias } from '../../packages/schema';
import type { Budget } from '../extract/budget';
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
  | { status: 'done'; decisionIds: string[]; tokens: number }
  | { status: 'failed'; error: string; tokens: number };

export interface PipelineDeps {
  repo: LedgerRepo;
  fetchSource: FetchSource;
  budget: Budget;
  extract?: (doc: SourceDocument) => Promise<ExtractionResult>;
}

export async function processJob(job: IngestJob, deps: PipelineDeps): Promise<JobOutcome> {
  const { repo, budget } = deps;
  const extract = deps.extract ?? ((doc: SourceDocument) => extractDecisions(doc));
  if (!(await repo.claimJob(job.sourceAri, job.version))) return { status: 'duplicate' };

  let tokens = 0;
  try {
    const doc = await deps.fetchSource(job.sourceAri);
    if (!doc) return await skip(repo, job, 'source not found or not readable');
    if (!mightContainDecision(doc.text)) return await skip(repo, job, 'no decision cues');

    const allowed = await budget.check();
    if (!allowed.ok) {
      await repo.finishJob(job.sourceAri, job.version, { state: 'deferred', error: allowed.reason });
      return { status: 'deferred', reason: allowed.reason };
    }

    let result: ExtractionResult;
    try {
      result = await extract(doc);
    } catch (error) {
      // Record spend even when the answer was unusable.
      tokens = Number((error as { tokens?: number }).tokens ?? 0);
      await budget.record(tokens);
      throw error;
    }
    tokens = result.tokens;
    await budget.record(tokens);
    if (result.dropped.length > 0) console.log('extract: dropped', job.sourceAri, result.dropped);

    const decisionIds = await store(repo, doc, result);
    await repo.finishJob(job.sourceAri, job.version, { state: 'done', tokensUsed: tokens });
    return { status: 'done', decisionIds, tokens };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await repo.finishJob(job.sourceAri, job.version, { state: 'failed', error: message.slice(0, 2000), tokensUsed: tokens });
    return { status: 'failed', error: message, tokens };
  }
}

async function skip(repo: LedgerRepo, job: IngestJob, reason: string): Promise<JobOutcome> {
  await repo.finishJob(job.sourceAri, job.version, { state: 'skipped', error: reason });
  return { status: 'skipped', reason };
}

/** Stores new decisions; a later version of the same source repeating a decision adds nothing. */
async function store(repo: LedgerRepo, doc: SourceDocument, result: ExtractionResult): Promise<string[]> {
  const existing = await repo.decisionsForContent(doc.sourceAri);
  const ids: string[] = [];
  for (const d of result.decisions) {
    const subject = await resolveSubject(repo, d.subject);
    const repeat = existing.some(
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
    ids.push(saved.id);
  }
  return ids;
}
