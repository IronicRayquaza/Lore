// M2 Extract (Member A): one Haiku call per source, forced into a tool call
// so the answer is JSON we validate with zod. Decisions under 0.6 confidence
// are dropped; a quote that isn't in the source costs confidence.
import { chat, type Prompt } from '@forge/llm';
import { z } from 'zod';
import type { SourceDocument } from '../ingest/fetch';

export const EXTRACT_MODEL = 'claude-haiku-5-5';
export const MIN_CONFIDENCE = 0.6;
const MAX_INPUT_CHARS = 24_000;
const MAX_OUTPUT_TOKENS = 1_500;
const UNVERIFIED_QUOTE_PENALTY = 0.25;

export interface ExtractedDecision {
  /** Short lower-case noun phrase for what was decided about: "session storage". */
  subject: string;
  /** What was chosen: "Redis". */
  choice: string;
  rationale: string;
  /** Owner's name as written in the source, if any. */
  owner: string | null;
  /** YYYY-MM-DD from the text, else when the source was written. */
  decidedAt: string;
  quote: string;
  confidence: number;
}

export interface ExtractionResult {
  decisions: ExtractedDecision[];
  /** Decisions the model returned but we dropped, with why (for logs and tuning). */
  dropped: Array<{ choice: string; reason: string }>;
  tokens: number;
}

export type LlmChat = (prompt: Prompt) => ReturnType<typeof chat>;

const RawDecision = z.object({
  subject: z.string().trim().min(1).max(120),
  choice: z.string().trim().min(1).max(300),
  rationale: z.string().trim().max(1500).default(''),
  owner: z.string().trim().max(200).nullable().default(null),
  decidedAt: z.string().trim().nullable().default(null),
  quote: z.string().trim().min(1),
  confidence: z.number().min(0).max(1),
});
const RawResult = z.object({ decisions: z.array(z.unknown()).max(20) });

const TOOL_NAME = 'record_decisions';

const TOOL = {
  type: 'function' as const,
  function: {
    name: TOOL_NAME,
    description: 'Record every team decision stated in the document. Use an empty list if there are none.',
    parameters: {
      type: 'object',
      properties: {
        decisions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              subject: {
                type: 'string',
                description:
                  'What the decision is about, as a short lower-case noun phrase without the choice itself, e.g. "session storage", "payment provider", "release schedule".',
              },
              choice: {
                type: 'string',
                description: 'What was chosen, in a few words, e.g. "Redis", "Stripe", "weekly on Thursdays".',
              },
              rationale: { type: 'string', description: 'Why, in one sentence, from the text. Empty if not given.' },
              owner: {
                type: ['string', 'null'],
                description: 'Name of the person who made or owns the decision, as written. null if unknown.',
              },
              decidedAt: {
                type: ['string', 'null'],
                description: 'Date of the decision as YYYY-MM-DD if the text states one, else null.',
              },
              quote: {
                type: 'string',
                description: 'The sentence that states the decision, copied exactly from the document (max 280 characters).',
              },
              confidence: {
                type: 'number',
                description: '0 to 1: how sure you are this is a decision the team actually made.',
              },
            },
            required: ['subject', 'choice', 'rationale', 'owner', 'decidedAt', 'quote', 'confidence'],
          },
        },
      },
      required: ['decisions'],
    },
  },
};

const SYSTEM = [
  'You find decisions in a team\'s Confluence pages and Jira comments.',
  'A decision is a choice the team has made and will act on: a technology, vendor, process, policy, limit or schedule.',
  'Not decisions: questions, ideas or proposals not yet agreed, status updates, tasks, thanks, and facts about what happened.',
  'A change of an earlier decision ("we now use X instead of Y", "we are going back to Y") is a new decision on the same subject.',
  'Confirming an earlier decision ("we keep X") is also a decision on that subject.',
  'Name the subject so that later decisions about the same thing would get the same subject.',
  'Documents often end with a line like "Asha Rao, 14 September 2026": that is the owner and the date. Prefer it over anything else.',
  'Copy the quote exactly from the document. Call the tool once with every decision; use an empty list if there are none.',
].join('\n');

