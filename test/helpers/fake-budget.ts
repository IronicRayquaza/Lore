import type { Budget, Refusal } from '../../src/extract/budget';

/** A budget that grants every call (or refuses all) and records settled tokens. */
export function fakeBudget(refuse?: Refusal): Budget & { spent: number[] } {
  const spent: number[] = [];
  return {
    spent,
    check: async () => (refuse ? { ok: false, reason: refuse } : { ok: true }),
    reserve: async (tokens) => (refuse ? { ok: false, reason: refuse } : { ok: true, reservation: { day: 'd', tokens } }),
    settle: async (_r, actual) => void spent.push(actual),
  };
}
