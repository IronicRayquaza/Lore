// M1 Ingest entry points (Member A).
import { Queue } from '@forge/events';
import type { AsyncEvent } from '@forge/events';
import { createBudget, settingsFromEnv } from '../extract/budget';
import { LedgerRepo } from '../ledger/repo';
import { reconcileSubject } from '../resolve/reconcile';
import { createClassifier } from '../resolve/supersede';
import { cloudIdFromInstallContext } from './aris';
import { backfillTick, configFromEnv } from './backfill';
import { jobFromEvent, type IngestJob } from './events';
import { fetchSource } from './fetch';
import { processJob } from './pipeline';

export type { IngestJob } from './events';

const ingestQueue = new Queue({ key: 'ingest-queue' });
const reconcileQueue = new Queue({ key: 'reconcile-queue' });

/** Forge accepts at most 50 events per push. */
const PUSH_BATCH = 50;
/** Deferred or failed jobs requeued per hourly tick once the LLM is enabled. */
const REQUEUE_PER_TICK = 50;
/** Subjects swept per hourly tick for unlabelled pairs (LLM on only). */
const RECONCILE_PER_TICK = 25;
/** Let parallel ingest jobs finish before comparing decisions. */
const RECONCILE_DELAY_SECONDS = 60;

type Obj = Record<string, unknown>;

/**
 * Product event trigger: Confluence page created/updated, Jira comment
 * created. Only enqueues; never does slow work here.
 */
export async function onProductEvent(event: Obj, context?: Obj): Promise<void> {
  const job = jobFromEvent(event, context);
  if (!job) {
    console.log('ingest: event ignored', { eventType: event['eventType'] });
    return;
  }
  await enqueue([job]);
}

/** Scheduled backfill: next page of the space and project, plus retries and a reconcile sweep. */
export async function onBackfill(_event?: Obj, context?: Obj): Promise<void> {
  const cloudId = cloudIdFromInstallContext(context?.['installContext']);
  if (!cloudId) {
    console.warn('ingest: backfill skipped, no site in context');
    return;
  }
  const jobs = await backfillTick(cloudId, configFromEnv());

  // Retries and the sweep can call the LLM, so they only run while it is on.
  if (settingsFromEnv().enabled) {
    const repo = new LedgerRepo();
    const retry = [...(await repo.listJobs('deferred', REQUEUE_PER_TICK)), ...(await repo.listJobs('failed', REQUEUE_PER_TICK))];
    jobs.push(...retry.slice(0, REQUEUE_PER_TICK));
    await enqueueReconcile(await repo.subjectsWithSeveralCurrent(RECONCILE_PER_TICK), 0);
  }
  await enqueue(jobs);
  console.log('ingest: backfill tick enqueued', jobs.length);
}

/** Queue consumer: one IngestJob per event. */
export async function onIngestJob(event: AsyncEvent): Promise<void> {
  const job = event.body as unknown as IngestJob;
  const outcome = await processJob(job, {
    repo: new LedgerRepo(),
    fetchSource,
    budget: createBudget(),
  });
  console.log('ingest: job', job.sourceAri, outcome);
  if (outcome.status === 'done') await enqueueReconcile(outcome.subjectIds, RECONCILE_DELAY_SECONDS);
}

/** Queue consumer: reconcile one subject (runs one at a time). */
export async function onReconcileJob(event: AsyncEvent): Promise<void> {
  const subjectId = String((event.body as { subjectId?: unknown }).subjectId ?? '');
  if (!subjectId) return;
  const result = await reconcileSubject(subjectId, {
    repo: new LedgerRepo(),
    classify: createClassifier(),
    budget: createBudget(),
  });
  console.log('reconcile:', result);
}

/** Exposed for tests and the handlers above. */
export async function enqueue(jobs: IngestJob[]): Promise<void> {
  for (let i = 0; i < jobs.length; i += PUSH_BATCH) {
    await ingestQueue.push(jobs.slice(i, i + PUSH_BATCH).map((job) => ({ body: { ...job } })));
  }
}

/** One subject per event; concurrency 1 so reconciles never race each other. */
export async function enqueueReconcile(subjectIds: string[], delayInSeconds: number): Promise<void> {
  const unique = [...new Set(subjectIds)];
  for (let i = 0; i < unique.length; i += PUSH_BATCH) {
    await reconcileQueue.push(
      unique.slice(i, i + PUSH_BATCH).map((subjectId) => ({
        body: { subjectId },
        delayInSeconds,
        concurrency: { key: 'reconcile', limit: 1 },
      })),
    );
  }
}
