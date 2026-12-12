import { describe, expect, it, vi } from 'vitest';
import { exportChunks, parseAdminAction, runAdminTick, type AdminDeps } from '../src/ledger/admin';
import { LedgerRepo } from '../src/ledger/repo';
import { createSqliteExecutor } from './helpers/sqlite-executor';

const PAGE = 'ari:cloud:confluence:c1:page/1';

async function seeded() {
  const repo = new LedgerRepo({ db: createSqliteExecutor() });
  const s = await repo.createSubject('session storage');
  await repo.insertDecision({
    subjectId: s.id,
    choice: 'Postgres',
    rationale: '',
    quote: 'We use Postgres.',
    ownerAri: null,
    confidence: 0.9,
    status: 'confirmed',
    validFrom: '2026-09-14T00:00:00.000Z',
    source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/p/1', title: 'p' },
  });
  await repo.claimJob(PAGE, 1);
  await repo.finishJob(PAGE, 1, { state: 'done' });
  return repo;
}

function deps(repo: LedgerRepo, action: string | undefined): AdminDeps & { lines: string[]; clearBackfill: ReturnType<typeof vi.fn> } {
  let last: string | undefined;
  const lines: string[] = [];
  return {
    repo,
    action,
    getLastNonce: async () => last,
    setLastNonce: async (n) => void (last = n),
    clearBackfill: vi.fn(async () => {}),
    log: (l) => void lines.push(l),
    lines,
  };
}

/** What scripts/fetch-ledger.mjs does with the log lines. */
function reassemble(lines: string[]): unknown {
  const parts = lines
    .map((l) => /^LEDGER-EXPORT \S+ (\d+)\/(\d+) (\S+)$/.exec(l))
    .filter((m): m is RegExpExecArray => m !== null)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  return JSON.parse(Buffer.from(parts.map((m) => m[3]).join(''), 'base64').toString('utf8'));
}

describe('ledger admin', () => {
  it('only accepts export:<nonce> or reset:<nonce>', () => {
    expect(parseAdminAction('export:run-1')).toEqual({ kind: 'export', nonce: 'run-1' });
    expect(parseAdminAction('reset:9b21')).toEqual({ kind: 'reset', nonce: '9b21' });
    for (const bad of [undefined, '', 'export', 'drop:1234', 'reset:a b']) expect(parseAdminAction(bad)).toBeNull();
  });

  it('exports the ledger as numbered chunks that reassemble exactly', async () => {
    const repo = await seeded();
    const d = deps(repo, 'export:run-1');
    expect(await runAdminTick(d)).toBe('exported');
    const dump = reassemble(d.lines) as { decisions: unknown[]; jobs: unknown };
    expect(dump.decisions).toHaveLength(1);
    expect(dump.jobs).toEqual({ done: 1 });
    expect(exportChunks('n', 'x'.repeat(10_000)).length).toBeGreaterThan(1);
  });

  it('runs each nonce once, and does nothing without an action', async () => {
    const repo = await seeded();
    const d = deps(repo, 'reset:abcd');
    expect(await runAdminTick(d)).toBe('reset');
    expect(await runAdminTick(d)).toBe('already done');
    expect(d.clearBackfill).toHaveBeenCalledOnce();
    expect(await repo.exportAll()).toEqual({ subjects: [], decisions: [], edges: [] });
    expect(await runAdminTick(deps(repo, undefined))).toBe('idle');
  });

  it('treats the same nonce with a different action as a new request', async () => {
    const repo = await seeded();
    let last: string | undefined;
    const shared = { getLastNonce: async () => last, setLastNonce: async (n: string) => void (last = n) };
    expect(await runAdminTick({ ...deps(repo, 'reset:run2'), ...shared })).toBe('reset');
    expect(await runAdminTick({ ...deps(repo, 'export:run2'), ...shared })).toBe('exported');
  });
});
