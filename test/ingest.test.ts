import { beforeEach, describe, expect, it, vi } from 'vitest';

// Stand-in for the Forge async events queue so tests run outside Forge.
const push = vi.fn();
vi.mock('@forge/events', () => ({
  Queue: vi.fn().mockImplementation(function () {
    return { push };
  }),
}));

const { enqueue } = await import('../src/ingest/handlers');

describe('ingest enqueue', () => {
  beforeEach(() => push.mockReset());

  it('does nothing for an empty batch', async () => {
    await enqueue([]);
    expect(push).not.toHaveBeenCalled();
  });

  it('wraps each job in an event body', async () => {
    await enqueue([{ sourceAri: 'ari:cloud:confluence::page/1', version: 3 }]);
    expect(push).toHaveBeenCalledWith([
      { body: { sourceAri: 'ari:cloud:confluence::page/1', version: 3 } },
    ]);
  });
});
