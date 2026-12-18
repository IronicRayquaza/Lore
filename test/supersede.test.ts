import { describe, expect, it, vi } from 'vitest';
import type { Decision } from '../packages/schema';
import type { LlmChat } from '../src/extract/llm';
import { LedgerRepo, type NewDecision } from '../src/ledger/repo';
import { applyLabels, buildClassifyPrompt, createClassifier, order } from '../src/resolve/supersede';
import { createSqliteExecutor } from './helpers/sqlite-executor';

const PAGE = 'ari:cloud:confluence:c1:page/1';

async function setup() {
  const repo = new LedgerRepo({ db: createSqliteExecutor() });
  const subject = await repo.createSubject('session storage');
  const add = (choice: string, date: string, extra: Partial<NewDecision> = {}) =>
    repo.insertDecision({
      subjectId: subject.id,
      choice,
      rationale: '',
      quote: `We use ${choice}.`,
      ownerAri: null,
      ownerName: 'Asha Rao',
      confidence: 0.9,
      status: 'confirmed',
      validFrom: `${date}T00:00:00.000Z`,
      source: { ari: PAGE, containerAri: PAGE, kind: 'confluence-page', version: 1, url: 'https://x/p/1', title: 'p' },
      ...extra,
    });
  return { repo, subject, add };
}

const toolReply = (labels: unknown[], total = 500) =>
  ({
    choices: [
      {
        finish_reason: 'tool_use',
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 't', type: 'function', index: 0, function: { name: 'label_pairs', arguments: { labels } } }],
        },
      },
    ],
    usage: { total_tokens: total },
  }) as Awaited<ReturnType<LlmChat>>;

describe('classifier', () => {
  it('orders each pair by date and maps pair numbers back to decisions', async () => {
    const { add } = await setup();
    const postgres = await add('Postgres', '2026-09-14');
    const redis = await add('Redis', '2026-11-20');
    const llm = vi.fn<LlmChat>().mockResolvedValue(toolReply([{ pair: 1, relation: 'SUPERSEDES', confidence: 0.9 }, { pair: 9, relation: 'REFINES', confidence: 1 }]));

    const result = await createClassifier(llm)('session storage', redis, [postgres]);
    expect(result).toEqual({ labels: [{ existingId: postgres.id, relation: 'SUPERSEDES', confidence: 0.9 }], tokens: 500 });

    const user = llm.mock.calls[0][0].messages[1].content as string;
    expect(user.indexOf('EARLIER: "Postgres"')).toBeLessThan(user.indexOf('LATER: "Redis"'));
  });

  it('puts the later decision second even when it arrives first', async () => {
    const { add } = await setup();
    const postgres = await add('Postgres', '2026-09-14');
    const redis = await add('Redis', '2026-11-20');
    expect(order(postgres, redis)).toEqual({ later: redis, earlier: postgres });
    const user = buildClassifyPrompt('session storage', postgres, [redis]).messages[1].content as string;
    expect(user).toMatch(/EARLIER: "Postgres"[\s\S]*LATER: "Redis"/);
  });

  it('returns no labels for an answer it cannot read, but still counts tokens', async () => {
    const { add } = await setup();
    const a = await add('Postgres', '2026-09-14');
    const b = await add('Redis', '2026-11-20');
    const llm = vi.fn<LlmChat>().mockResolvedValue(toolReply([{ pair: 1, relation: 'MAYBE', confidence: 2 }], 120));
    expect(await createClassifier(llm)('s', b, [a])).toEqual({ labels: [], tokens: 120 });
  });

  it('drops out-of-range pairs and pairs labelled two different ways; keeps one of a repeat (R07)', async () => {
    const { add } = await setup();
    const a = await add('Postgres', '2026-09-14');
    const b = await add('MySQL', '2026-10-01');
    const c = await add('Redis', '2026-11-20');
    const llm = vi.fn<LlmChat>().mockResolvedValue(
      toolReply([
        { pair: 1, relation: 'SUPERSEDES', confidence: 0.6 },
        { pair: 1, relation: 'SUPERSEDES', confidence: 0.9 },
        { pair: 2, relation: 'SUPERSEDES', confidence: 0.9 },
        { pair: 2, relation: 'REAFFIRMS', confidence: 0.9 },
        { pair: 7, relation: 'UNRELATED', confidence: 1 },
      ]),
    );
    const { labels } = await createClassifier(llm)('s', c, [a, b]);
    expect(labels).toEqual([{ existingId: a.id, relation: 'SUPERSEDES', confidence: 0.9 }]);
  });

  it('keeps valid labels next to a malformed row (R07 re-audit)', async () => {
    const { add } = await setup();
    const a = await add('Postgres', '2026-09-14');
    const b = await add('MySQL', '2026-10-01');
    const c = await add('Redis', '2026-11-20');
    const llm = vi.fn<LlmChat>().mockResolvedValue(
      toolReply([
        { pair: 1, relation: 'SUPERSEDES', confidence: 0.9 },
        { pair: 0, relation: 'UNRELATED', confidence: 1 },
        { pair: -2, relation: 'REFINES', confidence: 1 },
        { pair: 2.5, relation: 'REFINES', confidence: 1 },
        { pair: 2, relation: 'MAYBE', confidence: 1 },
        { pair: 2, relation: 'REFINES', confidence: 7 },
        { pair: 2, relation: 'REFINES' },
        'junk',
        null,
      ] as never),
    );
    const { labels } = await createClassifier(llm)('s', c, [a, b]);
    expect(labels).toEqual([{ existingId: a.id, relation: 'SUPERSEDES', confidence: 0.9 }]);
  });

  it('returns no labels when the answer has no labels list', async () => {
    const { add } = await setup();
    const a = await add('Postgres', '2026-09-14');
    const b = await add('Redis', '2026-11-20');
    const llm = vi.fn<LlmChat>().mockResolvedValue(toolReply('nope' as never, 50));
    expect(await createClassifier(llm)('s', b, [a])).toEqual({ labels: [], tokens: 50 });
  });
});

