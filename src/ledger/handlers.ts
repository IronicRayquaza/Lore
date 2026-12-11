// M4 Ledger lifecycle (Member A). T01 wires the plumbing; T02 adds the tables.
import { Queue } from '@forge/events';
import { runMigrations } from './migrations';

const migrateQueue = new Queue({ key: 'migrate-queue' });

/**
 * Fires on install and on every major-version upgrade. Migrations run in a
 * queue consumer (up to 900 s) rather than here (55 s limit).
 */
export async function onInstall(): Promise<void> {
  await migrateQueue.push({ action: 'install-or-upgrade' } as Record<string, unknown>);
}

/** Queue consumer that applies any pending schema migrations. */
export async function onMigrate(): Promise<void> {
  const applied = await runMigrations();
  console.log('ledger: migrations applied', applied);
}
