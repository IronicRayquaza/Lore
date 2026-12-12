// M1 Ingest entry points (Member A).
import { Queue } from '@forge/events';
import type { AsyncEvent } from '@forge/events';
import { createBudget, settingsFromEnv } from '../extract/budget';
import { LedgerRepo } from '../ledger/repo';
import { cloudIdFromInstallContext } from './aris';
import { backfillTick, configFromEnv } from './backfill';
import { jobFromEvent, type IngestJob } from './events';
import { fetchSource } from './fetch';
import { processJob } from './pipeline';

export type { IngestJob } from './events';

const ingestQueue = new Queue({ key: 'ingest-queue' });

/** Forge accepts at most 50 events per push. */
const PUSH_BATCH = 50;
/** Deferred or failed jobs requeued per hourly tick once the LLM is enabled. */
const REQUEUE_PER_TICK = 50;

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

/** Scheduled backfill: next page of the configured space and project, plus requeue. */
export async function onBackfill(_event?: Obj, context?: Obj): Promise<void> {
  const cloudId = cloudIdFromInstallContext(context?.['installContext']);
  if (!cloudId) {
    console.warn('ingest: backfill skipped, no site in context');
    return;
  }
  const jobs = await backfillTick(cloudId, configFromEnv());

  if (settingsFromEnv().enabled) {
    const repo = new LedgerRepo();
    const retry = [...(await repo.listJobs('deferred', REQUEUE_PER_TICK)), ...(await repo.listJobs('failed', REQUEUE_PER_TICK))];
    jobs.push(...retry.slice(0, REQUEUE_PER_TICK));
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
}

/** Exposed for tests and the handlers above. */
export async function enqueue(jobs: IngestJob[]): Promise<void> {
  for (let i = 0; i < jobs.length; i += PUSH_BATCH) {
    await ingestQueue.push(jobs.slice(i, i + PUSH_BATCH).map((job) => ({ body: { ...job } })));
  }
}
