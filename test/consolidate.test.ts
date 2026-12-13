import { describe, expect, it, vi } from 'vitest';
import { fakeBudget } from './helpers/fake-budget';
import type { LlmChat } from '../src/extract/llm';
import { LedgerRepo } from '../src/ledger/repo';
import { consolidateSubjects, readGroups } from '../src/resolve/consolidate';
import { createSqliteExecutor } from './helpers/sqlite-executor';

const PAGE = 'ari:cloud:confluence:c1:page/1';

const reply = (groups: unknown[], total = 800) =>
  ({
    choices: [
      {
        finish_reason: 'tool_use',
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 't', type: 'function', index: 0, function: { name: 'group_subjects', arguments: { groups } } }],
        },
      },
    ],
    usage: { total_tokens: total },
  }) as Awaited<ReturnType<LlmChat>>;

async function setup(enabled = true) {
  let clock = Date.parse('2026-12-12T00:00:00Z');
  const repo = new LedgerRepo({ db: createSqliteExecutor(), now: () => (clock += 1000) });
  const budget = fakeBudget(enabled ? undefined : 'llm-disabled');
  const spent = budget.spent;
  let marker: number | undefined;
  const names = ['payment provider', 'card payments', 'product search', 'payments processor'];
  const subjects = [];
  for (const name of names) {
    const s = await repo.createSubject(name);
    await repo.insertDecision({
      subjectId: s.id,
      choice: `choice for ${name}`,
      rationale: '',
      quote: 'q',
      ownerAri: null,
      confidence: 0.9,
      status: 'confirmed',
      validFrom: '2026-10-01T00:00:00.000Z',
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/p/1', title: 'p' },
    });
    subjects.push(s);
  }
  return {
    repo,
    budget,
    spent,
    subjects,
    deps: { getMarker: async () => marker, setMarker: async (v: number) => void (marker = v) },
  };
}

describe('readGroups (lenient)', () => {
  const names = ['session storage', 'session store', 'payment provider'];

  it('reads well-formed groups', () => {
    expect(readGroups({ groups: [{ members: [1, 2], confidence: 0.9 }] }, names)).toEqual([{ members: [1, 2], confidence: 0.9 }]);
  });

  it('accepts numbers as text, names instead of numbers, percentages and a missing confidence', () => {
    expect(
      readGroups(
        {
          groups: [
            { members: ['1', ' 2 '], confidence: '0.85' },
            { members: ['Session Storage', 'payment provider', 'nope'], confidence: 92 },
            { members: [2, 3] },
          ],
        },
        names,
      ),
    ).toEqual([
      { members: [1, 2], confidence: 0.85 },
      { members: [1, 3], confidence: 0.92 },
      { members: [2, 3], confidence: 0.7 },
    ]);
  });

  it('accepts the whole answer or the list as a JSON string, and ignores junk', () => {
    expect(readGroups(JSON.stringify({ groups: [{ members: [1, 2], confidence: 1 }] }), names)).toHaveLength(1);
    expect(readGroups({ groups: JSON.stringify([{ members: [1, 2], confidence: 1 }]) }, names)).toHaveLength(1);
    expect(readGroups({ groups: 'nonsense' }, names)).toEqual([]);
    expect(readGroups(null, names)).toEqual([]);
  });
});

describe('consolidateSubjects', () => {
  it('merges confident groups into the oldest subject, keeping every name as an alias', async () => {
    const { repo, budget, spent, subjects, deps } = await setup();
    const llm = vi.fn<LlmChat>().mockResolvedValue(
      reply([
        { members: [2, 1, 4], confidence: 0.9 },
        { members: [3, 1], confidence: 0.5 },
      ]),
    );
    const result = await consolidateSubjects({ repo, budget, llm, ...deps });
    expect(result).toMatchObject({ status: 'done', tokens: 800 });
    expect(result.merged).toEqual([
      [subjects[0].id, subjects[1].id],
      [subjects[0].id, subjects[3].id],
    ]);
    expect(spent).toEqual([800]);
    expect((await repo.findSubjectByAlias('card payments'))?.id).toBe(subjects[0].id);
    expect((await repo.current(subjects[0].id))).toHaveLength(3);
    expect(await repo.getSubject(subjects[2].id)).not.toBeNull();

    const prompt = llm.mock.calls[0][0].messages[1].content as string;
    expect(prompt).toContain('1. payment provider (e.g. "choice for payment provider")');
  });

  it('does not pay again until a new subject appears', async () => {
    const { repo, budget, deps } = await setup();
    const llm = vi.fn<LlmChat>().mockResolvedValue(reply([]));
    await consolidateSubjects({ repo, budget, llm, ...deps });
    expect(await consolidateSubjects({ repo, budget, llm, ...deps })).toMatchObject({ status: 'nothing new' });
    expect(llm).toHaveBeenCalledOnce();
    await repo.createSubject('feature flags');
    await consolidateSubjects({ repo, budget, llm, ...deps });
    expect(llm).toHaveBeenCalledTimes(2);
  });

  it('merges when the model sends numbers as text (the final-run failure)', async () => {
    const { repo, budget, subjects, deps } = await setup();
    const llm = vi.fn<LlmChat>().mockResolvedValue(reply([{ members: ['1', '2'], confidence: '0.9' }]));
    const result = await consolidateSubjects({ repo, budget, llm, ...deps });
    expect(result.merged).toEqual([[subjects[0].id, subjects[1].id]]);
  });

  it('ignores bad member numbers and never calls the LLM while it is off', async () => {
    const { repo, budget, deps } = await setup();
    const llm = vi.fn<LlmChat>().mockResolvedValue(reply([{ members: [1, 99, 1], confidence: 0.95 }]));
    expect((await consolidateSubjects({ repo, budget, llm, ...deps })).merged).toEqual([]);

    const off = await setup(false);
    const offLlm = vi.fn<LlmChat>();
    expect(await consolidateSubjects({ repo: off.repo, budget: off.budget, llm: offLlm, ...off.deps })).toMatchObject({
      status: 'llm-disabled',
    });
    expect(offLlm).not.toHaveBeenCalled();
  });
});
