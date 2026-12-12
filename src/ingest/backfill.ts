// M1 backfill (Member A): walks one Confluence space and one Jira project,
// one page of results per hourly tick, with cursors in KVS. It only enqueues;
// the consumer decides whether a job is worth an LLM call.
//
// Configure with Forge variables BACKFILL_SPACE_KEY and BACKFILL_PROJECT_KEY.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { jiraCommentAri, pageAri } from './aris';
import type { IngestJob } from './events';

const STATE_KEY = 'backfill:state';
const CONFLUENCE_PAGE_SIZE = 50;
const JIRA_PAGE_SIZE = 25;

export interface BackfillState {
  confluence?: { spaceKey: string; spaceId?: string; cursor?: string; done: boolean };
  jira?: { projectKey: string; nextPageToken?: string; done: boolean };
}

export interface BackfillConfig {
  spaceKey?: string;
  projectKey?: string;
}

export function configFromEnv(env: Record<string, string | undefined> = process.env): BackfillConfig {
  const clean = (v: string | undefined) => (v && /^[A-Za-z0-9_~-]+$/.test(v.trim()) ? v.trim() : undefined);
  return { spaceKey: clean(env['BACKFILL_SPACE_KEY']), projectKey: clean(env['BACKFILL_PROJECT_KEY']) };
}

/** Product calls the backfill needs; injectable for tests. */
export interface BackfillClient {
  spaceId(spaceKey: string): Promise<string | null>;
  pages(spaceId: string, cursor?: string): Promise<{ pages: Array<{ id: string; version: number | null }>; cursor?: string }>;
  issues(projectKey: string, nextPageToken?: string): Promise<{ issueIds: string[]; nextPageToken?: string }>;
  commentIds(issueId: string): Promise<string[]>;
}

export interface StateStore {
  get(): Promise<BackfillState | undefined>;
  set(state: BackfillState): Promise<void>;
}

const kvsState: StateStore = {
  get: () => kvs.get<BackfillState>(STATE_KEY),
  set: (state) => kvs.set(STATE_KEY, state),
};

async function ok<T>(response: { ok: boolean; status: number; json(): Promise<unknown> }, what: string): Promise<T> {
  if (!response.ok) throw new Error(`${what}: HTTP ${response.status}`);
  return (await response.json()) as T;
}

export const forgeClient: BackfillClient = {
  async spaceId(spaceKey) {
    const body = await ok<{ results: Array<{ id: string }> }>(
      await api.asApp().requestConfluence(route`/wiki/api/v2/spaces?keys=${spaceKey}&limit=1`),
      'list spaces',
    );
    return body.results[0]?.id ?? null;
  },
  async pages(spaceId, cursor) {
    const request = cursor
      ? route`/wiki/api/v2/spaces/${spaceId}/pages?limit=${CONFLUENCE_PAGE_SIZE}&cursor=${cursor}`
      : route`/wiki/api/v2/spaces/${spaceId}/pages?limit=${CONFLUENCE_PAGE_SIZE}`;
    const body = await ok<{
      results: Array<{ id: string; version?: { number?: number } }>;
      _links?: { next?: string };
    }>(await api.asApp().requestConfluence(request), 'list pages');
    const next = body._links?.next ? new URL(body._links.next, 'https://x').searchParams.get('cursor') : null;
    return {
      pages: body.results.map((p) => ({ id: p.id, version: p.version?.number ?? null })),
      cursor: next ?? undefined,
    };
  },
  async issues(projectKey, nextPageToken) {
    const body = await ok<{ issues: Array<{ id: string }>; nextPageToken?: string }>(
      await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          jql: `project = "${projectKey}" ORDER BY created ASC`,
          fields: ['id'],
          maxResults: JIRA_PAGE_SIZE,
          ...(nextPageToken ? { nextPageToken } : {}),
        }),
      }),
      'search issues',
    );
    return { issueIds: body.issues.map((i) => i.id), nextPageToken: body.nextPageToken };
  },
  async commentIds(issueId) {
    const body = await ok<{ comments: Array<{ id: string }> }>(
      await api.asApp().requestJira(route`/rest/api/3/issue/${issueId}/comment?maxResults=100`),
      'list comments',
    );
    return body.comments.map((c) => c.id);
  },
};

/**
 * One tick: the next page of the space and the next page of the project.
 * Returns the jobs to enqueue. Changing a key in the config restarts that walk.
 */
export async function backfillTick(
  cloudId: string,
  config: BackfillConfig,
  client: BackfillClient = forgeClient,
  store: StateStore = kvsState,
): Promise<IngestJob[]> {
  const state: BackfillState = (await store.get()) ?? {};
  const jobs: IngestJob[] = [];

  if (config.spaceKey) {
    let c = state.confluence?.spaceKey === config.spaceKey ? state.confluence : undefined;
    c ??= { spaceKey: config.spaceKey, done: false };
    if (!c.done) {
      c.spaceId ??= (await client.spaceId(c.spaceKey)) ?? undefined;
      if (!c.spaceId) {
        console.warn('backfill: space not found', c.spaceKey);
        c.done = true;
      } else {
        const page = await client.pages(c.spaceId, c.cursor);
        jobs.push(...page.pages.map((p) => ({ sourceAri: pageAri(cloudId, p.id), version: p.version })));
        c.cursor = page.cursor;
        c.done = !page.cursor;
      }
    }
    state.confluence = c;
  }

  if (config.projectKey) {
    let j = state.jira?.projectKey === config.projectKey ? state.jira : undefined;
    j ??= { projectKey: config.projectKey, done: false };
    if (!j.done) {
      const page = await client.issues(j.projectKey, j.nextPageToken);
      for (const issueId of page.issueIds) {
        for (const commentId of await client.commentIds(issueId)) {
          jobs.push({ sourceAri: jiraCommentAri(cloudId, issueId, commentId), version: null });
        }
      }
      j.nextPageToken = page.nextPageToken;
      j.done = !page.nextPageToken;
    }
    state.jira = j;
  }

  await store.set(state);
  return jobs;
}
