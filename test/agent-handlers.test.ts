import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { actions } from '../src/agent/actions';
import { NO_FINDING_NOTE, checkConflicts, standsNote, draftPageUpdate, getCurrentDecision, getDecisionHistory } from '../src/agent/handlers';
import demoSite from '../src/agent/mock/demo-site.json';
import { createSeedLedger } from '../src/agent/mock/seed-ledger';
import { pageAriFrom } from '../src/agent/page-ref';
import type { Decision } from '../packages/schema';

const items = demoSite.items as Record<string, { id: string; url: string }>;
const forge = { installContext: `ari:cloud:confluence::site/${demoSite.cloudId}` };
const sample = { note: expect.stringContaining('Sample data') };

afterEach(() => vi.restoreAllMocks());

describe('get-current-decision', () => {
  it('returns the current decision with its source, marked as sample data', async () => {
    // Forge adds its own fields to the payload; they must not break the call.
    const reply = await getCurrentDecision({ subject: 'session storage', context: {} });
    expect(reply).toMatchObject({ contested: false, ...sample });
    const current = 'current' in reply ? reply.current : [];
    expect(current.find((d) => d.choice === 'Redis')).toMatchObject({
      ownerName: 'Ben Ortiz',
      sources: [{ url: expect.stringContaining('/browse/LUMEN-3?focusedCommentId=') }],
    });
    expect(current.map((d) => d.choice)).not.toContain('Postgres');
  });

  it('says so when nothing is recorded', async () => {
    expect(await getCurrentDecision({ subject: 'office plants' })).toMatchObject({ subject: null, current: [] });
  });

  it.each([[{}], [{ subject: ' ' }], [undefined]])('explains bad input %j', async (payload) => {
    expect(await getCurrentDecision(payload)).toEqual({ error: expect.stringContaining('session storage') });
    expect(await getDecisionHistory(payload)).toEqual({ error: expect.stringContaining('session storage') });
  });

  it('reports a ledger failure without the details or a made-up answer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(actions, 'getCurrentDecision').mockRejectedValue(new Error('secret table name'));
    expect(await getCurrentDecision({ subject: 'logs' })).toEqual({ error: expect.stringContaining('do not guess') });
  });
});

describe('get-decision-history', () => {
  it('labels the seeded rate-limit dispute without declaring both choices current', async () => {
    const reply = await getDecisionHistory({ subject: 'public API rate limit' });
    expect(reply).toMatchObject({ note: expect.stringMatching(/unresolved|contested/i) });
    expect(reply).toMatchObject({ note: expect.stringMatching(/proposed[^.]*600/i) });
    expect(reply).not.toMatchObject({ note: expect.stringContaining('What stands now') });
  });

  it('returns every step, oldest first, and how they relate', async () => {
    const reply = await getDecisionHistory({ subject: 'release schedule' });
    expect(reply).toMatchObject({
      decisions: [
        { choice: 'Weekly, every Thursday' },
        { choice: 'After every merge' },
        { choice: 'No releases from 18 December to 2 January' },
      ],
      edges: [{ type: 'SUPERSEDES' }, { type: 'REFINES' }],
      ...sample,
    });
  });
});

describe('what stands in a history (found live on bjsa)', () => {
  const made = (id: string, choice: string, status: string) =>
    ({ id, choice, status, validTo: null }) as unknown as Decision;
  const redis = made('r', 'Redis', 'confirmed');
  const expiry = made('e', 'Redis with 30-minute inactivity expiry', 'proposed');

  it('names what stands and keeps a decision in review out of it', () => {
    const note = standsNote([redis], [redis, expiry]);
    expect(note).toContain('What stands now: "Redis".');
    expect(note).toContain('Waiting for review, not current: "Redis with 30-minute inactivity expiry"');
  });

  it('adds the note to the history reply when a decision is in review', async () => {
    vi.spyOn(actions, 'getDecisionHistory').mockResolvedValue({
      subject: { canonicalName: 'User session storage' } as never,
      decisions: [redis, expiry],
      edges: [],
    });
    vi.spyOn(actions, 'getCurrentDecision').mockResolvedValue({ subject: null, current: [redis], contested: false });
    const reply = await getDecisionHistory({ subject: 'session storage' });
    expect(reply).toMatchObject({ note: expect.stringContaining('What stands now: "Redis".') });
    expect(reply).toMatchObject({ note: expect.stringContaining('Waiting for review, not current') });
  });
});

