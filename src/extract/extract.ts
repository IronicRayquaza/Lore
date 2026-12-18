// M2 Extract (Member A): one Haiku call per source, forced into a tool call
// so the answer is JSON we validate with zod. Decisions under 0.6 confidence
// are dropped, and so is one whose quote is not in the source (Astra R06).
import type { Prompt } from '@forge/llm';
import { z } from 'zod';
import type { SourceDocument } from '../ingest/fetch';
import type { Budget } from './budget';
import { LlmAnswerError, MODEL, callTool, defaultChat, toolPrompt, type LlmChat, type ToolSpec } from './llm';

export type { LlmChat } from './llm';
export const EXTRACT_MODEL = MODEL;
/** Known subject names sent with each document, so the model reuses them (M3). */
const MAX_KNOWN_SUBJECTS = 150;
export const MIN_CONFIDENCE = 0.6;
const MAX_INPUT_CHARS = 24_000;
const MAX_OUTPUT_TOKENS = 1_500;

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

const TOOL: ToolSpec = {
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
};

const SYSTEM = [
  'You find decisions in a team\'s Confluence pages and Jira comments.',
  'A decision is a choice the team has made and will act on: a technology, vendor, process, policy, limit or schedule.',
  'Not decisions: questions, ideas or proposals not yet agreed, status updates, tasks, thanks, and facts about what happened.',
  'A change of an earlier decision ("we now use X instead of Y", "we are going back to Y") is a new decision on the same subject.',
  'Confirming an earlier decision ("we keep X") is also a decision on that subject.',
  'Stating a limit, rule or policy that applies from now on ("the API limit is 600 requests a minute") is a decision.',
  'Record the decision itself, not details around it: who is on call, when the work happens, follow-up tasks, or consequences ("so we don\'t need a cleanup job").',
  'Name the thing chosen in the choice ("GitHub Actions", not "switch the old server off"). Something kept only for a narrow exception is not a separate decision.',
  'One change is one decision: if the text drops an old choice and states the new one ("no more Thursday releases; every change goes live when merged"), record a single decision whose choice is the new one ("after every merge").',
  'Do not record an earlier decision the text only mentions as background ("with sessions in Redis, ..."): record what this text decides.',
  'Name the subject so that later decisions about the same thing would get the same subject.',
  'Documents often end with a line like "Asha Rao, 14 September 2026": that is the owner and the date. Prefer it over anything else.',
  'Copy the quote exactly from the document. Call the tool once with every decision; use an empty list if there are none.',
].join('\n');

export function buildPrompt(doc: SourceDocument, knownSubjects: string[] = []): Prompt {
  const where = doc.kind === 'confluence-page' ? `Confluence page "${doc.title}"` : `Comment on Jira issue ${doc.title}`;
  const known = knownSubjects.slice(0, MAX_KNOWN_SUBJECTS);
  const subjects = known.length
    ? `Subjects the team already has decisions on (reuse the exact name when a decision is about one of these):\n${known.map((s) => `- ${s}`).join('\n')}\n\n`
    : '';
  const user = `${subjects}${where}, written ${doc.writtenAt.slice(0, 10)}:\n\n<document>\n${doc.text.slice(0, MAX_INPUT_CHARS)}\n</document>`;
  return toolPrompt(SYSTEM, user, TOOL, MAX_OUTPUT_TOKENS);
}

