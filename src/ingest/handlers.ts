// M1 Ingest entry points (Member A). T01 wires these up; T07 fills them in.
import { Queue } from '@forge/events';
import type { AsyncEvent } from '@forge/events';

const ingestQueue = new Queue({ key: 'ingest-queue' });

/** One unit of work for the extractor: a page or comment at a given version. */
export interface IngestJob {
  sourceAri: string;
  version: number | null;
}

/**
 * Product event trigger: Confluence page created/updated, Jira comment
 * created or edited. Only enqueues; never does slow work here.
 */
export async function onProductEvent(event: Record<string, unknown>): Promise<void> {
  // T07: map the event to { sourceAri, version } and dedupe on sources(ari, version).
  console.log('ingest: product event received', { eventType: event['eventType'] });
}

/** Scheduled backfill over one space and one project (cursors in KVS). */
export async function onBackfill(): Promise<void> {
  // T07: walk the configured space/project from the KVS cursor and enqueue jobs.
  console.log('ingest: backfill tick');
}

/** Queue consumer: one IngestJob per event. */
export async function onIngestJob(event: AsyncEvent): Promise<void> {
  const job = event.body as unknown as IngestJob;
  // T08: fetch, clean, extract; T09/T14: resolve and supersede.
  console.log('ingest: job received', { sourceAri: job.sourceAri, version: job.version });
}

/** Exposed for tests and for T07's trigger handler. */
export async function enqueue(jobs: IngestJob[]): Promise<void> {
  if (jobs.length === 0) return;
  await ingestQueue.push(jobs.map((job) => ({ body: { ...job } })));
}
