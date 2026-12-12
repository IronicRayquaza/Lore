// M3 Resolve (Member A). Step 1 only for now: exact alias, else a new
// subject. T09 adds keyword LIKE and the LLM pick between candidates.
import type { Subject } from '../../packages/schema';
import type { LedgerRepo } from '../ledger/repo';

export async function resolveSubject(repo: LedgerRepo, name: string): Promise<Subject> {
  return (await repo.findSubjectByAlias(name)) ?? repo.createSubject(name);
}