const squash = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’“”"'`]/g, '')
    .replace(/[–—-]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * squash, plus where each kept character came from in the original, so a
 * match can be cut back out of the source in its own spelling.
 */
function squashMapped(text: string): { s: string; at: number[] } {
  let s = '';
  const at: number[] = [];
  let space = false;
  for (let i = 0; i < text.length; i++) {
    let c = text[i]!;
    if (/[‘’“”"'`]/.test(c)) continue;
    if (/\s/.test(c)) {
      space = s.length > 0;
      continue;
    }
    if (space) {
      s += ' ';
      at.push(i - 1);
      space = false;
    }
    if (/[–—]/.test(c)) c = '-';
    s += c.toLowerCase();
    at.push(i);
  }
  return { s, at };
}

/** Shortest quote worth showing in quotation marks: a word or two, not "We". */
const MIN_QUOTE_CHARS = 8;
/** Letters or digits a quote needs: eight exclamation marks quote nothing. */
const MIN_QUOTE_LETTERS = 6;
/** Words that turn a statement around (after squash drops apostrophes). */
const NEGATION =
  /\b(?:not|never|no|nor|neither|without|cannot|dont|doesnt|didnt|wont|wouldnt|cant|couldnt|shouldnt|isnt|arent|wasnt|werent|mustnt|havent|hasnt|hadnt|neednt|no longer)\b/;
/** Words that make a statement conditional. */
const CONDITION = /\b(?:unless|except|until|if|provided|only|once|when)\b/;
/** Words that make the quoted part conditional when they follow it. */
const CONDITION_AFTER = /^\s*,?\s*(?:but\s+)?(?:unless|except|until|if|provided|as long as|only|when)\b/;

/**
 * The quote as the source writes it, or null when the source doesn't say it.
 * Matching ignores case, quotes and spacing; a quote shortened with "…" must
 * match each piece in order, and what it leaves out can't hold a negation or
 * a condition. A match just after "not" ("Do not | use Redis") or just before
 * "unless" doesn't count either: the quote would say the opposite of the
 * source. Empty, trivial and punctuation-only quotes never match. Returns the
 * source's own spelling, pieces joined with " … " (Astra R06, re-audit).
 */
export function quoteFromText(quote: string, text: string): string | null {
  const pieces = squash(quote)
    .split(/\s*(?:\.{3}|…)\s*/)
    .map((p) => p.replace(/[.\s]+$/, '').trim())
    .filter(Boolean);
  const joined = pieces.join(' ');
  if (joined.length < MIN_QUOTE_CHARS) return null;
  if ((joined.match(/[\p{L}\p{N}]/gu) ?? []).length < MIN_QUOTE_LETTERS) return null;
  const { s: source, at } = squashMapped(text);
  const sentenceBefore = (i: number) => source.slice(0, i).split(/[.!?;:\n]/).at(-1)!;
  const sentenceAfter = (i: number) => source.slice(i).split(/[.!?;\n]/)[0]!;

  // Try each place the first piece appears: the first may follow a "not".
  for (let start = source.indexOf(pieces[0]!); start >= 0; start = source.indexOf(pieces[0]!, start + 1)) {
    const prefix = sentenceBefore(start);
    if (CONDITION.test(prefix)) continue;
    const lead = prefix.trim().split(/\s+/).slice(-3).join(' ');
    if (NEGATION.test(lead.replace(/\bno\b(?! longer)/g, ''))) continue; // "no doubt we use" still says it
    const spans: [number, number][] = [[start, start + pieces[0]!.length]];
    let ok = true;
    for (const piece of pieces.slice(1)) {
      const from = spans.at(-1)![1];
      const next = source.indexOf(piece, from);
      const gap = next < 0 ? '' : source.slice(from, next);
      if (next < 0 || NEGATION.test(gap) || CONDITION.test(gap)) {
        ok = false;
        break;
      }
      spans.push([next, next + piece.length]);
    }
    if (!ok) continue; // a later start may sit closer to the next piece
    const end = spans.at(-1)!;
    if (CONDITION_AFTER.test(sentenceAfter(end[1]))) continue;
    // Keep the source's own full stop when the quote ends with one.
    const stop = /[.!?]$/.exec(squash(quote))?.[0];
    if (stop && source[end[1]] === stop) end[1] += 1;
    return spans.map(([a, b]) => text.slice(at[a]!, at[b - 1]! + 1).trim()).join(' … ');
  }
  return null;
}

/** True when the source says what the quote says (see quoteFromText). */
export function quoteInText(quote: string, text: string): boolean {
  return quoteFromText(quote, text) !== null;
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
    const confidence = d.confidence;
    // Lore shows the quote in quotation marks as the source's own words, so a
    // quote the source doesn't contain drops the decision, however sure the
    // model is (it used to cost 0.25, which still let 1.0 reach go-live).
    // What's stored is the source's own wording, not the model's copy of it.
    const quote = quoteFromText(d.quote, doc.text);
    if (quote === null) {
      dropped.push({ choice: d.choice, reason: 'quote not in the source' });
      continue;
    }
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
      quote: quote.length > 280 ? `${quote.slice(0, 279)}…` : quote,
      confidence: Math.round(confidence * 100) / 100,
    });
  }
  return { decisions: onePerSubject(decisions, dropped), dropped };
}

/**
 * One source states at most one decision per subject; a second one is almost
 * always a detail or consequence of the first (T20 eval). Keeps the most
 * confident, then the first.
 */
function onePerSubject(decisions: ExtractedDecision[], dropped: ExtractionResult['dropped']): ExtractedDecision[] {
  const best = new Map<string, ExtractedDecision>();
  for (const d of decisions) {
    const key = d.subject.trim().replace(/\s+/g, ' ');
    const kept = best.get(key);
    if (!kept || d.confidence > kept.confidence) {
      if (kept) dropped.push({ choice: kept.choice, reason: 'second decision on the same subject' });
      best.set(key, d);
    } else {
      dropped.push({ choice: d.choice, reason: 'second decision on the same subject' });
    }
  }
  return decisions.filter((d) => [...best.values()].includes(d));
}

/** Calls the LLM once, through the budget gate when a budget is given. */
export async function extractDecisions(
  doc: SourceDocument,
  llm: LlmChat = defaultChat,
  knownSubjects: string[] = [],
  budget?: Budget,
): Promise<ExtractionResult> {
  const { args, tokens } = await callTool(llm, buildPrompt(doc, knownSubjects), TOOL_NAME, budget);
  try {
    return { ...parseExtraction(args, doc), tokens };
  } catch (error) {
    throw new LlmAnswerError(error instanceof Error ? error.message : String(error), tokens);
  }
}
