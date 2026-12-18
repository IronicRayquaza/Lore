// Forge SQL schema migrations for the M4 ledger (Member A).
//
// Rules: one statement per entry (Forge SQL runs one statement per query);
// append only, never edit or reorder a shipped entry. The runner records each
// applied name in __migrations, so an entry runs once per installation. Forge SQL has no foreign keys, so LedgerRepo keeps the
// relationships. Times are epoch milliseconds (BIGINT) and become ISO strings
// in the contract types.
import { migrationRunner } from '@forge/sql';

/** Ordered list of [name, ddl]. Append only; never edit a shipped entry. */
export const MIGRATIONS: ReadonlyArray<readonly [string, string]> = [
  [
    'v001_create_subjects',
    `CREATE TABLE IF NOT EXISTS subjects (
      id VARCHAR(36) NOT NULL,
      canonical_name VARCHAR(255) NOT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (id)
    )`,
  ],
  [
    'v002_create_subject_aliases',
    `CREATE TABLE IF NOT EXISTS subject_aliases (
      alias VARCHAR(255) NOT NULL,
      subject_id VARCHAR(36) NOT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (alias),
      KEY idx_subject_aliases_subject (subject_id)
    )`,
  ],
  [
    'v003_create_decisions',
    `CREATE TABLE IF NOT EXISTS decisions (
      id VARCHAR(36) NOT NULL,
      subject_id VARCHAR(36) NOT NULL,
      choice VARCHAR(500) NOT NULL,
      rationale TEXT NOT NULL,
      quote VARCHAR(280) NOT NULL,
      owner_ari VARCHAR(255) NULL,
      confidence DOUBLE NOT NULL,
      status VARCHAR(16) NOT NULL,
      valid_from BIGINT NOT NULL,
      valid_to BIGINT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (id),
      KEY idx_decisions_subject_valid (subject_id, valid_to)
    )`,
  ],
  [
    'v004_create_sources',
    `CREATE TABLE IF NOT EXISTS sources (
      id VARCHAR(36) NOT NULL,
      decision_id VARCHAR(36) NOT NULL,
      ari VARCHAR(255) NOT NULL,
      container_ari VARCHAR(255) NOT NULL,
      kind VARCHAR(32) NOT NULL,
      version INT NULL,
      url VARCHAR(2048) NOT NULL,
      title VARCHAR(500) NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (id),
      KEY idx_sources_ari (ari),
      KEY idx_sources_container (container_ari),
      KEY idx_sources_decision (decision_id)
    )`,
  ],
  [
    'v005_create_decision_edges',
    `CREATE TABLE IF NOT EXISTS decision_edges (
      id VARCHAR(36) NOT NULL,
      from_id VARCHAR(36) NOT NULL,
      to_id VARCHAR(36) NOT NULL,
      type VARCHAR(16) NOT NULL,
      classified_by VARCHAR(8) NOT NULL,
      confidence DOUBLE NOT NULL,
      classified_at BIGINT NOT NULL,
      PRIMARY KEY (id),
      KEY idx_edges_to_type (to_id, type),
      KEY idx_edges_from (from_id)
    )`,
  ],
  [
    'v006_create_jobs',
    `CREATE TABLE IF NOT EXISTS jobs (
      id VARCHAR(36) NOT NULL,
      source_ari VARCHAR(255) NOT NULL,
      version INT NOT NULL,
      state VARCHAR(16) NOT NULL,
      error TEXT NULL,
      tokens_used INT NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_jobs_source_version (source_ari, version)
    )`,
  ],
  // The migration runner records each name, so this ALTER runs once.
  ['v007_decisions_owner_name', 'ALTER TABLE decisions ADD COLUMN owner_name VARCHAR(200) NULL'],
  // Strict daily LLM token cap (src/extract/budget.ts): one row per UTC day.
  [
    'v008_create_llm_budget',
    `CREATE TABLE IF NOT EXISTS llm_budget (
      day VARCHAR(10) NOT NULL,
      tokens BIGINT NOT NULL DEFAULT 0,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (day)
    )`,
  ],
  // The latest version of each Confluence page Lore read, and whether that
  // read succeeded (Astra re-audit R05). Only ever moves to a higher version.
  [
    'v009_create_page_revisions',
    `CREATE TABLE IF NOT EXISTS page_revisions (
      page_ari VARCHAR(255) NOT NULL,
      version INT NOT NULL,
      outcome VARCHAR(16) NOT NULL,
      checked_version INT NULL,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (page_ari)
    )`,
  ],
];

/** Applies pending migrations and returns the names of all applied ones. */
export async function runMigrations(): Promise<string[]> {
  // migrationRunner is a module singleton; enqueue skips names it already has.
  for (const [name, ddl] of MIGRATIONS) {
    migrationRunner.enqueue(name, ddl);
  }
  await migrationRunner.run();
  const applied = await migrationRunner.list();
  return applied.map((m) => m.name);
}
