// S06 demo loader (Member B): builds the Lumen Market demo from inside the app,
// so nobody needs a local script. It makes the same content as seed/seed.ts.
//
// Everything is created as the person who pressed the button, so they need
// permission to create Jira projects and Confluence spaces. A Forge function
// stops after 25 seconds, so the page calls loadDemo() until it is done; what
// was made is saved after every step, so a stopped run carries on.
import api, { permissions, route } from '@forge/api';
import { kvs } from '@forge/kvs';
import type Resolver from '@forge/resolver';
import {
  isDemoText,
  commentBody,
  issueRequest,
  pageRequest,
  pickIssueType,
  projectRequest,
  spaceRequest,
  type IssueType,
  type ItemText,
} from '../../seed/content';
import storyJson from '../../seed/story.json';
import { SAMPLE } from '../agent/actions';
import { settingsFromEnv } from '../extract/budget';
import { jiraCommentAri, pageAri } from '../ingest/aris';
import type { IngestJob } from '../ingest/events';
import { enqueue } from '../ingest/handlers';
import type { DemoProblem, DemoStatus } from './map-types';

/** What loading needs on top of the app's other permissions (manifest.yml). */
export const DEMO_SCOPES = [
  'read:project:jira',
  'write:project:jira',
  'write:jira-work',
  'write:confluence-space',
  'write:page:confluence',
];

export interface DemoStory {
  space: { key: string; name: string };
  project: { key: string; name: string };
  issues: { id: string; summary: string; description: string }[];
  items: (ItemText & { id: string; type: string; title?: string; issue?: string; links?: string[] })[];
}

const STATE_KEY = 'demo:state';
/** Stop starting new requests after this long; the function limit is 25 s. */
const STEP_MS = 12_000;
/** Another call is working until then. Longer than a function can run. */
const BUSY_MS = 30_000;
const BUSY_WAIT_SECONDS = 5;

export interface DemoState {
  spaceId?: string;
  issueTypeId?: string;
  /** Story issue id to the real issue. */
  issues: Record<string, { id: string; key: string }>;
  /** How many story items exist; they are made in story order. */
  items: number;
  jobs: IngestJob[];
  busyUntil: number;
  /** Set when everything was made and queued for reading. */
  loadedAt?: number;
}

/** A refused request. `retryAfter` is set for rate limits. */
export class ReplyError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfter = 0,
  ) {
    super(message);
  }
}

/**
 * A project or space key that is already held, by something that isn't ours
 * or by an item in the trash. Lookups don't see trashed items, but Jira and
 * Confluence still refuse their keys until the trash is emptied.
 */
export class KeyHeldError extends ReplyError {
  constructor(message: string) {
    super(message, 409);
  }
}

/** Turns "key already in use" refusals into KeyHeldError; other errors pass through. */
async function claimKey<T>(what: string, make: () => Promise<T>): Promise<T> {
  try {
    return await make();
  } catch (error) {
    if (error instanceof ReplyError && error.status === 400 && /exist|in use|taken/i.test(error.message)) {
      throw new KeyHeldError(`${what}: ${error.message}`);
    }
    throw error;
  }
}

/** The product calls the loader makes; injectable for tests. */
export interface DemoClient {
  /** null when it doesn't exist, or this person can't see it. */
  project(key: string): Promise<{ description?: string; issueTypes: IssueType[] } | null>;
  space(key: string): Promise<{ id: string; description?: string } | null>;
  createProject(body: object): Promise<void>;
  createSpace(body: object): Promise<{ id: string }>;
  createIssue(body: object): Promise<{ id: string; key: string }>;
  createComment(issueId: string, body: object): Promise<{ id: string }>;
  createPage(body: object): Promise<{ id: string }>;
  pageByTitle(spaceId: string, title: string): Promise<{ id: string } | null>;
}

interface Reply {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

async function read<T>(what: string, reply: Reply): Promise<T> {
  const text = await reply.text();
  if (reply.ok) return (text ? JSON.parse(text) : undefined) as T;
  const retryAfter = reply.status === 429 ? Number(reply.headers.get('Retry-After')) || 10 : 0;
  throw new ReplyError(`${what}: HTTP ${reply.status} ${text.slice(0, 300)}`, reply.status, retryAfter);
}

const post = (body: object) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify(body),
});

