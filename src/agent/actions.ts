// The action layer every surface calls: badge, issue panel, Rovo agent, MCP.
// Sample data for now, matched to the seeded demo site. When the real layer
// lands (T15), swap it in here and set SAMPLE to false; nothing else changes.
import type { PrecedentActions } from '../../packages/schema';
import { createMockActions } from './mock';
import { createSeedLedger } from './mock/seed-ledger';

export const SAMPLE = true;
export const actions: PrecedentActions = createMockActions({ ledger: createSeedLedger() });