describe('check-conflicts', () => {
  it('finds a plan that follows a replaced decision, and the work at risk', async () => {
    const reply = await checkConflicts({ plan: "We'll keep user sessions in Postgres and add an index." });
    expect(reply).toMatchObject({
      findings: [
        {
          verdict: 'conflicts',
          supersededMatch: { choice: 'Postgres' },
          atRisk: [
            { title: expect.stringContaining('LUMEN-1'), url: expect.stringContaining('/browse/LUMEN-1') },
            { title: expect.stringContaining('LUMEN-2') },
          ],
        },
      ],
      ...sample,
    });
  });

  it('accepts subjects as comma-separated text', async () => {
    const reply = await checkConflicts({ plan: 'Charge cards with Stripe.', subjects: 'payment provider, , feature flags' });
    const findings = 'findings' in reply ? reply.findings : [];
    expect(findings.map((f) => [f.subject.canonicalName, f.verdict])).toEqual([
      ['payment provider', 'conflicts'],
    ]);
  });

  it('shows both sides of a contradiction', async () => {
    const reply = await checkConflicts({ plan: 'Set the API rate limit to 600.' });
    expect(reply).toMatchObject({ findings: [{ verdict: 'contested', current: { length: 2 } }] });
  });

  // Re-audit R04: no finding is not approval, and the reply says so.
  it.each([
    'Do not switch session storage to Redis.',
    'Use Redis or DynamoDB for session storage.',
    'Use Redis for caching. Use DynamoDB for session storage.',
  ])('says Lore could not tell for "%s"', async (plan) => {
    const reply = await checkConflicts({ plan });
    expect(reply).toMatchObject({ findings: [] });
    expect('note' in reply && reply.note).toContain(NO_FINDING_NOTE);
  });

  it('adds no such note when there is a finding', async () => {
    const reply = await checkConflicts({ plan: 'Set the API rate limit to 600.' });
    expect('note' in reply && reply.note).not.toContain("couldn't establish");
  });

  it.each([[undefined], [{}], [{ plan: '' }], [{ plan: 'x'.repeat(20001) }], [{ plan: 'x', subjects: 'a,'.repeat(21) }]])(
    'explains bad input',
    async (payload) => {
      expect(await checkConflicts(payload)).toEqual({ error: expect.stringContaining('20,000') });
    },
  );
});

describe('draft-page-update', () => {
  it('drafts a correction for a stale page without posting it', async () => {
    const draft = vi.spyOn(actions, 'draftPageUpdate');
    const reply = await draftPageUpdate({ page: items['session-postgres']!.url }, forge);
    expect(reply).toMatchObject({
      posted: false,
      updates: [
        { subject: 'session storage', outdated: { choice: 'Postgres' }, replacement: { choice: 'Redis' } },
      ],
      ...sample,
    });
    expect('updates' in reply && reply.updates[0]?.draft).toMatch(/Redis[\s\S]*Why: The session table[\s\S]*focusedCommentId/);
    expect(draft).toHaveBeenCalledTimes(1);
    expect(draft.mock.calls[0]?.[0].post).toBe(false);
  });

  it('returns nothing to fix when the page still stands', async () => {
    expect(await draftPageUpdate({ page: items['frontend-react']!.id }, forge)).toMatchObject({ updates: [] });
  });

  it('skips to the decision that stands when the replacement was replaced too', async () => {
    const { decisions, edges, subjects } = createSeedLedger();
    const find = (id: string) => structuredClone(decisions.find((d) => d.id === id)!);
    const [old, middle, last] = [find('session-postgres'), find('session-redis'), find('session-expiry')];
    middle.validTo = last.validFrom;
    vi.spyOn(actions, 'getDecisionHistory').mockResolvedValue({
      subject: subjects[0]!,
      decisions: [old, middle, last],
      edges: [...edges.filter((e) => e.toId === old.id), { ...edges[0]!, type: 'SUPERSEDES', fromId: last.id, toId: middle.id }],
    });
    const reply = await draftPageUpdate({ page: items['session-postgres']!.id }, forge);
    expect(reply).toMatchObject({ updates: [{ replacement: { id: 'session-expiry' } }] });
  });

  it('asks for a page when there is none', async () => {
    expect(await draftPageUpdate({}, forge)).toEqual({ error: expect.stringContaining('link or a page ID') });
  });
});

describe('pageAriFrom', () => {
  const want = `ari:cloud:confluence:${demoSite.cloudId}:page/123`;
  it.each([
    ['an ARI', { page: want }],
    ['an id', { page: '123' }],
    ['a link', { page: 'https://x.atlassian.net/wiki/spaces/ENG/pages/123/Some+title' }],
    ['an edit link', { page: 'https://x.atlassian.net/wiki/spaces/ENG/pages/edit-v2/123' }],
    ['an old link', { page: 'https://x.atlassian.net/wiki/pages/viewpage.action?pageId=123' }],
    ['the open page', { context: { confluence: { contentId: '123' } } }],
  ])('reads %s', (_, payload) => {
    expect(pageAriFrom(payload, forge)).toBe(want);
  });

  it('never falls back to the open page when a bad page was named', () => {
    expect(pageAriFrom({ page: 'that ADR', context: { confluence: { contentId: '123' } } }, forge)).toBeNull();
  });
});

describe('skill and manifest', () => {
  it('offers MCP clients every tool the agent has', () => {
    const list = (text: string, key: string) =>
      new RegExp(`\\n {6}${key}:\\r?\\n((?: {8}- .*\\r?\\n)+)`).exec(text)?.[1]?.match(/[\w-]{3,}/g);
    const agent = manifest.slice(manifest.indexOf('rovo:agent:'), manifest.indexOf('rovo:skill:'));
    const mcp = manifest.slice(manifest.indexOf('rovo:mcp:'));
    expect(list(mcp, 'tools')).toHaveLength(4);
    expect(list(mcp, 'tools')).toEqual(list(agent, 'actions'));
  });

  const skill = readFileSync('skills/lore/SKILL.md', 'utf8').replace(/\r\n/g, '\n');
  const manifest = readFileSync('manifest.yml', 'utf8');

  it('has valid frontmatter and allows only actions that exist', () => {
    const front = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1] ?? '';
    expect(front).toContain('name: lore\n');
    expect((/description: (.*)/.exec(front)?.[1] ?? '').length).toBeLessThanOrEqual(1024);
    const tools = (/allowed-tools: (.*)/.exec(front)?.[1] ?? '').split(' ');
    expect(tools).toHaveLength(4);
    for (const tool of tools) expect(manifest).toContain(`    - key: ${tool}\n`.replace('\n', ''));
  });
});
