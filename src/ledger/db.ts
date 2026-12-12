// Thin seam over Forge SQL so LedgerRepo can be tested without Forge.
import { sql } from '@forge/sql';
import type { UpdateQueryResponse } from '@forge/sql';

export type SqlParam = string | number | null;

export interface SqlExecutor {
  /** Runs a SELECT and returns its rows. */
  select<Row>(query: string, params?: SqlParam[]): Promise<Row[]>;
  /** Runs an INSERT, UPDATE or DELETE and returns the affected row count. */
  execute(query: string, params?: SqlParam[]): Promise<number>;
}

export const forgeSql: SqlExecutor = {
  async select<Row>(query: string, params: SqlParam[] = []): Promise<Row[]> {
    const result = await sql.prepare<Row>(query).bindParams(...params).execute();
    return result.rows as Row[];
  },
  async execute(query: string, params: SqlParam[] = []): Promise<number> {
    const result = await sql.prepare<UpdateQueryResponse>(query).bindParams(...params).execute();
    return result.rows.affectedRows;
  },
};

/** "?, ?, ?" for an IN (...) list of n values. */
export function placeholders(n: number): string {
  if (n < 1) throw new RangeError('placeholders needs at least one value');
  return Array.from({ length: n }, () => '?').join(', ');
}
