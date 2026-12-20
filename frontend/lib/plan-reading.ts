// Copied from src/actions/plan-reading.ts on main (the real plan check), so the
// playground reads a plan the same way Lore does (Astra re-audit R04). Keep the
// two in step: copy the file again when the real one changes.

// How a plan uses a choice it mentions (R04 of the Astra 6.3 audit). Free and
// deterministic: checkConflicts only says a plan agrees with a decision when
// the plan clearly uses that choice, so a reversal ("back to Postgres"), a
// negation ("do not use Postgres") or a comparison never reads as approval.

/** What a plan does with a choice it mentions. */
export type Use = 'uses' | 'leaves' | 'unsure';

/** Sentences that weigh options or ask, rather than decide. */
const UNDECIDED =
  /\?\s*$|\b(?:compare|compares|comparing|comparison|versus|vs\.?|evaluate|evaluating|consider|considering|whether|benchmark|benchmarking|investigate|investigating|explore|exploring|might|maybe|perhaps|options|trade-?offs?|pros and cons)\b/i;
/** Words just before a choice that put it in the past. */
const HISTORY = /\b(?:used to|previously|formerly|originally|legacy|in the past)\b/i;
/** Words just before a choice that move away from it. */
const LEAVING =
  /\b(?:instead of|rather than|away from|off|drop|dropping|stop|stopping|remove|removing|retire|retiring|replace|replacing|deprecate|deprecating|phase out|phasing out|ditch|ditching)\b/i;
/** Words just after a choice that move away from it: "Postgres is being replaced". */
const LEFT_AFTER =
  /^\W*(?:(?:is|are|was|will|be|gets|being|has|been|got)\s+)*(?:replaced|deprecated|retired|removed|dropped|phased out|going away|goes away)\b/i;
/** Words that introduce the target: "replace X with Y", "move X to Y", "replaced by Y". */
const TARGET = /\b(?:with|to|into|onto|by)\b/gi;
/** Where a clause starts or ends, so "Redis, not Postgres" reads as two. */
const CLAUSE = /[,;:()]|\s+(?:but|whereas)\s+|\s[-–—]\s/g;
/** How far back from a choice to look for words like "not" or "used to". */
const LOOKBACK_WORDS = 6;
/**
 * Plain negation. Unlike "replace" or "stop", it governs the whole move, so
 * it still applies across "to": "do not switch sessions to Redis".
 */
