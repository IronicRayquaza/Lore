// The ingest job pipeline (M1 -> M2 -> M3 -> M4, Member A):
// claim -> fetch -> free prefilter -> budget -> extract (1 LLM call)
//   -> per decision: resolve subject (free) -> store
//      -> supersede against current decisions (1 LLM call, only if any exist).
import { normalizeAlias, type Decision } from '../../packages/schema';
import type { Budget } from '../extract/budget';
import { extractDecisions, type ExtractionResult } from '../extract/extract';
import { mightContainDecision } from '../extract/prefilter';
import type { LedgerRepo } from '../ledger/repo';
import { resolveSubject } from '../resolve/resolve';
import { MAX_COMPARED, applyLabels, createClassifier, type Classify } from '../resolve/supersede';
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
  extract?: (doc: SourceDocument, knownSubjects: string[]) => Promise<ExtractionResult>;
  classify?: Classify;
}

/** Spend counter that records every call's tokens against the daily budget. */
class Spend {
  total = 0;
  constructor(private readonly budget: Budget) {}
  async add(tokens: number) {
    if (!(tokens > 0)) return;
    this.total += tokens;
    await this.budget.record(tokens);
  }
}

const tokensOf = (error: unknown) => Number((error as { tokens?: number } | null)?.tokens ?? 0);

export async function processJob(job: IngestJob, deps: PipelineDeps): Promise<JobOutcome> {
  const { repo, budget } = deps;
  const extract = deps.extract ?? ((doc, known) => extractDecisions(doc, undefined, known));
  const classify = deps.classify ?? createClassifier();
  if (!(await repo.claimJob(job.sourceAri, job.version))) return { status: 'duplicate' };

  const spend = new Spend(budget);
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
      await spend.add(tokensOf(error)); // the call was billed even if unusable
      throw error;
    }
    await spend.add(result.tokens);
    if (result.dropped.length > 0) console.log('extract: dropped', job.sourceAri, result.dropped);

    const decisionIds = await store(repo, doc, result, classify, budget, spend);
    await repo.finishJob(job.sourceAri, job.version, { state: 'done', tokensUsed: spend.total });
    return { status: 'done', decisionIds, tokens: spend.total };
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
  classify: Classify,
  budget: Budget,
  spend: Spend,
): Promise<string[]> {
  const fromThisSource = await repo.decisionsForContent(doc.sourceAri);
  const ids: string[] = [];
  for (const d of result.decisions) {
    const subject = await resolveSubject(repo, d.subject);
    const repeat = fromThisSource.some(
      (e) => e.subjectId === subject.id && normalizeAlias(e.choice) === normalizeAlias(d.choice),
    );
    if (repeat) continue;

    const existing = (await repo.current(subject.id)).slice(0, MAX_COMPARED);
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
    if (existing.length > 0) await supersede(repo, subject.canonicalName, saved, existing, classify, budget, spend);
  }
  return ids;
}

async function supersede(
  repo: LedgerRepo,
  subject: string,
  incoming: Decision,
  existing: Decision[],
  classify: Classify,
  budget: Budget,
  spend: Spend,
): Promise<void> {
  const allowed = await budget.check();
  if (!allowed.ok) {
    // Unlabelled against live decisions: keep it out of sight until an owner looks.
    await repo.setStatus(incoming.id, 'proposed');
    console.warn('supersede: not labelled', incoming.id, allowed.reason);
    return;
  }
  try {
    const { labels, tokens } = await classify(subject, incoming, existing);
    await spend.add(tokens);
    const applied = await applyLabels(repo, incoming, existing, labels);
    console.log('supersede:', incoming.id, labels, applied);
  } catch (error) {
    await spend.add(tokensOf(error));
    await repo.setStatus(incoming.id, 'proposed');
    console.error('supersede: failed', incoming.id, error);
  }
}
