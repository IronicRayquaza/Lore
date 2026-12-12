import { describe, expect, it } from 'vitest';
import type { Decision, Edge, EdgeType } from '../packages/schema';
import { evaluate, format, missedTargets, precision, recall, type LedgerDump } from '../seed/eval';
import { EXPECTED, STORY, type SeedResult } from '../seed/seed';

// Pages and comments both count up from 100, to prove the kind is checked.
const next = { page: 100, comment: 100 };
const ids = {
  items: Object.fromEntries(
    STORY.items.map(({ id, type }) => [id, { type, id: String(next[type]++), url: '' }]),
  ),
} as unknown as SeedResult;

function decisionFor(id: string, choice: string, subjectId: string): Decision {
  const item = STORY.items.find((i) => i.id === id)!;
  const ari =
    item.type === 'page'
      ? `ari:cloud:confluence:c:page/${ids.items[id].id}`
      : `ari:cloud:jira:c:issue-comment/${ids.items[id].id}`;
  return {
    id: `d-${id}`,
    subjectId,
    choice,
    rationale: '',
    quote: '',
    ownerAri: null,
    confidence: 0.9,
    status: 'confirmed',
    validFrom: `${item.date}T00:00:00.000Z`,
    validTo: null,
    createdAt: '2026-12-12T00:00:00.000Z',
    sources: [
      {
        id: `s-${id}`,
        decisionId: `d-${id}`,
        ari,
        containerAri: ari,
        kind: item.type === 'page' ? 'confluence-page' : 'jira-comment',
        version: 1,
        url: 'https://demo.atlassian.net',
        title: null,
      },
    ],
  };
}

const edge = (from: string, type: EdgeType, to: string): Edge => ({
  id: `${from}-${type}-${to}`,
  fromId: `d-${from}`,
  toId: `d-${to}`,
  type,
  classifiedBy: 'llm',
  confidence: 0.9,
  at: '2026-12-12T00:00:00.000Z',
});

/** What a perfect engine would produce. */
function perfect(): LedgerDump {
  const wanted = Object.entries(EXPECTED).flatMap(([id, e]) => (e ? [{ id, e }] : []));
  return {
    decisions: wanted.map(({ id, e }) => decisionFor(id, e.choice, `subject of ${e.subject}`)),
    edges: wanted.flatMap(({ id, e }) =>
      e.target ? [edge(id, e.relation.toUpperCase() as EdgeType, e.target)] : [],
    ),
  };
}

const without = (ledger: LedgerDump, id: string) => ({
  ...ledger,
  decisions: ledger.decisions.filter((d) => d.id !== `d-${id}`),
});

describe('expected.json', () => {
  it('labels every story item and nothing else', () => {
    expect(Object.keys(EXPECTED)).toEqual(STORY.items.map((i) => i.id));
  });
});

describe('eval', () => {
  it('gives a perfect ledger full marks', () => {
    const report = evaluate(perfect(), ids);
    expect(report.mistakes).toEqual([]);
    expect(missedTargets(report)).toEqual([]);
    expect(report.extraction).toEqual({ right: 30, found: 30, wanted: 30 });
    expect(report.relations).toEqual({ right: 14, found: 14, wanted: 14 });
    expect(report.supersessions.right).toBe(6);
    expect(report.dates).toEqual({ right: 30, of: 30 });
  });

  it('counts a missed decision and its lost edges', () => {
    const report = evaluate(without(perfect(), 'session-redis'), ids);
    expect(recall(report.extraction)).toBeCloseTo(29 / 30);
    expect(precision(report.extraction)).toBe(1);
    expect(report.mistakes).toContain('session-redis > session-postgres: SUPERSEDES missed');
    expect(missedTargets(report)).toEqual(['a supersession was missed']);
  });

  it('counts false decisions, wrong choices and extras against precision', () => {
    const ledger = without(perfect(), 'payments-adyen');
    ledger.decisions.push(
      decisionFor('noise-proposal', 'Static checkout page', 'x'),
      decisionFor('payments-adyen', 'Stripe', 'x'),
      { ...decisionFor('session-redis', 'Redis cluster', 'x'), id: 'extra' },
    );
    const { extraction, mistakes } = evaluate(ledger, ids);
    expect(extraction).toEqual({ right: 29, found: 32, wanted: 30 });
    expect(mistakes.join('\n')).toMatch(/not a decision[^]*wanted "Adyen", got "Stripe"[^]*extra/);
  });

  it('ignores rejected decisions and content that is not seed data', () => {
    const ledger = perfect();
    const other = decisionFor('browsers', 'Something else', 'x');
    other.sources[0].ari = 'ari:cloud:confluence:c:page/999999';
    ledger.decisions.push({ ...other, id: 'other' });
    ledger.decisions.push({
      ...decisionFor('noise-thanks', 'Close it', 'x'),
      status: 'rejected',
    });
    expect(evaluate(ledger, ids).extraction.found).toBe(30);
  });

  it('notices split and merged subjects', () => {
    const split = perfect();
    split.decisions.find((d) => d.id === 'd-session-redis')!.subjectId = 'new subject';
    const merged = perfect();
    for (const d of merged.decisions) d.subjectId = 'everything';
    expect(recall(evaluate(split, ids).subjects)).toBeLessThan(1);
    expect(precision(evaluate(split, ids).subjects)).toBe(1);
    expect(precision(evaluate(merged, ids).subjects)).toBeLessThan(0.1);
  });

  it('notices a mislabelled reaffirmation and an unwanted link', () => {
    const ledger = perfect();
    ledger.edges.find((e) => e.fromId === 'd-logs-json-again')!.type = 'SUPERSEDES';
    ledger.edges.push(edge('browsers', 'REFINES', 'frontend-react'));
    const report = evaluate(ledger, ids);
    expect(report.mislabelledReaffirmations).toBe(1);
    expect(report.relations).toEqual({ right: 13, found: 15, wanted: 14 });
    expect(missedTargets(report)).toEqual(['a reaffirmation was mislabelled']);
  });

  it('notices decisions dated by when the demo was built', () => {
    const ledger = perfect();
    for (const d of ledger.decisions) d.validFrom = '2026-12-12T10:30:00.000Z';
    expect(evaluate(ledger, ids).dates.right).toBe(0);
  });

  it('does not pass an empty ledger', () => {
    const report = evaluate({ decisions: [], edges: [] }, ids);
    expect(missedTargets(report)).toContain('no seeded decisions found');
    expect(format(report)).toContain('0 found, 30 wanted');
  });
});
