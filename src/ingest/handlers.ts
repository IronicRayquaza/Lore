// M1 Ingest entry points (Member A).
import { Queue } from '@forge/events';
import type { AsyncEvent } from '@forge/events';
import { createBudget, settingsFromEnv } from '../extract/budget';
import { runMigrations } from '../ledger/migrations';
import { LedgerRepo } from '../ledger/repo';
import { kvs } from '@forge/kvs';
import { CONSOLIDATE_MARKER_KEY, consolidateSubjects } from '../resolve/consolidate';
import { reconcileSubject } from '../resolve/reconcile';
import { createClassifier } from '../resolve/supersede';
import { cloudIdFromInstallContext } from './aris';
import { backfillTick, configFromEnv } from './backfill';
import { jobFromEvent, type IngestJob } from './events';
import { fetchSource } from './fetch';
import { processJob } from './pipeline';
import { GATEWAY_ORIGIN, jiraSiteUrl } from './site';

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
/** A job still running after this long crashed; the tick requeues it. */
const STUCK_AFTER_MS = 15 * 60 * 1000;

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
  // Tables must exist before any job uses them (e.g. llm_budget for the cap);
  // already-applied migrations are skipped, so this is cheap.
  await runMigrations();
  await repairJiraLinks();
  const jobs = await backfillTick(cloudId, configFromEnv());

  // Retries and the sweep can call the LLM, so they only run while it is on.
  if (settingsFromEnv().enabled) {
    const repo = new LedgerRepo();
    const retry = [
      ...(await repo.listJobs('deferred', REQUEUE_PER_TICK)),
      ...(await repo.listJobs('failed', REQUEUE_PER_TICK)),
      ...(await repo.listJobs('running', REQUEUE_PER_TICK, STUCK_AFTER_MS)),
    ];
    jobs.push(...retry.slice(0, REQUEUE_PER_TICK));
    await enqueueConsolidate(0);
  }
  await enqueue(jobs);
  console.log('ingest: backfill tick enqueued', jobs.length);
}

/**
 * Points Jira links saved with the API's address at the site instead. Free (no
 * LLM), and once they are right it costs one query per tick. Never stops the tick.
 */
export async function repairJiraLinks(
  repo: Pick<LedgerRepo, 'hasJiraLinksFrom' | 'moveJiraLinks'> = new LedgerRepo(),
  siteUrl: () => Promise<string | null> = jiraSiteUrl,
): Promise<void> {
  try {
    if (!(await repo.hasJiraLinksFrom(GATEWAY_ORIGIN))) return;
    const site = await siteUrl();
    if (!site) return;
    await repo.moveJiraLinks(GATEWAY_ORIGIN, site);
    console.log('ingest: Jira links now point to', site);
  } catch (error) {
    console.warn('ingest: could not repair Jira links', error);
  }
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
  if (outcome.status === 'done' && outcome.decisionIds.length > 0) await enqueueConsolidate(RECONCILE_DELAY_SECONDS);
}

/**
 * Reconcile queue consumer (one at a time): either consolidate subjects and
 * then queue a reconcile for every subject with something to compare, or
 * reconcile one subject.
 */
export async function onReconcileJob(event: AsyncEvent): Promise<void> {
  const body = event.body as { kind?: unknown; subjectId?: unknown };
  if (body.kind === 'consolidate') {
    const repo = new LedgerRepo();
    const result = await consolidateSubjects({
      repo,
      budget: createBudget(),
      getMarker: () => kvs.get<number>(CONSOLIDATE_MARKER_KEY),
      setMarker: (value) => kvs.set(CONSOLIDATE_MARKER_KEY, value),
    });
    console.log('consolidate:', result);
    await enqueueReconcile(await repo.subjectsWithSeveralCurrent(RECONCILE_PER_TICK), 0);
    return;
  }
  const subjectId = String(body.subjectId ?? '');
  if (!subjectId) return;
  const budget = createBudget();
  const result = await reconcileSubject(subjectId, {
    repo: new LedgerRepo(),
    classify: createClassifier(undefined, budget),
    budget,
  });
  console.log('reconcile:', result);
}

/** Exposed for tests and the handlers above. */
export async function enqueue(jobs: IngestJob[]): Promise<void> {
  for (let i = 0; i < jobs.length; i += PUSH_BATCH) {
    await ingestQueue.push(jobs.slice(i, i + PUSH_BATCH).map((job) => ({ body: { ...job } })));
  }
}

const SERIAL = { key: 'reconcile', limit: 1 };

export async function enqueueConsolidate(delayInSeconds: number): Promise<void> {
  await reconcileQueue.push([{ body: { kind: 'consolidate' }, delayInSeconds, concurrency: SERIAL }]);
}

/** One subject per event; concurrency 1 so reconciles never race each other. */
export async function enqueueReconcile(subjectIds: string[], delayInSeconds: number): Promise<void> {
  const unique = [...new Set(subjectIds)];
  for (let i = 0; i < unique.length; i += PUSH_BATCH) {
    await reconcileQueue.push(
      unique.slice(i, i + PUSH_BATCH).map((subjectId) => ({
        body: { subjectId },
        delayInSeconds,
        concurrency: SERIAL,
      })),
    );
  }
}
