// M3 Resolve (Member A, T09): which subject does a decision belong to?
//
// 1. The extraction prompt lists known subjects, so the model usually reuses
//    an exact name (no extra LLM call).
// 2. Exact alias match.
// 3. Keyword candidates (alias LIKE), accepted when their content words match
//    the new name word for word, allowing plurals and word endings
//    ("session stores" = "session storage"). Free; no LLM call.
// 4. Otherwise a new subject.
// A match adds the new name as an alias, so the next lookup is exact.
import { normalizeAlias, type Subject } from '../../packages/schema';
import type { LedgerRepo } from '../ledger/repo';

const STOPWORDS = new Set([
  'a', 'an', 'the', 'of', 'for', 'to', 'in', 'on', 'at', 'by', 'and', 'or', 'with',
  'our', 'we', 'us', 'how', 'what', 'which', 'when', 'where', 'between', 'per',
]);
const PREFIX = 4;

/** Content words, lower-case, plural "s" removed. */
export function contentWords(name: string): string[] {
  return normalizeAlias(name)
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOPWORDS.has(w))
    .map((w) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

const sameWord = (a: string, b: string) =>
  a === b || (a.length >= PREFIX && b.length >= PREFIX && a.slice(0, PREFIX) === b.slice(0, PREFIX));

/** True when both names have the same content words, in any order. */
export function sameSubjectName(a: string, b: string): boolean {
  const wa = contentWords(a);
  const wb = contentWords(b);
  if (wa.length === 0 || wa.length !== wb.length) return false;
  const left = [...wb];
  return wa.every((w) => {
    const i = left.findIndex((x) => sameWord(w, x));
    if (i < 0) return false;
    left.splice(i, 1);
    return true;
  });
}

async function keywordMatch(repo: LedgerRepo, name: string): Promise<Subject | null> {
  const seen = new Map<string, Subject>();
  for (const word of contentWords(name).filter((w) => w.length >= 3)) {
    for (const s of await repo.searchSubjects(word.slice(0, Math.max(PREFIX, Math.min(word.length, 6))), 10)) {
      seen.set(s.id, s);
    }
  }
  for (const subject of seen.values()) {
    if ([subject.canonicalName, ...subject.aliases].some((alias) => sameSubjectName(alias, name))) return subject;
  }
  return null;
}

export async function resolveSubject(repo: LedgerRepo, name: string): Promise<Subject> {
  const exact = await repo.findSubjectByAlias(name);
  if (exact) return exact;
  const similar = await keywordMatch(repo, name);
  if (similar) {
    await repo.addAlias(similar.id, name);
    return similar;
  }
  return repo.createSubject(name);
}
