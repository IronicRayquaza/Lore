// M4 Ledger lifecycle (Member A): applies the migrations in ./migrations.
import { Queue } from '@forge/events';
import { runMigrations } from './migrations';

const migrateQueue = new Queue({ key: 'migrate-queue' });

/**
 * Fires on install, on every major-version upgrade and hourly. Migrations run
 * in a queue consumer (up to 900 s) rather than here (55 s limit).
 */
export async function onInstall(): Promise<void> {
  await migrateQueue.push({ body: { reason: 'install-or-upgrade' } });
}

/** Queue consumer that applies any pending schema migrations. */
export async function onMigrate(): Promise<void> {
  const applied = await runMigrations();
  console.log('ledger: migrations applied', applied);
}
