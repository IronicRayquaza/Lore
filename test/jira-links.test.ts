import { beforeEach, describe, expect, it, vi } from 'vitest';

const requestJira = vi.fn();
vi.mock('@forge/api', () => ({
  default: { asApp: () => ({ requestJira }) },
  route: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw({ raw: parts }, ...values),
}));
vi.mock('@forge/events', () => ({ Queue: class {} }));

import { fetchSource } from '../src/ingest/fetch';
import { repairJiraLinks } from '../src/ingest/handlers';
import { LedgerRepo } from '../src/ledger/repo';
import { createSqliteExecutor } from './helpers/sqlite-executor';

const COMMENT = 'ari:cloud:jira:c1:issue-comment/10/20';
const SITE = 'https://example.atlassian.net';
const GATEWAY = 'https://api.atlassian.com';
const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

function jira(serverInfo: unknown) {
  requestJira.mockImplementation(async (path: string) => {
    if (path.includes('serverInfo')) return serverInfo;
    if (path.includes('/comment/')) return reply({ id: '20', self: `${GATEWAY}/ex/jira/c1/rest/api/3/issue/10/comment/20` });
    return reply({ key: 'L-3', fields: { summary: 'Checkout is slow' } });
  });
}

describe('Jira links', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('point to the site, not to the API', async () => {
    jira(reply({ baseUrl: SITE }));
    expect((await fetchSource(COMMENT))?.url).toBe(`${SITE}/browse/L-3?focusedCommentId=20`);
  });

  it("don't stop a comment from being read when the site's address is unknown", async () => {
    for (const bad of [reply({}, 500), reply({}), reply({ baseUrl: GATEWAY })]) {
      jira(bad);
      expect((await fetchSource(COMMENT))?.title).toBe('L-3 Checkout is slow');
    }
  });

  it('saved with the API address are repaired; other links are left alone', async () => {
    const repo = new LedgerRepo({ db: createSqliteExecutor() });
    const subject = await repo.createSubject('session storage');
    const add = (url: string, kind: 'jira-comment' | 'confluence-page') =>
      repo.insertDecision({
        subjectId: subject.id,
        choice: 'Redis',
        rationale: 'r',
        quote: 'q',
        ownerAri: null,
        ownerName: 'Ben Ortiz',
        confidence: 0.9,
        status: 'confirmed',
        validFrom: '2026-11-20T00:00:00.000Z',
        source: { ari: COMMENT, containerAri: 'ari:cloud:jira:c1:issue/10', kind, version: null, url, title: 'T' },
      });
    const broken = await add(`${GATEWAY}/browse/L-3?focusedCommentId=20`, 'jira-comment');
    const page = await add(`${SITE}/wiki/p/1`, 'confluence-page');
    const url = async (id: string) => (await repo.getDecision(id))?.sources[0]?.url;

    await repairJiraLinks(repo, async () => null);
    expect(await url(broken.id)).toContain(GATEWAY);

    const siteUrl = vi.fn(async () => SITE);
    await repairJiraLinks(repo, siteUrl);
    expect(await url(broken.id)).toBe(`${SITE}/browse/L-3?focusedCommentId=20`);
    expect(await url(page.id)).toBe(`${SITE}/wiki/p/1`);

    await repairJiraLinks(repo, siteUrl);
    expect(siteUrl).toHaveBeenCalledTimes(1);
  });
});