const NEGATION = /\b(?:not|never|cannot|no longer|without|avoid|avoiding)\b|n['’]t\b/i;
// The subject may sit between a choice and the ban ("Redis for sessions is forbidden").
const PROHIBITED = /\b(?:forbidden|prohibited|banned|disallowed|cannot|no longer|(?:must|should|can|may|will|shall|is|are|be)\s+(?:not|never)|(?:must|should|can|wo|is|are)n['’]t)\b|^\s+(?:not|never)\b/i;
const CONDITIONAL = /\b(?:if|unless|provided that|subject to|pending approval)\b/i;
/** A choice offered as one of several: "Redis or DynamoDB", "either Redis or". */
const ALTERNATIVE_BEFORE = /\b(?:or|nor|either|and\/or)\s*$/i;
/** "Redis or DynamoDB", "DynamoDB, Redis or Postgres"; "Redis, not Postgres or X" is a choice. */
const ALTERNATIVE_AFTER = /^\s*(?:,(?!\s*(?:not|never)\b)\s*[^,.;:!?]{1,40}?)*,?\s*(?:or|nor|and\/or)\b/i;

function clauseAround(sentence: string, start: number, end: number): { before: string; after: string } {
  let from = 0;
  let to = sentence.length;
  for (const m of sentence.matchAll(CLAUSE)) {
    const at = m.index ?? 0;
    if (at + m[0].length <= start) from = at + m[0].length;
    else if (at >= end && to === sentence.length) to = at;
  }
  return { before: sentence.slice(from, start), after: sentence.slice(end, to) };
}

function insideQuotes(sentence: string, start: number): boolean {
  const before = sentence.slice(0, start);
  const straight = (before.match(/"/g) ?? []).length;
  return straight % 2 === 1 || before.lastIndexOf('“') > before.lastIndexOf('”');
}

/** How the sentence uses the choice word found at [start, end). */
export function readUse(sentence: string, start: number, end: number): Use {
  if (UNDECIDED.test(sentence) || CONDITIONAL.test(sentence) || insideQuotes(sentence, start)) return 'unsure';
  // One of several alternatives picks nothing (re-audit R04).
  if (ALTERNATIVE_BEFORE.test(sentence.slice(0, start)) || ALTERNATIVE_AFTER.test(sentence.slice(end))) return 'unsure';
  const { before, after } = clauseAround(sentence, start, end);
  const near = before.trim().split(/\s+/).slice(-LOOKBACK_WORDS).join(' ');
  if (HISTORY.test(near) || /\b(?:was|were)\s*$/i.test(before)) return 'unsure';
  if (/\breplac(?:e|ing)\b/i.test(before) && /\bwith\b/i.test(after)) return 'leaves';
  // Only the words after the last "with", "to" or "by" speak about this choice:
  // in "replace Redis with Postgres", "replace" is about Redis.
  const targets = [...near.matchAll(TARGET)];
  const own = targets.length ? near.slice((targets.at(-1)!.index ?? 0) + targets.at(-1)![0].length) : near;
  if (LEAVING.test(own) || NEGATION.test(own)) return 'leaves';
  // A negation of the move itself still reaches its target: "do not switch
  // session storage to Redis". An "and" starts a new move: "do not use
  // Postgres and move to Redis".
  const clauseTargets = [...before.matchAll(TARGET)];
  if (clauseTargets.length) {
    const move = before.slice(0, clauseTargets.at(-1)!.index ?? 0).split(/\s+and\s+/i).at(-1)!;
    if (NEGATION.test(move)) return 'leaves';
  }
  // "from Redis back to Postgres", "from Postgres to Redis": the start of a move.
  if (/\bfrom(?:\s+the)?\s*$/i.test(own) && /\b(?:to|into|onto)\b/i.test(after)) return 'leaves';
  if (LEFT_AFTER.test(after) || PROHIBITED.test(after)) return 'leaves';
  return 'uses';
}

// Match the count and interval as one choice. Keep original offsets for readUse
// so "from 100 requests a minute to ..." and negations still work.
const RATE = /(?<![\w.,+-])(\d+)\s+requests?(?:\s*\/\s*|\s+(?:per|a|an|each|every)\s+)(second|minute|hour|day|week|month|year)s?\b/gi;
const rateKey = (m: RegExpMatchArray) => m[1] + ' requests per ' + m[2].toLowerCase();

const DURATION = /(?<![\w.,+-])(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)[\s-]+(second|minute|hour|day|week|month|year)s?\b/gi;
const NUMBERS = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
function durationKey(m: RegExpMatchArray) {
  const value = NUMBERS.indexOf(m[1].toLowerCase());
  return (value < 0 ? m[1] : value) + ' ' + m[2].toLowerCase();
}

// Preserve the explicit dimensions of a quota. A plan can omit the scope,
// but a shared cap or a different principal cannot prove a per-customer cap.
function quotaScope(text: string) {
  if (/\b(?:global(?:ly)?|shared|in total|across all|combined)\b/i.test(text)) return 'global';
  return /\b(?:per|for (?:each|every))[\s-]+(?!seconds?\b|minutes?\b|hours?\b|days?\b|weeks?\b|months?\b|years?\b)([a-z]+)/i
    .exec(text)?.[1].toLowerCase();
}

export function measurementKeys(choice: string, subject: string): string[] | undefined {
  if (/\d+\s+requests?\b/i.test(choice)) {
    const audience = /\b(public|internal|private)\b/i.exec(subject)?.[1].toLowerCase();
    const scope = quotaScope(choice);
    // Unrecognised or compound quotas cannot match on "requests" alone.
    const rates = [...choice.matchAll(RATE)];
    if (rates.length !== 1) return [];
    return [[rateKey(rates[0]), audience, scope].join('|')];
  }
  const terms = Array.from(choice.matchAll(DURATION), durationKey);
  if (terms.length) return terms.length === 1 ? terms : [];
  return undefined;
}

function rateMatches(text: string, match: RegExpExecArray, key: string) {
  const [rate, audience, scope] = key.split('|');
  if (rateKey(match) !== rate) return false;
  const { before, after } = clauseAround(text, match.index, match.index + match[0].length);
  const clause = before.split(/\s+and\s+/i).at(-1) + match[0] + after.split(/\s+and\s+/i)[0];
  const statedScope = quotaScope(clause);
  if (scope && statedScope && statedScope !== scope) return false;
  const statedAudience = /\b(public|internal|private)\b/i.exec(clause)?.[1].toLowerCase();
  return !audience || !statedAudience || statedAudience === audience;
}

/** Where a word appears, whole-word, case ignored. */
export function findWord(text: string, word: string): { start: number; end: number }[] {
  if (/^\d+ requests per /.test(word)) {
    return [...text.matchAll(RATE)].filter((m) => rateMatches(text, m, word))
      .map((m) => ({ start: m.index, end: m.index + m[0].length }));
  }
  if (/^\d+ (?:second|minute|hour|day|week|month|year)$/.test(word)) {
    return [...text.matchAll(DURATION)].filter((m) => durationKey(m) === word)
      .map((m) => ({ start: m.index, end: m.index + m[0].length }));
  }
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'gi');
  return [...text.matchAll(re)].map((m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
}

/** The words of a choice the plan uses, given the spellings to look for. */
export function usedWords(sentence: string, words: string[], spellings: (w: string) => string[]): string[] {
  return words.filter((w) =>
    (w.includes(' ') ? [w] : spellings(w)).some((form) =>
      findWord(sentence, form).some(({ start, end }) => readUse(sentence, start, end) === 'uses')),
  );
}

/** True when the sentence mentions any of the words, however it uses them. */
export function mentionsAny(sentence: string, words: string[], spellings: (w: string) => string[]): boolean {
  // Even an unfamiliar value fills the subject's slot. Do not borrow a
  // known number from the next sentence about a different job.
  if (words.some((w) => w.includes(' requests per ')) && sentence.match(RATE)) return true;
  if (words.some((w) => /^\d+ [a-z]+$/.test(w)) && sentence.match(DURATION)) return true;
  return words.some((w) => (w.includes(' ') ? [w] : spellings(w)).some((form) => findWord(sentence, form).length > 0));
}

/** A purpose such as "for caching", excluding "for it", "for now", etc. */
const PURPOSE =
  /\bfor\s+(?!(?:it|them|this|that|these|those|now|sure|good|example|instance|the time being|all)\b)(?:the\s+|our\s+|a\s+|an\s+|its\s+)?[a-z]/i;
/** "Store carts in X", "sessions in Y", "use X as a cache". */
const ASSIGNMENT = /\b(?:in|as|via|on|using|with)\s+[a-z]/i;

/** Keep separate instructions like "Redis for caching and X for sessions" apart.
 * A hint can fill in a missing subject, but never override an explicit purpose. */
export function statementsAbout(
  sentences: string[],
  namesSubject: (text: string) => boolean,
  picksChoice: (text: string) => boolean,
): string[] {
  const statements = sentences.flatMap((s) => {
    const parts = s.split(/[,;]\s*(?:(?:and|but)\s+)?|\s+(?:and|but|whereas)\s+/i);
    // Keep lists, reversals and "Redis, not Postgres" intact. A second task
    // can name its subject directly ("store sessions in X") without "for".
    if (parts.length < 2) return [s];
    const tasks = parts.filter((p) => PURPOSE.test(p) || ASSIGNMENT.test(p));
    if (tasks.length < 2) return [s];
    if (UNDECIDED.test(s) || NEGATION.test(s) || CONDITIONAL.test(s)) return [];
    // A choice in another task must not be inherited through the adjacent-sentence rule.
    return tasks.filter(namesSubject);
  });
  const about = statements.map(namesSubject);
  const implicit = !about.some(Boolean);
  return statements.filter((s, i) => {
    if (about[i]) return true;
    if (PURPOSE.test(s)) return false;
    return implicit || [i - 1, i + 1].some((j) => about[j] && !picksChoice(statements[j]!));
  });
}
