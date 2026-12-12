import { describe, expect, it } from 'vitest';
import { LedgerRepo } from '../src/ledger/repo';
import { contentWords, resolveSubject, sameSubjectName } from '../src/resolve/resolve';
import { createSqliteExecutor } from './helpers/sqlite-executor';

describe('subject names', () => {
  it('keeps content words, drops stopwords and plural s', () => {
    expect(contentWords('How long we keep Orders')).toEqual(['long', 'keep', 'order']);
    expect(contentWords('calls between services')).toEqual(['call', 'service']);
  });

  it.each([
    ['session storage', 'session store', true],
    ['session storage', 'Session Stores', true],
    ['payment provider', 'payment providers', true],
    ['public API rate limit', 'rate limit of the public API', true],
    ['payment provider', 'payment fees', false],
    ['session storage', 'session expiry', false],
    ['product search', 'product photo storage', false],
    ['release schedule', 'release', false],
  ])('%s vs %s -> %s', (a, b, same) => {
    expect(sameSubjectName(a, b)).toBe(same);
  });
});

describe('resolveSubject', () => {
  const repo = () => new LedgerRepo({ db: createSqliteExecutor() });

  it('reuses an exact alias', async () => {
    const r = repo();
    const s = await r.createSubject('Session storage');
    expect((await resolveSubject(r, 'SESSION STORAGE')).id).toBe(s.id);
  });

  it('matches a near name and remembers it as an alias', async () => {
    const r = repo();
    const s = await r.createSubject('session storage');
    expect((await resolveSubject(r, 'session stores')).id).toBe(s.id);
    expect((await r.findSubjectByAlias('session stores'))?.id).toBe(s.id);
  });

  it('creates a new subject when nothing is close', async () => {
    const r = repo();
    const s = await r.createSubject('session storage');
    const other = await resolveSubject(r, 'session expiry');
    expect(other.id).not.toBe(s.id);
    expect(other.canonicalName).toBe('session expiry');
  });
});
