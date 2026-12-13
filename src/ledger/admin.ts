// Dev-only ledger admin (Member A, T20 prep): export the ledger for the eval,
// or reset it before a clean re-run. No web trigger, because an inbound URL
// costs the app its Runs on Atlassian status.
//
// A five-minute scheduled check reads the Forge variable ADMIN_ACTION, e.g.
// "export:7f3a", "reset:9b21" or "relabel:c4d2". Each request runs once (the
// last one is kept in KVS).
//   export   writes the ledger to the logs as numbered chunks,
//            LEDGER-EXPORT <nonce> <i>/<n> <base64 chunk>, which
//            scripts/fetch-ledger.mjs reassembles from `forge logs`;
//   reset    empties the ledger and the backfill cursors (full re-run);
//   relabel  undoes supersession labels and lets consolidation run again,
//            keeping the extracted decisions (re-run without re-extracting);
//   reopen   undoes every owner review (free, no LLM): e.g. puts a settled
//            contradiction back to Contested so judges can review it.
import { kvs } from '@forge/kvs';
import { GO_LIVE_CONFIDENCE } from '../ingest/pipeline';
import { kvsReviewLog, undoReviews, type ReviewLog } from '../actions/review-log';
import { CONSOLIDATE_MARKER_KEY } from '../resolve/consolidate';
import { LedgerRepo } from './repo';

const LAST_NONCE_KEY = 'admin:last-nonce';
const BACKFILL_STATE_KEY = 'backfill:state';
const CHUNK_CHARS = 3000;

export type AdminAction = { kind: 'export' | 'reset' | 'relabel' | 'reopen'; nonce: string };

export function parseAdminAction(value: string | undefined): AdminAction | null {
  const m = /^(export|reset|relabel|reopen):([A-Za-z0-9-]{4,64})$/.exec((value ?? '').trim());
  return m ? { kind: m[1] as AdminAction['kind'], nonce: m[2] } : null;
}

/** Splits text into log-sized base64 chunks. */
export function exportChunks(nonce: string, json: string): string[] {
  const b64 = Buffer.from(json, 'utf8').toString('base64');
  const parts: string[] = [];
  for (let i = 0; i < b64.length; i += CHUNK_CHARS) parts.push(b64.slice(i, i + CHUNK_CHARS));
  return parts.map((p, i) => `LEDGER-EXPORT ${nonce} ${i + 1}/${parts.length} ${p}`);
}

export interface AdminDeps {
  repo: LedgerRepo;
  action: string | undefined;
  getLastNonce: () => Promise<string | undefined>;
  setLastNonce: (nonce: string) => Promise<void>;
  clearBackfill: () => Promise<void>;
  /** Lets the next consolidation run even though no subject is new. */
  clearConsolidateMarker: () => Promise<void>;
  reviewLog: ReviewLog;
  log: (line: string) => void;
}

/** Returns what it did, for tests and logs. */
export async function runAdminTick(deps: AdminDeps): Promise<string> {
  const action = parseAdminAction(deps.action);
  if (!action) return 'idle';
  // Remember the whole action: "reset:run2" and "export:run2" are different requests.
  const done = `${action.kind}:${action.nonce}`;
  if ((await deps.getLastNonce()) === done) return 'already done';
  await deps.setLastNonce(done);

  if (action.kind === 'reset') {
    await deps.repo.resetAll();
    await deps.clearBackfill();
    deps.log(`LEDGER-RESET ${action.nonce} done`);
    return 'reset';
  }
  if (action.kind === 'reopen') {
    const { undone } = await undoReviews(deps.repo, deps.reviewLog);
    deps.log(`LEDGER-REOPEN ${action.nonce} undid ${undone} review(s)`);
    return 'reopen';
  }
  if (action.kind === 'relabel') {
    await deps.repo.resetLabels(GO_LIVE_CONFIDENCE);
    await deps.clearConsolidateMarker();
    deps.log(`LEDGER-RELABEL ${action.nonce} done`);
    return 'relabel';
  }
  const dump = { ...(await deps.repo.exportAll()), jobs: await deps.repo.jobCounts() };
  for (const line of exportChunks(action.nonce, JSON.stringify(dump))) deps.log(line);
  return 'exported';
}

export async function onAdminTick(): Promise<void> {
  const result = await runAdminTick({
    repo: new LedgerRepo(),
    action: process.env['ADMIN_ACTION'],
    getLastNonce: () => kvs.get<string>(LAST_NONCE_KEY),
    setLastNonce: (nonce) => kvs.set(LAST_NONCE_KEY, nonce),
    clearBackfill: () => kvs.delete(BACKFILL_STATE_KEY),
    clearConsolidateMarker: () => kvs.delete(CONSOLIDATE_MARKER_KEY),
    reviewLog: kvsReviewLog,
    log: (line) => console.log(line),
  });
  if (result !== 'idle' && result !== 'already done') console.log('admin:', result);
}
