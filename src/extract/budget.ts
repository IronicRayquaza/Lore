// LLM cost guard (D4, Member A). Every Forge LLM token is billed to the app
// developer, so calls are OFF unless the Forge variable LLM_ENABLED is "true",
// and a daily token cap stops runaway spend. Usage is counted in KVS.
import { kvs } from '@forge/kvs';

export const DEFAULT_DAILY_TOKEN_CAP = 200_000;

export interface LlmSettings {
  enabled: boolean;
  dailyTokenCap: number;
}

export type BudgetCheck = { ok: true } | { ok: false; reason: 'llm-disabled' | 'daily-cap-reached' };

export interface Budget {
  check(): Promise<BudgetCheck>;
  record(tokens: number): Promise<void>;
}

export function settingsFromEnv(env: Record<string, string | undefined> = process.env): LlmSettings {
  const cap = Number(env['LLM_DAILY_TOKEN_CAP']);
  return {
    enabled: env['LLM_ENABLED'] === 'true',
    dailyTokenCap: Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : DEFAULT_DAILY_TOKEN_CAP,
  };
}

export interface CounterStore {
  get(key: string): Promise<number | undefined>;
  set(key: string, value: number): Promise<void>;
}

const kvsCounter: CounterStore = {
  get: (key) => kvs.get<number>(key),
  set: (key, value) => kvs.set(key, value),
};

export const usageKey = (now: Date): string => `llm-usage:${now.toISOString().slice(0, 10)}`;

export function createBudget(
  settings: LlmSettings = settingsFromEnv(),
  store: CounterStore = kvsCounter,
  now: () => Date = () => new Date(),
): Budget {
  return {
    async check() {
      if (!settings.enabled) return { ok: false, reason: 'llm-disabled' };
      const used = (await store.get(usageKey(now()))) ?? 0;
      return used >= settings.dailyTokenCap ? { ok: false, reason: 'daily-cap-reached' } : { ok: true };
    },
    async record(tokens) {
      if (!(tokens > 0)) return;
      const key = usageKey(now());
      await store.set(key, ((await store.get(key)) ?? 0) + tokens);
    },
  };
}
