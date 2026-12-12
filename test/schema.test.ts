import { describe, expect, it } from 'vitest';
import {
  ACTION_SCHEMAS,
  AGENT_ACTIONS,
  CONTRACT_VERSION,
  CheckConflictsInput,
  Decision,
  DraftPageUpdateInput,
  ListSubjectsInput,
  isCurrent,
  normalizeAlias,
} from '../packages/schema';

const decision = {
  id: 'd1',
  subjectId: 's1',
  choice: 'Redis for sessions',
  rationale: 'Postgres session table is the top write hotspot.',
  quote: 'Moving sessions to Redis from next sprint.',
  ownerAri: 'ari:cloud:identity::user/abc',
  confidence: 0.86,
  status: 'confirmed',
  validFrom: '2026-11-20T09:00:00.000Z',
  validTo: null,
  createdAt: '2026-11-20T09:01:00.000Z',
  sources: [
    {
      id: 'src1',
      decisionId: 'd1',
      ari: 'ari:cloud:jira:site-1:issue-comment/201',
      containerAri: 'ari:cloud:jira:site-1:issue/200',
      kind: 'jira-comment',
      version: null,
      url: 'https://example.atlassian.net/browse/ENG-12',
      title: 'ENG-12',
    },
  ],
};

describe('contract-v1', () => {
  it('is versioned', () => {
    expect(CONTRACT_VERSION).toBe('contract-v1');
  });

  it('accepts a well-formed Decision and rejects a long quote or a bad ARI', () => {
    expect(Decision.parse(decision)).toEqual(decision);
    expect(Decision.safeParse({ ...decision, quote: 'x'.repeat(281) }).success).toBe(false);
    expect(Decision.safeParse({ ...decision, ownerAri: 'user-abc' }).success).toBe(false);
    expect(Decision.safeParse({ ...decision, validFrom: '20 Nov 2026' }).success).toBe(false);
  });

  it('applies input defaults', () => {
    expect(ListSubjectsInput.parse({})).toEqual({ limit: 50 });
    expect(
      DraftPageUpdateInput.parse({ decisionId: 'd1', pageAri: 'ari:cloud:confluence:site-1:page/1' }).post,
    ).toBe(true);
    expect(CheckConflictsInput.safeParse({ plan: '   ' }).success).toBe(false);
  });

  it('has schemas for every action and exposes four to the agent', () => {
    expect(Object.keys(ACTION_SCHEMAS)).toHaveLength(9);
    expect(AGENT_ACTIONS).toEqual(['getCurrentDecision', 'getDecisionHistory', 'checkConflicts', 'draftPageUpdate']);
  });

  it('treats only open, non-rejected decisions as current', () => {
    expect(isCurrent({ validTo: null, status: 'confirmed' })).toBe(true);
    expect(isCurrent({ validTo: null, status: 'proposed' })).toBe(true);
    expect(isCurrent({ validTo: null, status: 'rejected' })).toBe(false);
    expect(isCurrent({ validTo: '2026-12-01T00:00:00.000Z', status: 'confirmed' })).toBe(false);
  });

  it('normalises aliases', () => {
    expect(normalizeAlias('  Session\tSTORE  ')).toBe('session store');
  });
});
