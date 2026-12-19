import { describe, expect, it, vi } from 'vitest';
import expected from '../seed/expected.json';
import story from '../seed/story.json';
import { BudgetRefusedError, createBudget, settingsFromEnv } from '../src/extract/budget';
import { worstCaseTokens } from '../src/extract/llm';
import { fakeBudget } from './helpers/fake-budget';
import { createSqliteExecutor } from './helpers/sqlite-executor';
import {
  EXTRACT_MODEL,
  buildPrompt,
  extractDecisions,
  parseExtraction,
  parseSignature,
  quoteFromText,
  quoteInText,
  type LlmChat,
} from '../src/extract/extract';
import { readFileSync } from 'node:fs';
import { mightContainDecision } from '../src/extract/prefilter';
import { adfToText, storageToText } from '../src/extract/text';
import type { SourceDocument } from '../src/ingest/fetch';

// Renders a seed item the way seed/seed.ts writes it: text, then "Owner, date".
function seedText(item: { text: string[]; owner: string; date: string }): string {
  const when = new Date(`${item.date}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return [...item.text, `${item.owner}, ${when}`].join('\n');
}

const doc: SourceDocument = {
  sourceAri: 'ari:cloud:confluence:c1:page/1',
  containerAri: 'ari:cloud:confluence:c1:page/1',
  kind: 'confluence-page',
  version: 2,
  url: 'https://x.atlassian.net/wiki/spaces/LUMENENG/pages/1',
  title: 'ADR-001: Where we store user sessions',
  text: [
    'We need a place to keep user sessions now that we run more than one app server.',
    'We will store user sessions in our main Postgres database, in a table called sessions.',
    'Asha Rao, 14 September 2026',
  ].join('\n'),
  writtenAt: '2026-12-12T10:00:00.000Z',
};

describe('text cleaning', () => {
  it('turns Confluence storage into lines of plain text', () => {
    const storage =
      '<h1>ADR</h1><p>We will use <strong>Postgres</strong>&nbsp;for sessions.</p><ac:structured-macro ac:name="info"><ac:parameter ac:name="title">x</ac:parameter><ac:rich-text-body><p>Note &amp; more</p></ac:rich-text-body></ac:structured-macro><p>Asha Rao, 14 September 2026</p>';
    expect(storageToText(storage)).toBe('ADR\n\nWe will use Postgres for sessions.\n\nNote & more\n\nAsha Rao, 14 September 2026');
  });

  it('turns Jira ADF into plain text', () => {
    const adf = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'We now use ' }, { type: 'text', text: 'Redis', marks: [{ type: 'strong' }] }, { type: 'text', text: '.' }] },
        { type: 'paragraph', content: [{ type: 'mention', attrs: { text: '@Ben' } }, { type: 'hardBreak' }, { type: 'text', text: 'Ben Ortiz, 2 December 2026' }] },
      ],
    };
    expect(adfToText(adf)).toBe('We now use Redis.\n@Ben\nBen Ortiz, 2 December 2026');
  });
});

describe('prefilter', () => {
  const items = story.items as Array<{ id: string; text: string[]; owner: string; date: string }>;
  const labels = expected as Record<string, unknown>;

  it('lets every seeded decision through', () => {
    const missed = items.filter((i) => labels[i.id] !== null && !mightContainDecision(seedText(i))).map((i) => i.id);
    expect(missed).toEqual([]);
  });

  it('drops some of the seeded non-decisions for free', () => {
    const passed = items.filter((i) => labels[i.id] === null && mightContainDecision(seedText(i))).map((i) => i.id);
    expect(passed.length).toBeLessThan(items.filter((i) => labels[i.id] === null).length);
  });

  it('drops text that is too short to hold a decision', () => {
    expect(mightContainDecision('Thanks!')).toBe(false);
    expect(mightContainDecision('Thanks Ben, that looks good to me. Nice work everyone today.')).toBe(false);
  });

  it('lets short, plain decisions through, but not short chatter (R07)', () => {
    for (const text of [
      'Decision: use Redis.',
      'We decided on Redis.',
      "We'll use Redis.",
      'Going with Mailgun.',
      'Redis is our session store starting Monday.',
      'Mailgun is now our email provider.',
    ]) {
      expect(mightContainDecision(text), text).toBe(true);
    }
    for (const text of ['Redis?', 'Looks good, thanks.', 'Agreed!', 'Nice, thanks Ben.']) {
      expect(mightContainDecision(text), text).toBe(false);
    }
  });
});

describe('signature line', () => {
  it('reads owner and date from the closing line', () => {
    expect(parseSignature(doc.text)).toEqual({ owner: 'Asha Rao', date: '2026-09-14' });
    expect(parseSignature('We use Redis.\nBen Ortiz, 2 December 2026')).toEqual({ owner: 'Ben Ortiz', date: '2026-12-02' });
    expect(parseSignature('No signature here.')).toBeNull();
  });
});

describe('parseExtraction', () => {
  const good = {
    subject: 'Session Storage',
    choice: 'Postgres',
    rationale: 'Already run it.',
    owner: 'Someone Else',
    decidedAt: '2026-12-12',
    quote: 'We will store user sessions in our main Postgres database, in a table called sessions.',
    confidence: 0.9,
  };

  it('keeps valid decisions and prefers the signature for owner and date', () => {
    const { decisions, dropped } = parseExtraction({ decisions: [good] }, doc);
    expect(dropped).toEqual([]);
    expect(decisions).toEqual([
      expect.objectContaining({ subject: 'session storage', owner: 'Asha Rao', decidedAt: '2026-09-14', confidence: 0.9 }),
    ]);
  });

  it('accepts arguments as a JSON string', () => {
    expect(parseExtraction(JSON.stringify({ decisions: [good] }), doc).decisions).toHaveLength(1);
  });

  it('drops low confidence, and any decision whose quote is not in the text (R06)', () => {
    const { decisions, dropped } = parseExtraction(
      {
        decisions: [
          { ...good, confidence: 0.5 },
          { ...good, choice: 'MySQL', quote: 'We will use MySQL.', confidence: 0.8 },
          { ...good, choice: 'Made up', quote: 'Invented sentence.', confidence: 1 },
          { ...good, choice: 'Empty', quote: '', confidence: 1 },
          { ...good, choice: 'Dots', quote: ' … ', confidence: 1 },
        ],
      },
      doc,
    );
    expect(dropped).toEqual([
      { choice: 'Postgres', reason: 'confidence 0.50' },
      { choice: 'MySQL', reason: 'quote not in the source' },
      { choice: 'Made up', reason: 'quote not in the source' },
      { choice: 'Empty', reason: 'invalid shape' },
      { choice: 'Dots', reason: 'quote not in the source' },
    ]);
    expect(decisions).toEqual([]);
  });

  it('keeps a verified quote, its confidence untouched, and shortens only after checking', () => {
    const long = `${'We will store user sessions in our main Postgres database, in a table called sessions. '.repeat(4)}`;
    const text = { ...doc, text: `${long}\nAsha Rao, 14 September 2026` };
    const { decisions } = parseExtraction({ decisions: [{ ...good, quote: long.trim(), confidence: 1 }] }, text);
    expect(decisions).toEqual([expect.objectContaining({ confidence: 1 })]);
    expect(decisions[0]!.quote).toHaveLength(280);
    expect(decisions[0]!.quote.endsWith('…')).toBe(true);
  });

  it('keeps one decision per subject from a single source, the most confident', () => {
    const quote = 'We will store user sessions in our main Postgres database, in a table called sessions.';
    const { decisions, dropped } = parseExtraction(
      {
        decisions: [
          { ...good, subject: 'release schedule', choice: 'No more Thursday releases', quote, confidence: 0.8 },
          { ...good, subject: 'Release  Schedule', choice: 'After every merge', quote, confidence: 0.9 },
          { ...good, subject: 'session storage', choice: 'Postgres', quote, confidence: 0.85 },
        ],
      },
      doc,
    );
    expect(decisions.map((d) => d.choice)).toEqual(['After every merge', 'Postgres']);
    expect(dropped).toEqual([{ choice: 'No more Thursday releases', reason: 'second decision on the same subject' }]);
  });

  it('matches quotes despite case, curly quotes and spacing', () => {
    expect(quoteInText('we WILL store user sessions  in our main', doc.text)).toBe(true);
    expect(quoteInText('“We will store user sessions”', doc.text)).toBe(true);
    expect(quoteInText('We will store user sessions…', doc.text)).toBe(true);
  });

  it('needs a real, in-order match: no empty, trivial or stitched quotes (R06)', () => {
    expect(quoteInText('', doc.text)).toBe(false);
    expect(quoteInText('“ ” ...', doc.text)).toBe(false);
    expect(quoteInText('We', doc.text)).toBe(false);
    // Fragments around an ellipsis must each appear, in order.
    expect(quoteInText('We will store user sessions … in a table called sessions.', doc.text)).toBe(true);
    expect(quoteInText('in a table called sessions ... We will store user sessions', doc.text)).toBe(false);
    expect(quoteInText('We will store user sessions … in Redis.', doc.text)).toBe(false);
  });

  it('rejects a quote whose cut changes what the source says (R06 re-audit)', () => {
    const src = 'We do not use Redis for sessions.\nDo not use Redis for sessions.\nAsha Rao, 14 September 2026';
    // An omission that drops the negation.
    expect(quoteFromText('We … use Redis for sessions.', src)).toBeNull();
    // A piece that starts just after "not".
    expect(quoteFromText('use Redis for sessions.', src)).toBeNull();
    expect(quoteFromText('Redis for sessions', src)).toBeNull();
    // Punctuation quotes nothing.
    expect(quoteFromText('!!!!!!!!', 'Yes!!!!!!!! We ship.')).toBeNull();
    // A dropped condition.
    const cond = 'We use Redis for sessions unless traffic doubles.';
    expect(quoteFromText('We use Redis for sessions.', cond)).toBeNull();
    expect(quoteFromText('We use Redis … traffic doubles.', 'We use Redis only if traffic doubles.')).toBeNull();
    // Still fine: the whole negated sentence, a clean cut, "no doubt", a later clean match.
    expect(quoteFromText('We do not use Redis for sessions.', src)).toBe('We do not use Redis for sessions.');
    expect(quoteFromText('There is no doubt we use Redis', 'There is no doubt we use Redis.')).not.toBeNull();
    expect(
      quoteFromText('We use Redis … for sessions.', 'We use Postgres. We do not use X. We use Redis for sessions.'),
    ).toBe('We use Redis … for sessions.');
  });

  it.each([
    'If security approves, we use Redis for sessions.',
    'We use Redis for sessions only in tests.',
    'We use Redis for sessions, but only on staging.',
  ])('keeps the condition on "%s"', (source) => {
    expect(quoteFromText('use Redis for sessions', source)).toBeNull();
    expect(quoteFromText(source, source)).toBe(source);
  });

  it.each([
    'We use Redis for sessions once security approves.',
    'We use Redis for sessions in tests only.',
    'We use Redis for sessions, not in production.',
    'If approved: use Redis for sessions.',
    'We refuse to use Redis for sessions.',
    'We use Redis for sessions as long as security approves.',
  ])('keeps the qualification or drops the shortened excerpt from "%s"', (text) => {
    const quote = 'use Redis for sessions';
    const candidate = { ...good, choice: 'Redis', quote, confidence: 1 };
    const { decisions } = parseExtraction({ decisions: [candidate] }, { ...doc, text });
    expect(decisions.map((d) => d.quote)).not.toContain(quote);
    expect(quoteFromText(text, text)).toBe(text);
  });

  it('stores the source spelling, not the model copy (R06 re-audit)', () => {
    const text = { ...doc, text: 'We will store user sessions in “Postgres”.\nAsha Rao, 14 September 2026' };
    const { decisions } = parseExtraction({ decisions: [{ ...good, quote: 'we will STORE user sessions in postgres.' }] }, text);
    expect(decisions[0]?.quote).toBe('We will store user sessions in “Postgres”.');
    // A tail invented after character 280 still drops the decision.
    const long = 'We will store user sessions in our main Postgres database, in a table called sessions. '.repeat(4).trim();
    const tail = { ...doc, text: `${long}\nAsha Rao, 14 September 2026` };
    const invented = parseExtraction({ decisions: [{ ...good, quote: `${long} And we will shard it by region.` }] }, tail);
    expect(invented.dropped).toEqual([{ choice: good.choice, reason: 'quote not in the source' }]);
  });

  it('still finds every recorded seed quote in its source (R06 regression)', () => {
    const ledger = JSON.parse(readFileSync(new URL('../seed/recorded/ledger.json', import.meta.url), 'utf8')) as {
      decisions: { quote: string }[];
    };
    const bodies = story.items.map(seedText);
    expect(ledger.decisions.length).toBeGreaterThanOrEqual(32);
    for (const d of ledger.decisions) {
      expect(bodies.some((b) => quoteFromText(d.quote, b) !== null), d.quote).toBe(true);
    }
  });

  it('throws on output that is not a decisions list', () => {
    expect(() => parseExtraction({ nope: true }, doc)).toThrow(/invalid/);
  });
});

describe('extractDecisions', () => {
  it('asks Haiku for a forced tool call and counts tokens', async () => {
    const llm = vi.fn<LlmChat>().mockResolvedValue({
      choices: [
        {
          finish_reason: 'tool_use',
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 't1',
                type: 'function',
                index: 0,
                function: {
                  name: 'record_decisions',
                  arguments: {
                    decisions: [
                      {
                        subject: 'session storage',
                        choice: 'Postgres',
                        rationale: '',
                        owner: null,
                        decidedAt: null,
                        quote: 'We will store user sessions in our main Postgres database',
                        confidence: 0.92,
                      },
                    ],
                  },
                },
              },
            ],
          },
        },
      ],
      usage: { input_tokens: 900, output_tokens: 120, total_tokens: 1020 },
    });
    const result = await extractDecisions(doc, llm);
    expect(result.tokens).toBe(1020);
    expect(result.decisions).toHaveLength(1);
    const prompt = llm.mock.calls[0][0];
    expect(prompt.model).toBe(EXTRACT_MODEL);
    expect(prompt.tool_choice).toEqual({ type: 'function', function: { name: 'record_decisions' } });
    expect(prompt).not.toHaveProperty('temperature');
  });

  it('reports tokens when the model answers without the tool', async () => {
    const llm = vi.fn<LlmChat>().mockResolvedValue({
      choices: [{ finish_reason: 'end_turn', message: { role: 'assistant', content: 'Hello' } }],
      usage: { total_tokens: 300 },
    });
    await expect(extractDecisions(doc, llm)).rejects.toMatchObject({ tokens: 300 });
  });

  it('puts the title and text in the prompt', () => {
    const user = buildPrompt(doc).messages[1].content as string;
    expect(user).toContain('Confluence page "ADR-001: Where we store user sessions"');
    expect(user).toContain('<document>');
  });
});

describe('strict budget', () => {
  const now = () => new Date('2026-12-12T08:00:00Z');
  const on = (cap: number) => createBudget({ enabled: true, dailyTokenCap: cap }, createSqliteExecutor(), now);

  it('is off unless LLM_ENABLED is exactly "true"', async () => {
    expect(settingsFromEnv({}).enabled).toBe(false);
    expect(settingsFromEnv({ LLM_ENABLED: 'yes' }).enabled).toBe(false);
    expect(settingsFromEnv({ LLM_ENABLED: 'true', LLM_DAILY_TOKEN_CAP: '5000' })).toEqual({ enabled: true, dailyTokenCap: 5000 });
    expect(settingsFromEnv({ LLM_DAILY_TOKEN_CAP: 'lots' }).dailyTokenCap).toBe(200_000);
    const off = createBudget({ enabled: false, dailyTokenCap: 1000 }, createSqliteExecutor(), now);
    expect(await off.reserve(10)).toEqual({ ok: false, reason: 'llm-disabled' });
  });

  it('reserves the worst case, refuses past the cap, and settles to the real count', async () => {
    const budget = on(1000);
    const a = await budget.reserve(600);
    expect(a.ok).toBe(true);
    expect(await budget.reserve(500)).toEqual({ ok: false, reason: 'daily-cap-reached' });
    if (a.ok) await budget.settle(a.reservation, 300);
    expect((await budget.reserve(500)).ok).toBe(true);
    expect(await budget.check()).toEqual({ ok: true });
    expect((await budget.reserve(200)).ok).toBe(true);
    expect(await budget.check()).toEqual({ ok: false, reason: 'daily-cap-reached' });
  });

  it('never lets parallel reservations pass the cap together', async () => {
    const budget = on(1000);
    const results = await Promise.all(Array.from({ length: 10 }, () => budget.reserve(300)));
    expect(results.filter((r) => r.ok)).toHaveLength(3);
  });

  it('gates every call: a refused call is never sent, a granted one is settled', async () => {
    const llm = vi.fn<LlmChat>().mockResolvedValue({
      choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: [{ id: 't', type: 'function', index: 0, function: { name: 'record_decisions', arguments: { decisions: [] } } }] } }],
      usage: { total_tokens: 700 },
    });
    const refused = fakeBudget('daily-cap-reached');
    await expect(extractDecisions(doc, llm, [], refused)).rejects.toBeInstanceOf(BudgetRefusedError);
    expect(llm).not.toHaveBeenCalled();

    const granted = fakeBudget();
    const reserve = vi.spyOn(granted, 'reserve');
    await extractDecisions(doc, llm, [], granted);
    expect(reserve.mock.calls[0][0]).toBeGreaterThan(1500);
    expect(granted.spent).toEqual([700]);
    expect(worstCaseTokens(buildPrompt(doc))).toBeGreaterThan(1500);
  });
});
