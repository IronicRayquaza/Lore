import { describe, expect, it, vi } from 'vitest';

const enqueue = vi.fn();
const run = vi.fn();
const list = vi.fn();
vi.mock('@forge/sql', () => ({
  migrationRunner: { enqueue, run, list },
  sql: {},
}));

const { MIGRATIONS, runMigrations } = await import('../src/ledger/migrations');

describe('ledger migrations', () => {
  it('creates the six ledger tables, plus the LLM budget and page revision tables', () => {
    const tables = MIGRATIONS.flatMap(([, ddl]) => /CREATE TABLE IF NOT EXISTS (\w+)/.exec(ddl)?.[1] ?? []);
    expect(tables).toEqual(['subjects', 'subject_aliases', 'decisions', 'sources', 'decision_edges', 'jobs', 'llm_budget', 'page_revisions']);
  });

  it('has unique, ordered names and one statement each', () => {
    const names = MIGRATIONS.map(([name]) => name);
    expect(new Set(names).size).toBe(names.length);
    names.forEach((name, i) => expect(name.startsWith(`v${String(i + 1).padStart(3, '0')}_`)).toBe(true));
    for (const [, ddl] of MIGRATIONS) {
      expect(ddl).not.toContain(';');
      expect(ddl).toMatch(/^(CREATE TABLE IF NOT EXISTS|ALTER TABLE) /);
    }
  });

  it('has the indexes the read paths need', () => {
    const all = MIGRATIONS.map(([, ddl]) => ddl).join('\n');
    expect(all).toContain('KEY idx_decisions_subject_valid (subject_id, valid_to)');
    expect(all).toContain('KEY idx_edges_to_type (to_id, type)');
    expect(all).toContain('KEY idx_sources_ari (ari)');
    expect(all).toContain('UNIQUE KEY uq_jobs_source_version (source_ari, version)');
  });

  it('enqueues every migration, runs them and reports what is applied', async () => {
    list.mockResolvedValue([{ id: 1, name: 'v001_create_subjects', migratedAt: new Date() }]);
    expect(await runMigrations()).toEqual(['v001_create_subjects']);
    expect(enqueue.mock.calls.map(([name]) => name)).toEqual(MIGRATIONS.map(([name]) => name));
    expect(run).toHaveBeenCalledOnce();
  });
});