export function buildPrompt(doc: SourceDocument): Prompt {
  const where = doc.kind === 'confluence-page' ? `Confluence page "${doc.title}"` : `Comment on Jira issue ${doc.title}`;
  return {
    model: EXTRACT_MODEL,
    max_completion_tokens: MAX_OUTPUT_TOKENS,
    messages: [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: `${where}, written ${doc.writtenAt.slice(0, 10)}:\n\n<document>\n${doc.text.slice(0, MAX_INPUT_CHARS)}\n</document>`,
      },
    ],
    tools: [TOOL],
    tool_choice: { type: 'function', function: { name: TOOL_NAME } },
  };
}

const squash = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’“”"'`]/g, '')
    .replace(/[–—-]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

/** True when the quote appears in the text, ignoring case, quotes and spacing. */
export function quoteInText(quote: string, text: string): boolean {
  return squash(text).includes(squash(quote).replace(/[.…]+$/, ''));
}

const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

/**
 * Reads a closing "Name, 14 September 2026" line. Seeded pages and comments
 * end with one because the REST APIs can't backdate content.
 */
export function parseSignature(text: string): { owner: string; date: string } | null {
  const last = text.trim().split('\n').at(-1)?.trim() ?? '';
  const m = /^([\p{L}][\p{L}' .-]{1,60}),\s*(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\.?$/u.exec(last);
  if (!m) return null;
  const month = MONTHS.indexOf(m[3].toLowerCase());
  if (month < 0) return null;
  const date = `${m[4]}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return Number.isNaN(Date.parse(`${date}T00:00:00Z`)) ? null : { owner: m[1].trim(), date };
}

function toDate(value: string | null, fallback: string): string {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    return value;
  }
  return fallback.slice(0, 10);
}

/** Validates and cleans the tool call arguments. Exported for tests. */
export function parseExtraction(args: unknown, doc: SourceDocument): Omit<ExtractionResult, 'tokens'> {
  const parsedArgs = typeof args === 'string' ? JSON.parse(args) : args;
  const result = RawResult.safeParse(parsedArgs);
  if (!result.success) throw new Error(`extraction output invalid: ${result.error.message}`);

  const signature = parseSignature(doc.text);
  const decisions: ExtractedDecision[] = [];
  const dropped: ExtractionResult['dropped'] = [];
  for (const raw of result.data.decisions) {
    const item = RawDecision.safeParse(raw);
    if (!item.success) {
      dropped.push({ choice: String((raw as { choice?: unknown })?.choice ?? '?'), reason: 'invalid shape' });
      continue;
    }
    const d = item.data;
    let confidence = d.confidence;
    if (!quoteInText(d.quote, doc.text)) confidence -= UNVERIFIED_QUOTE_PENALTY;
    if (confidence < MIN_CONFIDENCE) {
      dropped.push({ choice: d.choice, reason: `confidence ${confidence.toFixed(2)}` });
      continue;
    }
    decisions.push({
      subject: d.subject.toLowerCase(),
      choice: d.choice,
      rationale: d.rationale,
      owner: signature?.owner ?? (d.owner || null),
      decidedAt: signature?.date ?? toDate(d.decidedAt, doc.writtenAt),
      quote: d.quote.length > 280 ? `${d.quote.slice(0, 279)}…` : d.quote,
      confidence: Math.round(confidence * 100) / 100,
    });
  }
  return { decisions, dropped };
}

/** Calls the LLM once. The caller must have checked the budget first. */
export async function extractDecisions(doc: SourceDocument, llm: LlmChat = chat): Promise<ExtractionResult> {
  const response = await llm(buildPrompt(doc));
  const tokens =
    response.usage?.total_tokens ?? (response.usage?.input_tokens ?? 0) + (response.usage?.output_tokens ?? 0);
  const call = response.choices
    .flatMap((c) => c.message.tool_calls ?? [])
    .find((t) => t.function.name === TOOL_NAME);
  if (!call) {
    const reason = response.choices[0]?.finish_reason ?? 'no choices';
    throw Object.assign(new Error(`model did not call ${TOOL_NAME} (finish_reason: ${reason})`), { tokens });
  }
  return { ...parseExtraction(call.function.arguments, doc), tokens };
}
