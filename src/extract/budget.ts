// LLM cost guard (D4, Member A). Every Forge LLM token is billed to the app
// developer, so calls are OFF unless the Forge variable LLM_ENABLED is "true",
// and a strict daily token cap stops runaway spend.
//
// Strict: before each call, its worst case (estimated input + max output) is
// reserved with one atomic SQL UPDATE that only succeeds while the day's total
// stays within the cap, so parallel jobs can't overshoot together. After the
// call, the reservation is replaced by the real count. Days are UTC.
import { forgeSql, type SqlExecutor } from '../ledger/db';

export const DEFAULT_DAILY_TOKEN_CAP = 200_000;

export interface LlmSettings {
  enabled: boolean;
  dailyTokenCap: number;
}

export type Refusal = 'llm-disabled' | 'daily-cap-reached';
export type BudgetCheck = { ok: true } | { ok: false; reason: Refusal };
export interface Reservation {
  day: string;
  tokens: number;
}

export interface Budget {
  /** Cheap pre-check (not a guarantee); use before preparing work. */
  check(): Promise<BudgetCheck>;
  /** Atomically reserves tokens for one call, or refuses. */
  reserve(tokens: number): Promise<{ ok: true; reservation: Reservation } | { ok: false; reason: Refusal }>;
  /** Replaces a reservation with what the call really used. */
  settle(reservation: Reservation, actualTokens: number): Promise<void>;
}

/** Thrown by the LLM gate when a call is refused; callers defer the work. */
export class BudgetRefusedError extends Error {
  constructor(readonly reason: Refusal) {
    super(`LLM call refused: ${reason}`);
  }
}

export function settingsFromEnv(env: Record<string, string | undefined> = process.env): LlmSettings {
  const cap = Number(env['LLM_DAILY_TOKEN_CAP']);
  return {
    enabled: env['LLM_ENABLED'] === 'true',
    dailyTokenCap: Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : DEFAULT_DAILY_TOKEN_CAP,
  };
}

export const utcDay = (now: Date): string => now.toISOString().slice(0, 10);

export function createBudget(
  settings: LlmSettings = settingsFromEnv(),
  db: SqlExecutor = forgeSql,
  now: () => Date = () => new Date(),
): Budget {
  const used = async (day: string) => {
    const rows = await db.select<{ tokens: number | string }>('SELECT tokens FROM llm_budget WHERE day = ?', [day]);
    return rows[0] ? Number(rows[0].tokens) : 0;
  };
  return {
    async check() {
      if (!settings.enabled) return { ok: false, reason: 'llm-disabled' };
      return (await used(utcDay(now()))) >= settings.dailyTokenCap
        ? { ok: false, reason: 'daily-cap-reached' }
        : { ok: true };
    },
    async reserve(tokens) {
      if (!settings.enabled) return { ok: false, reason: 'llm-disabled' };
      const day = utcDay(now());
      const want = Math.max(1, Math.ceil(tokens));
      await db.execute('INSERT IGNORE INTO llm_budget (day, tokens, updated_at) VALUES (?, 0, ?)', [day, Date.now()]);
      const granted = await db.execute(
        'UPDATE llm_budget SET tokens = tokens + ?, updated_at = ? WHERE day = ? AND tokens + ? <= ?',
        [want, Date.now(), day, want, settings.dailyTokenCap],
      );
      return granted > 0 ? { ok: true, reservation: { day, tokens: want } } : { ok: false, reason: 'daily-cap-reached' };
    },
    async settle(reservation, actualTokens) {
      const actual = Math.max(0, Math.ceil(actualTokens));
      if (actual === reservation.tokens) return;
      await db.execute('UPDATE llm_budget SET tokens = tokens - ? + ?, updated_at = ? WHERE day = ?', [
        reservation.tokens,
        actual,
        Date.now(),
        reservation.day,
      ]);
    },
  };
}