const userClient: DemoClient = {
  async project(key) {
    const reply = await api.asUser().requestJira(route`/rest/api/3/project/${key}`);
    return reply.status === 404 ? null : read('find project', reply);
  },
  async space(key) {
    const reply = await api
      .asUser()
      .requestConfluence(route`/wiki/api/v2/spaces?keys=${key}&description-format=plain&limit=1`);
    const { results } = await read<{
      results: { id: string; description?: { plain?: { value?: string } } }[];
    }>('find space', reply);
    return results[0] ? { id: results[0].id, description: results[0].description?.plain?.value } : null;
  },
  async createProject(body) {
    await read('create project', await api.asUser().requestJira(route`/rest/api/3/project`, post(body)));
  },
  async createSpace(body) {
    const reply = await api.asUser().requestConfluence(route`/wiki/rest/api/space`, post(body));
    return { id: String((await read<{ id: number | string }>('create space', reply)).id) };
  },
  async createIssue(body) {
    return read('create issue', await api.asUser().requestJira(route`/rest/api/3/issue`, post(body)));
  },
  async createComment(issueId, body) {
    const reply = await api.asUser().requestJira(route`/rest/api/3/issue/${issueId}/comment`, post(body));
    return read('create comment', reply);
  },
  async createPage(body) {
    return read('create page', await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, post(body)));
  },
  async pageByTitle(spaceId, title) {
    const reply = await api
      .asUser()
      .requestConfluence(route`/wiki/api/v2/pages?space-id=${spaceId}&title=${title}&limit=1`);
    return (await read<{ results: { id: string }[] }>('find page', reply)).results[0] ?? null;
  },
};

export interface DemoDeps {
  client: DemoClient;
  load: () => Promise<DemoState | undefined>;
  save: (state: DemoState) => Promise<void>;
  enqueue: (jobs: IngestJob[]) => Promise<void>;
  now: () => number;
  story: DemoStory;
  /** False until an admin has approved the permissions loading needs. */
  allowed: () => boolean;
  /** False while the LLM is off: content loads, but no decisions are found. */
  reads: () => boolean;
}

function mayLoad(): boolean {
  if (SAMPLE) return false;
  try {
    return permissions.hasPermission({ scopes: DEMO_SCOPES }).granted;
  } catch (error) {
    console.error('demo: permissions unknown', error);
    return false;
  }
}

const liveDeps: DemoDeps = {
  client: userClient,
  load: () => kvs.get<DemoState>(STATE_KEY),
  save: (state) => kvs.set(STATE_KEY, state),
  enqueue,
  now: Date.now,
  story: storyJson,
  allowed: mayLoad,
  reads: () => settingsFromEnv().enabled,
};

/** Project, space, issues, then pages and comments. */
const totalOf = (story: DemoStory) => 2 + story.issues.length + story.items.length;

function statusOf(state: DemoState | undefined, deps: DemoDeps, more: Partial<DemoStatus> = {}): DemoStatus {
  const { story } = deps;
  const done = state
    ? Number(!!state.issueTypeId) + Number(!!state.spaceId) + Object.keys(state.issues).length + state.items
    : 0;
  return {
    phase: state?.loadedAt ? 'loaded' : !deps.allowed() ? 'unavailable' : state ? 'started' : 'ready',
    done,
    total: totalOf(story),
    loadedAt: state?.loadedAt ?? null,
    reads: deps.reads(),
    waitSeconds: 0,
    problem: null,
    ...more,
  };
}

export async function getDemoStatus(deps: DemoDeps = liveDeps): Promise<DemoStatus> {
  return statusOf(await deps.load(), deps);
}

const PROBLEMS: Partial<Record<number, DemoProblem>> = { 401: 'forbidden', 403: 'forbidden', 409: 'exists' };

/** What the page shows for a refused request; anything else is thrown on. */
function stopped(error: unknown, state: DemoState | undefined, deps: DemoDeps): DemoStatus {
  console.error('demo: stopped', error instanceof Error ? error.message : error);
  if (!(error instanceof ReplyError)) throw error;
  if (error.retryAfter) return statusOf(state, deps, { waitSeconds: error.retryAfter });
  const problem = PROBLEMS[error.status];
  if (!problem) throw error;
  return statusOf(state, deps, { problem });
}

