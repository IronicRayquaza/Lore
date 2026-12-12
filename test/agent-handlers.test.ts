import { describe, expect, it } from 'vitest';
import { getCurrentDecision } from '../src/agent/handlers';

describe('get-current-decision handler', () => {
  it('returns the current decision with its source, marked as sample data', async () => {
    // Forge adds its own fields to the payload; they must not break the call.
    const reply = await getCurrentDecision({ subject: 'session storage', context: {} });
    expect(reply).toMatchObject({
      current: [
        {
          choice: 'Redis for session storage',
          sources: [{ url: expect.stringContaining('/browse/ENG-42') }],
        },
      ],
      contested: false,
      note: expect.stringContaining('Sample data'),
    });
  });

  it('says so when nothing is recorded', async () => {
    expect(await getCurrentDecision({ subject: 'office plants' })).toMatchObject({
      subject: null,
      current: [],
    });
  });

  it.each([[{}], [{ subject: ' ' }], [undefined]])('explains bad input %j', async (payload) => {
    expect(await getCurrentDecision(payload)).toEqual({
      error: expect.stringContaining('session storage'),
    });
  });
});
