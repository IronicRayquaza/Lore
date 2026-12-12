// The action layer every surface calls: badge, issue panel, Rovo agent, MCP.
// The real layer (T15, src/actions) reads the ledger; the sample one is matched
// to the seeded demo site. The Forge variable LEDGER_SOURCE picks: "real" for
// the ledger, anything else (or unset) for sample data.
import type { PrecedentActions } from '../../packages/schema';
import { createLedgerActions } from '../actions';
import { createMockActions } from './mock';
import { createSeedLedger } from './mock/seed-ledger';

export const SAMPLE = process.env['LEDGER_SOURCE'] !== 'real';
export const actions: PrecedentActions = SAMPLE
  ? createMockActions({ ledger: createSeedLedger() })
  : createLedgerActions();
