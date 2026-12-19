// Forge's KVS and LLM clients look for the Forge runtime when imported.
// Tests never use them directly (budget and extraction take injected
// stand-ins), so they are stubbed for every test file.
import { vi } from 'vitest';

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: vi.fn(async () => undefined),
    set: vi.fn(async () => undefined),
    query: () => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) }),
  },
  WhereConditions: { beginsWith: (key: string) => key },
  default: {},
}));

vi.mock('@forge/llm', () => ({
  chat: vi.fn(async () => {
    throw new Error('tests must not call the real Forge LLM');
  }),
}));
