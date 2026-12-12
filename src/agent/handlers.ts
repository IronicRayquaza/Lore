// M7/M8 actions (Member B), called by both the Rovo agent and the MCP server.
// T06 wires one action, answered by the mock ledger; T17 and T18 add the other
// three and swap the mock for the real action layer (T15).
import { GetCurrentDecisionInput, type GetCurrentDecisionOutput } from '../../packages/schema';
import { createMockActions } from './mock';

const actions = createMockActions();

/** Tells the agent, and whoever reads its answer, that this isn't real yet. */
const SAMPLE_NOTE = 'Sample data: say so in the answer. The real ledger is not connected yet.';

export type CurrentDecisionReply =
  | (GetCurrentDecisionOutput & { note: string })
  | { error: string };

export async function getCurrentDecision(payload: unknown): Promise<CurrentDecisionReply> {
  const input = GetCurrentDecisionInput.safeParse(payload);
  if (!input.success) {
    return { error: 'Give a subject of 1 to 200 characters, for example "session storage".' };
  }
  return { ...(await actions.getCurrentDecision(input.data)), note: SAMPLE_NOTE };
}
