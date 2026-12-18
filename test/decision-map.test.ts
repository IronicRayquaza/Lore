import { describe, expect, it, vi } from 'vitest';
import { actions } from '../src/agent/actions';
import { getAtRisk, getMapSubjects, getSubjectTimeline, relationsOf } from '../src/ui/decision-map';
import { filterSubjects, type Filter } from '../static/decision-map/src/filter';

const steps = async (subject: string) =>
  (await getSubjectTimeline(subject))?.items.map((i) => `${i.state}: ${i.decision.choice}`);

describe('decision map', () => {
  it('lists every subject with what stands today', async () => {
    const { subjects, sample } = await getMapSubjects();
    expect(sample).toBe(true);
    expect(subjects).toHaveLength(16);
    expect(subjects.find((s) => s.name.toLowerCase() === 'session storage')).toMatchObject({
      current: expect.arrayContaining(['Redis']),
      changed: true,
      contested: false,
    });
    expect(subjects.map((s) => s.contested).indexOf(false)).toBe(2);
  });

  it('leaves a decision in review out of what stands, unless it is contested (Astra R03)', async () => {
    const { subjects: real } = await actions.listSubjects({ limit: 200 });
    const row = real.find((r) => r.current.length > 0)!;
    const confirmed = { ...row.current[0]!, status: 'confirmed' as const, choice: 'After every merge' };
    const pending = { ...confirmed, id: 'dec-pending', status: 'proposed' as const, choice: 'No releases in the holidays' };
    const spy = vi.spyOn(actions, 'listSubjects').mockResolvedValue({
      subjects: [
        { ...row, current: [confirmed, pending], contested: false },
        { ...row, subject: { ...row.subject, id: 'sub-x', canonicalName: 'x' }, current: [confirmed, pending], contested: true },
      ],
    });
    const { subjects } = await getMapSubjects();
    spy.mockRestore();
    expect(subjects.map((s) => s.current)).toEqual([
      ['After every merge', 'No releases in the holidays'], // contested, listed first
      ['After every merge'],
    ]);
  });

  it('shows a confirmed choice once', async () => {
    const { subjects } = await getMapSubjects();
    expect(subjects.find((s) => s.name.toLowerCase() === 'payment provider')?.current).toEqual(['Adyen']);
  });

  it('shows a subject newest first, with what replaced what', async () => {
    const timeline = await getSubjectTimeline('release schedule');
    expect(timeline?.items).toMatchObject([
      { state: 'current', relations: [{ type: 'REFINES', choice: 'After every merge' }] },
      { state: 'current', relations: [{ type: 'SUPERSEDES', choice: 'Weekly, every Thursday' }] },
      { state: 'superseded', relations: [] },
    ]);
  });

  it('marks both sides of a contradiction', async () => {
    expect(await steps('public API rate limit')).toEqual([
      expect.stringMatching(/^contested: 600/),
      expect.stringMatching(/^contested: 100/),
    ]);
  });

  it('agrees with the action layer on every state', async () => {
    const { subjects } = await getMapSubjects();
    for (const { name } of subjects) {
      for (const { decision, state } of (await getSubjectTimeline(name))!.items) {
        const { items } = await actions.getDecisionsForContent({ ari: decision.sources[0]!.ari });
        expect(items.find((i) => i.decision.id === decision.id)?.state).toBe(state);
      }
    }
  });

  // Re-audit R03, R08: a subject with only a decision in review says it is
  // waiting, and a full list says there may be more.
  it('says when a subject only has a decision waiting, and when the list is capped', async () => {
    const { standsLine } = await import('../src/ui/format');
    expect(standsLine(['redis'], 1)).toBe('Redis');
    expect(standsLine([], 1)).toBe('1 waiting for review');
    expect(standsLine([], 0)).toBe('Nothing current');
    expect((await getMapSubjects()).capped).toBe(false);
    const many = Array.from({ length: 200 }, () => (null as never));
    const spy = vi.spyOn(actions, 'listSubjects').mockResolvedValueOnce({ subjects: many.map((_, i) => ({
      subject: { id: `s${i}`, canonicalName: `s${i}`, aliases: [`s${i}`], createdAt: '2026-12-01T00:00:00.000Z' },
      current: [], decisionCount: 0, lastChangedAt: '2026-12-01T00:00:00.000Z', contested: false,
    })) });
    expect((await getMapSubjects()).capped).toBe(true);
    spy.mockRestore();
  });

  it('lists the work at risk from a replaced decision', async () => {
    const { items, incomplete } = await getAtRisk('session-postgres');
    expect(items.map((i) => i.title)).toEqual([
      expect.stringContaining('LUMEN-1'),
      expect.stringContaining('LUMEN-2'),
    ]);
    expect(incomplete).toBe(false);
  });

  it('passes on that some linked work could not be checked', async () => {
    const spy = vi.spyOn(actions, 'getBlastRadius').mockResolvedValueOnce({
      decisionId: 'session-postgres', items: [], cachedAt: null, incomplete: true,
    });
    expect(await getAtRisk('session-postgres')).toEqual({ items: [], incomplete: true, cachedAt: null });
    spy.mockRestore();
  });

  // Re-audit R09, §05: a last good result reused during an outage keeps its time.
  it('passes on when reused linked work was saved', async () => {
    const at = '2026-12-17T10:00:00.000Z';
    const spy = vi.spyOn(actions, 'getBlastRadius').mockResolvedValueOnce({
      decisionId: 'session-postgres', items: [], cachedAt: at, incomplete: true,
    });
    expect(await getAtRisk('session-postgres')).toEqual({ items: [], incomplete: true, cachedAt: at });
    spy.mockRestore();
  });

  it('says a repeated relation once', async () => {
    const { decisions, edges } = await actions.getDecisionHistory({ subject: 'session storage' });
    const edge = edges[0]!;
    const from = decisions.find((d) => d.id === edge.fromId)!;
    const twin = { ...decisions.find((d) => d.id === edge.toId)!, id: 'twin' };
    const twice = [edge, { ...edge, id: 'edge-twin', toId: 'twin' }];
    expect(relationsOf(from, [...decisions, twin], twice)).toEqual([{ type: edge.type, choice: twin.choice }]);
  });

  it('returns nothing for a subject that is gone', async () => {
    expect(await getSubjectTimeline('office plants')).toBeNull();
  });
});

describe('subject filter', () => {
  const names = async (query: string, filter: Filter) =>
    filterSubjects((await getMapSubjects()).subjects, query, filter).map((s) => s.name.toLowerCase());

  it('finds a subject by another name or by what stands today', async () => {
    expect(await names('Session Table', 'all')).toEqual(['session storage']);
    expect(await names('redis', 'all')).toContain('session storage');
  });

  it('keeps contested or changed subjects', async () => {
    expect(await names('', 'contested')).toContain('public api rate limit');
    expect(await names('', 'changed')).toHaveLength(6);
    expect(await names('', 'changed')).toContain('session storage');
  });
});
