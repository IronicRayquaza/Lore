// In-memory SQLite stand-in for Forge SQL (MySQL/TiDB dialect) in tests.
// It loads the real migrations, translating the few MySQL-only bits, so the
// LedgerRepo queries run against real tables, joins and NULL semantics.
import { DatabaseSync } from 'node:sqlite';
import type { SqlExecutor, SqlParam } from '../../src/ledger/db';
import { MIGRATIONS } from '../../src/ledger/migrations';

/** MySQL DDL -> SQLite DDL: drop secondary KEYs, keep UNIQUE constraints (ALTERs pass through). */
export function toSqliteDdl(ddl: string): string {
  return ddl
    .replace(/,\s*UNIQUE KEY \w+ \(([^)]*)\)/g, ', UNIQUE ($1)')
    .replace(/,\s*KEY \w+ \([^)]*\)/g, '');
}

function toSqliteQuery(query: string): string {
  return query.replace(/\bINSERT IGNORE\b/g, 'INSERT OR IGNORE');
}

export function createSqliteExecutor(): SqlExecutor & { db: DatabaseSync } {
  const db = new DatabaseSync(':memory:');
  for (const [, ddl] of MIGRATIONS) db.exec(toSqliteDdl(ddl));
  return {
    db,
    async select<Row>(query: string, params: SqlParam[] = []): Promise<Row[]> {
      return db.prepare(toSqliteQuery(query)).all(...params) as Row[];
    },
    async execute(query: string, params: SqlParam[] = []): Promise<number> {
      return Number(db.prepare(toSqliteQuery(query)).run(...params).changes);
    },
  };
}