describe('applyLabels', () => {
  it('SUPERSEDES closes the earlier decision at the later date', async () => {
    const { repo, subject, add } = await setup();
    const old = await add('Postgres', '2026-09-14');
    const next = await add('Redis', '2026-11-20');
    const applied = await applyLabels(repo, next, [old], [{ existingId: old.id, relation: 'SUPERSEDES', confidence: 0.9 }]);
    expect(applied.closed).toEqual([old.id]);
    expect(applied.edges[0]).toMatchObject({ fromId: next.id, toId: old.id, type: 'SUPERSEDES' });
    expect((await repo.current(subject.id)).map((d) => d.choice)).toEqual(['Redis']);
    expect((await repo.getDecision(old.id))?.validTo).toBe('2026-11-20T00:00:00.000Z');
  });

  it('closes the incoming decision when an existing one is newer and replaces it', async () => {
    const { repo, subject, add } = await setup();
    const newer = await add('Redis', '2026-11-20');
    const lateArrival = await add('Postgres', '2026-09-14');
    await applyLabels(repo, lateArrival, [newer], [{ existingId: newer.id, relation: 'SUPERSEDES', confidence: 0.95 }]);
    expect((await repo.current(subject.id)).map((d) => d.choice)).toEqual(['Redis']);
  });

  it('a sure SUPERSEDES from a proposal keeps the confirmed decision open until review (R03)', async () => {
    const { repo, add } = await setup();
    const redis = await add('Redis', '2026-11-20');
    const dynamo = await add('DynamoDB', '2026-12-10', { confidence: 0.62, status: 'proposed' });
    const applied = await applyLabels(repo, dynamo, [redis], [{ existingId: redis.id, relation: 'SUPERSEDES', confidence: 0.99 }]);
    expect(applied.closed).toEqual([]);
    expect(applied.edges.map((e) => [e.type, e.fromId, e.toId])).toEqual([['SUPERSEDES', dynamo.id, redis.id]]);
    expect((await repo.getDecision(redis.id))?.validTo).toBeNull();
    expect((await repo.getDecision(dynamo.id))?.status).toBe('proposed');
  });

  it('an unsure SUPERSEDES changes nothing and sends the later one to review', async () => {
    const { repo, add } = await setup();
    const old = await add('Postgres', '2026-09-14');
    const next = await add('Redis', '2026-11-20');
    const applied = await applyLabels(repo, next, [old], [{ existingId: old.id, relation: 'SUPERSEDES', confidence: 0.6 }]);
    expect(applied).toMatchObject({ closed: [], sentToReview: [next.id] });
    expect((await repo.getDecision(old.id))?.validTo).toBeNull();
  });

  it('CONTRADICTS keeps both live and sends the later one to review', async () => {
    const { repo, subject, add } = await setup();
    const a = await add('100 requests per minute', '2026-10-01');
    const b = await add('600 requests per minute', '2026-12-01');
    await applyLabels(repo, b, [a], [{ existingId: a.id, relation: 'CONTRADICTS', confidence: 0.85 }]);
    const current = await repo.current(subject.id);
    expect(current.map((d: Decision) => [d.choice, d.status])).toEqual([
      ['600 requests per minute', 'proposed'],
      ['100 requests per minute', 'confirmed'],
    ]);
    expect(await repo.conflicts()).toHaveLength(1);
  });

  it('REAFFIRMS and REFINES only add an edge; UNRELATED adds nothing', async () => {
    const { repo, subject, add } = await setup();
    const a = await add('Adyen', '2026-11-01');
    const b = await add('Adyen', '2026-12-05');
    const c = await add('30 minute expiry', '2026-12-06');
    expect((await applyLabels(repo, b, [a], [{ existingId: a.id, relation: 'REAFFIRMS', confidence: 0.9 }])).edges).toHaveLength(1);
    expect((await applyLabels(repo, c, [a], [{ existingId: a.id, relation: 'UNRELATED', confidence: 0.9 }])).edges).toHaveLength(0);
    expect(await repo.current(subject.id)).toHaveLength(3);
  });
});
