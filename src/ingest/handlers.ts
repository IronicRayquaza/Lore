// M1 Ingest entry points (Member A). T01 wires these up; T07 fills them in.
import { Queue } from '@forge/events';
import type { AsyncEvent } from '@forge/events';
import { forgeSql } from '../ledger/db';
import { LedgerRepo } from '../ledger/repo';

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
export async function onProductEvent(
  event: Record<string, unknown>,
  context?: Record<string, unknown>,
): Promise<void> {
  // T07: map the event to { sourceAri, version } and dedupe on sources(ari, version).
  const eventType = String(event['eventType'] ?? 'unknown');
  console.log('ingest: product event received', { eventType });
  await probeSharedLedger(eventType, context);
}

/**
 * TEMPORARY (shared-ledger test, 12 Dec; T07 removes it): writes one probe
 * row per event and logs the row count. If a Jira event and a Confluence event
 * see each other's rows, both products share one SQL database.
 */
async function probeSharedLedger(eventType: string, context?: Record<string, unknown>): Promise<void> {
  try {
    const repo = new LedgerRepo();
    await repo.claimJob(`probe:${eventType}:${Date.now()}`, 0);
    const rows = await forgeSql.select<{ source_ari: string }>(
      "SELECT source_ari FROM jobs WHERE source_ari LIKE 'probe:%' ORDER BY created_at",
    );
    console.log('ledger probe', {
      eventType,
      installContext: context?.['installContext'],
      installation: context?.['installation'],
      probeRows: rows.map((r) => r.source_ari),
    });
  } catch (error) {
    console.error('ledger probe failed', error);
  }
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