/** Does as much as fits in one call. The page calls again until the phase is "loaded". */
export async function loadDemo(
  who: { cloudId: string; accountId: string; siteUrl: string },
  deps: DemoDeps = liveDeps,
): Promise<DemoStatus> {
  const saved = await deps.load();
  if (saved?.loadedAt || !deps.allowed()) return statusOf(saved, deps);
  if (saved && saved.busyUntil > deps.now()) return statusOf(saved, deps, { waitSeconds: BUSY_WAIT_SECONDS });

  const { client, story } = deps;
  if (!saved) {
    // Never add to a project or space somebody already has.
    let found;
    try {
      found = await Promise.all([client.project(story.project.key), client.space(story.space.key)]);
    } catch (error) {
      return stopped(error, undefined, deps);
    }
    const [project, space] = found;
    if (project || space) return statusOf(undefined, deps, { problem: 'exists' });
  }

  const state: DemoState = saved ?? { issues: {}, items: 0, jobs: [], busyUntil: 0 };
  state.busyUntil = deps.now() + BUSY_MS;
  await deps.save(state);
  try {
    await work(state, who, deps);
    return statusOf(state, deps);
  } catch (error) {
    return stopped(error, state, deps);
  } finally {
    state.busyUntil = 0;
    await deps.save(state);
  }
}

async function work(
  state: DemoState,
  who: { cloudId: string; accountId: string; siteUrl: string },
  deps: DemoDeps,
): Promise<void> {
  const { client, story, save } = deps;
  const stopAt = deps.now() + STEP_MS;

  // A step can work without its result being saved, so look before making it
  // again. Only things with our marker count as ours.
  if (!state.issueTypeId) {
    let project = await client.project(story.project.key);
    if (project && !isDemoText(project.description)) throw new KeyHeldError('demo: the project key is taken');
    if (!project) {
      await claimKey('create project', () => client.createProject(projectRequest(story.project, who.accountId)));
      project = await client.project(story.project.key);
    }
    const type = pickIssueType(project?.issueTypes ?? []);
    if (!type) throw new Error('demo: the new project has no issue type to use');
    state.issueTypeId = type.id;
    await save(state);
  }
  if (!state.spaceId) {
    if (deps.now() >= stopAt) return;
    const space = await client.space(story.space.key);
    if (space && !isDemoText(space.description)) throw new KeyHeldError('demo: the space key is taken');
    state.spaceId = (space ?? (await claimKey('create space', () => client.createSpace(spaceRequest(story.space))))).id;
    await save(state);
  }

  // Issues first, so pages can link to them.
  for (const issue of story.issues) {
    if (state.issues[issue.id]) continue;
    if (deps.now() >= stopAt) return;
    const { id, key } = await client.createIssue(issueRequest(story.project.key, state.issueTypeId, issue));
    state.issues[issue.id] = { id, key };
    await save(state);
  }

  for (const item of story.items.slice(state.items)) {
    if (deps.now() >= stopAt) return;
    if (item.type === 'page') {
      const urls = (item.links ?? []).map((l) => `${who.siteUrl}/browse/${state.issues[l]!.key}`);
      const page = await createPage(client, state.spaceId, item.title ?? '', pageRequest(state.spaceId, item, urls));
      state.jobs.push({ sourceAri: pageAri(who.cloudId, page.id), version: 1 });
    } else {
      const issueId = state.issues[item.issue!]!.id;
      const comment = await client.createComment(issueId, { body: commentBody(item) });
      state.jobs.push({ sourceAri: jiraCommentAri(who.cloudId, issueId, comment.id), version: null });
    }
    state.items += 1;
    await save(state);
  }

  // The app ignores Jira comments it made itself, so they are queued here.
  // Pages may already be read; a source is never read twice.
  await deps.enqueue(state.jobs);
  state.loadedAt = deps.now();
}

async function createPage(client: DemoClient, spaceId: string, title: string, body: object): Promise<{ id: string }> {
  try {
    return await client.createPage(body);
  } catch (error) {
    // Titles are unique in a space: 400 can mean an earlier call made this page.
    const made = error instanceof ReplyError && error.status === 400 ? await client.pageByTitle(spaceId, title) : null;
    if (!made) throw error;
    return made;
  }
}

interface LoadContext {
  cloudId?: string;
  accountId?: string;
  siteUrl?: string;
}

export function defineDemo(resolver: Resolver): void {
  resolver.define('getDemoStatus', () => getDemoStatus());
  resolver.define('loadDemo', ({ context }) => {
    const { cloudId, accountId, siteUrl } = context as LoadContext;
    if (!cloudId || !accountId || !siteUrl) throw new Error('demo: no site or person in the Forge context');
    return loadDemo({ cloudId, accountId, siteUrl });
  });
}
