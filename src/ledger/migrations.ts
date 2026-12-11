// Forge SQL schema migrations (Member A).
// T02 adds the six ledger tables here as v001..v00n entries. Each entry runs
// once per install; DDL must be idempotent (CREATE TABLE IF NOT EXISTS).
import { migrationRunner } from '@forge/sql';

/** Ordered list of [name, ddl]. Append only; never edit a shipped entry. */
export const MIGRATIONS: ReadonlyArray<readonly [string, string]> = [];

/** Applies pending migrations and returns the names of all applied ones. */
export async function runMigrations(): Promise<string[]> {
  let runner = migrationRunner;
  for (const [name, ddl] of MIGRATIONS) {
    runner = runner.enqueue(name, ddl);
  }
  await runner.run();
  const applied = await migrationRunner.list();
  return applied.map((m: { name: string }) => m.name);
}
