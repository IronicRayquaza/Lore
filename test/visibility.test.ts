import { beforeEach, describe, expect, it, vi } from 'vitest';

// Each test sets what the signed-in viewer may open: path -> HTTP status.
let statuses: Record<string, number> = {};
const requests: string[] = [];
const reply = (path: string) => {
  requests.push(path);
  const status = statuses[path] ?? 200;
  if (status === 0) return Promise.reject(new Error('network down'));
  return Promise.resolve({ ok: status >= 200 && status < 300, status });
};
vi.mock('@forge/api', () => ({
  default: { asUser: () => ({ requestJira: reply, requestConfluence: reply }) },
  route: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw({ raw: parts }, ...values),
}));

const { createUserCanView } = await import('../src/actions/visibility');

const COMMENT = 'ari:cloud:jira:c1:issue-comment/10/20';
const OTHER_COMMENT = 'ari:cloud:jira:c1:issue-comment/10/21';
const PAGE = 'ari:cloud:confluence:c1:page/1';
const commentPath = (issue: string, comment: string) => `/rest/api/3/issue/${issue}/comment/${comment}`;

describe('createUserCanView (R01)', () => {
  beforeEach(() => {
    statuses = {};
    requests.length = 0;
  });

  it('checks the exact Jira comment, not just its issue', async () => {
    // Both viewers can open issue 10; only the first may read comment 20.
    const canRead = createUserCanView();
    expect(await canRead(COMMENT)).toBe(true);
    expect(requests).toEqual([commentPath('10', '20')]);

    statuses[commentPath('10', '20')] = 404; // Jira hides restricted comments as not found
    const restricted = createUserCanView();
    expect(await restricted(COMMENT)).toBe(false);
    // The other comment on the same issue is checked on its own.
    expect(await restricted(OTHER_COMMENT)).toBe(true);
  });

  it('hides a deleted or forbidden comment, and reports a check that failed as a failure', async () => {
    statuses[commentPath('10', '20')] = 403;
    expect(await createUserCanView()(COMMENT)).toBe(false);
    // A failure is not a "no": callers hide the source and know they couldn't check (re-audit R01).
    statuses[commentPath('10', '20')] = 503;
    await expect(createUserCanView()(COMMENT)).rejects.toThrow(/HTTP 503/);
    statuses[commentPath('10', '20')] = 0;
    await expect(createUserCanView()(COMMENT)).rejects.toThrow();
    // A failure is not remembered beyond the call: the next check asks again.
    statuses = {};
    expect(await createUserCanView()(COMMENT)).toBe(true);
  });

  it('asks once per source within a call, whatever the order', async () => {
    const canView = createUserCanView();
    await Promise.all([canView(COMMENT), canView(PAGE), canView(COMMENT), canView(OTHER_COMMENT), canView(PAGE)]);
    expect([...requests].sort()).toEqual([commentPath('10', '20'), commentPath('10', '21'), '/wiki/api/v2/pages/1'].sort());
  });

  it('keeps per-page checks for Confluence and refuses unknown sources', async () => {
    statuses['/wiki/api/v2/pages/1'] = 404;
    const canView = createUserCanView();
    expect(await canView(PAGE)).toBe(false);
    expect(await canView('ari:cloud:jira:c1:issue/10')).toBe(false);
  });
});
