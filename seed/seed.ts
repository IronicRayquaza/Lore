// T10 seed generator (Member B): builds the demo Confluence space and Jira
// project from story.json. See seed/README.md for setup.
//
//   node seed/seed.ts --dry-run   show what would be created; contacts nothing
//   node seed/seed.ts             create it; stops if it already exists
//   node seed/seed.ts --reset     delete the earlier seed, then create it again
//
// Pages and comments can't be backdated through the API, so each one states its
// own date in the text. They are created in story order, one at a time.
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import expected from './expected.json' with { type: 'json' };
import story from './story.json' with { type: 'json' };

export type Relation = 'new' | 'supersedes' | 'refines' | 'reaffirms' | 'contradicts';

/** The right answer for one item, from expected.json. */
export interface Answer {
  subject: string;
  choice: string;
  /** Pattern that a correct choice contains, for example "week|thursday". */
  mention: string;
  relation: Relation;
  /** The earlier item this one relates to; not set for a new decision. */
  target?: string;
}

/** Answers by item id. null: the item only looks like a decision. */
export type Expected = Record<string, Answer | null>;

export interface StoryItem {
  id: string;
  type: 'page' | 'comment';
  /** Pages only. */
  title?: string;
  /** Comments only: the issue the comment goes on. */
  issue?: string;
  date: string;
  owner: string;
  text: string[];
  /** Pages only: issues linked from the page, which the Teamwork Graph picks up. */
  links?: string[];
  /** The ADR that still shows a superseded decision in the demo. */
  stale?: boolean;
  decision: Answer | null;
}

export interface Story {
  space: { key: string; name: string };
  project: { key: string; name: string };
  issues: { id: string; summary: string; description: string }[];
  items: StoryItem[];
}

export const EXPECTED = expected as Expected;

export const STORY: Story = {
  ...story,
  items: (story.items as Omit<StoryItem, 'decision'>[]).map((item) => ({
    ...item,
    decision: EXPECTED[item.id] ?? null,
  })),
};

/** Marks what this script made. --reset refuses to delete anything without it. */
export const MARKER = 'Demo data made by the Precedent seed script.';

export interface SeedConfig {
  /** For example https://my-site.atlassian.net */
  site: string;
  email: string;
  token: string;
}

export interface SeedOptions {
  reset?: boolean;
  fetch?: typeof fetch;
  log?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

/** What was created, so the eval can match ledger rows to story items. */
export interface SeedResult {
  site: string;
  cloudId: string;
  space: string;
  project: string;
  issues: Record<string, { id: string; key: string }>;
  items: Record<string, { type: 'page' | 'comment'; id: string; issueId?: string; url: string }>;
}

// ---- Content ----

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** "2026-09-14" as "14 September 2026". */
export function longDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const jiraDoc = (paragraphs: string[]) => ({
  type: 'doc',
  version: 1,
  content: paragraphs.map(paragraph),
});

export function commentBody(item: StoryItem) {
  return jiraDoc([...item.text, `${item.owner}, ${longDate(item.date)}`]);
}

/** Confluence storage format. Issue links become Jira smart links. */
export function pageBody(item: StoryItem, issueUrls: string[]): string {
  const links = issueUrls.map((url) => {
    const safe = escapeHtml(url);
    return `<li><p><a href="${safe}" data-card-appearance="inline">${safe}</a></p></li>`;
  });
  return [
    `<p>${escapeHtml(item.owner)}, ${longDate(item.date)}</p>`,
    ...item.text.map((t) => `<p>${escapeHtml(t)}</p>`),
    ...(links.length ? ['<h2>Related work</h2>', `<ul>${links.join('')}</ul>`] : []),
  ].join('');
}

// ---- Story checks ----

/** Problems that would break the demo or the eval; empty when the story is fine. */
export function checkStory(s: Story): string[] {
  const problems: string[] = [];
  const issues = new Set(s.issues.map((i) => i.id));
  const seen = new Map<string, StoryItem>();
  const titles = new Set<string>();
  if (issues.size !== s.issues.length) problems.push('two issues share an id');
  let last = '';
  for (const item of s.items) {
    const say = (text: string) => problems.push(`${item.id}: ${text}`);
    if (seen.has(item.id)) say('id used twice');
    if (item.date < last) say('out of date order');
    last = item.date;
    if (item.type === 'page') {
      if (!item.title) say('page has no title');
      else if (titles.has(item.title)) say('title used twice');
      else titles.add(item.title);
      for (const link of item.links ?? []) if (!issues.has(link)) say(`unknown issue ${link}`);
    } else if (!item.issue || !issues.has(item.issue)) {
      say(`unknown issue ${item.issue}`);
    }
    const d = item.decision;
    if (d && d.relation !== 'new') {
      const target = d.target ? seen.get(d.target) : undefined;
      if (!target?.decision) say('target must be an earlier decision');
      else if (target.decision.subject !== d.subject) say('target is on another subject');
    } else if (d?.target) {
      say('a new decision has no target');
    }
    seen.set(item.id, item);
  }
  return problems;
}

// ---- Atlassian REST ----

interface ReplyError extends Error {
  status: number;
}

function client(config: SeedConfig, options: SeedOptions) {
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  const auth = `Basic ${Buffer.from(`${config.email}:${config.token}`).toString('base64')}`;

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const reply = await doFetch(`${config.site}${path}`, {
        method,
        headers: {
          Authorization: auth,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      // Only rate limits are retried: after a 5xx a create may have worked.
      if (reply.status === 429 && attempt < 6) {
        await sleep((Number(reply.headers.get('Retry-After')) || 2 ** attempt) * 1000);
        continue;
      }
      const text = await reply.text();
      if (!reply.ok) {
        const error = new Error(`${method} ${path}: ${reply.status} ${text.slice(0, 400)}`);
        throw Object.assign(error, { status: reply.status }) as ReplyError;
      }
      return (text ? JSON.parse(text) : undefined) as T;
    }
  }

  /** GET that returns null when the thing doesn't exist. */
  async function find<T>(path: string): Promise<T | null> {
    try {
      return await call<T>('GET', path);
    } catch (error) {
      if ((error as ReplyError).status === 404) return null;
      throw error;
    }
  }

  return { call, find, sleep };
}

type Client = ReturnType<typeof client>;

const spacePath = (key: string) => `/wiki/rest/api/space/${key}`;
const projectPath = (key: string) => `/rest/api/3/project/${key}`;

async function removeEarlierSeed(api: Client, s: Story, options: SeedOptions): Promise<void> {
  const log = options.log ?? console.log;
  const space = await api.find<{ description?: { plain?: { value?: string } } }>(
    `${spacePath(s.space.key)}?expand=description.plain`,
  );
  const project = await api.find<{ description?: string }>(projectPath(s.project.key));
  const found = [
    { name: `Confluence space ${s.space.key}`, exists: space, text: space?.description?.plain?.value },
    { name: `Jira project ${s.project.key}`, exists: project, text: project?.description },
  ].filter((f) => f.exists);
  if (found.length === 0) return;

  // Check everything before deleting anything.
  for (const f of found) {
    if (!f.text?.includes(MARKER)) {
      throw new Error(`${f.name} exists but wasn't made by this script. Nothing was changed.`);
    }
  }
  if (!options.reset) {
    throw new Error(
      `${found.map((f) => f.name).join(' and ')} already there. Run again with --reset to delete and rebuild.`,
    );
  }
  if (space) {
    log(`Deleting Confluence space ${s.space.key}`);
    await api.call('DELETE', spacePath(s.space.key));
    for (let i = 0; await api.find(spacePath(s.space.key)); i++) {
      if (i >= 60) throw new Error('Confluence is still deleting the old space. Try again soon.');
      await api.sleep(2000);
    }
  }
  if (project) {
    log(`Deleting Jira project ${s.project.key}`);
    // Skips the recycle bin: a binned project would keep its key in use.
    await api.call('DELETE', `${projectPath(s.project.key)}?enableUndo=false`);
  }
}

export async function seed(
  config: SeedConfig,
  s: Story = STORY,
  options: SeedOptions = {},
): Promise<SeedResult> {
  const problems = checkStory(s);
  if (problems.length) throw new Error(`story.json has problems:\n${problems.join('\n')}`);
  const log = options.log ?? console.log;
  const api = client(config, options);

  const me = await api.call<{ accountId: string }>('GET', '/rest/api/3/myself');
  const { cloudId } = await api.call<{ cloudId: string }>('GET', '/_edge/tenant_info');
  await removeEarlierSeed(api, s, options);

  log(`Creating Jira project ${s.project.key}`);
  await api.call('POST', '/rest/api/3/project', {
    key: s.project.key,
    name: s.project.name,
    description: MARKER,
    projectTypeKey: 'software',
    projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-agility-kanban',
    leadAccountId: me.accountId,
  });
  const { issueTypes } = await api.call<{
    issueTypes: { id: string; name: string; subtask: boolean }[];
  }>('GET', projectPath(s.project.key));
  const type = issueTypes.find((t) => t.name === 'Task') ?? issueTypes.find((t) => !t.subtask);
  if (!type) throw new Error('The new Jira project has no issue type to use.');

  log(`Creating Confluence space ${s.space.key}`);
  const space = await api.call<{ id: number | string }>('POST', '/wiki/rest/api/space', {
    key: s.space.key,
    name: s.space.name,
    description: { plain: { value: MARKER, representation: 'plain' } },
  });

  const result: SeedResult = {
    site: config.site,
    cloudId,
    space: s.space.key,
    project: s.project.key,
    issues: {},
    items: {},
  };

  // Issues first, so pages can link to them. They contain no decisions.
  for (const issue of s.issues) {
    const made = await api.call<{ id: string; key: string }>('POST', '/rest/api/3/issue', {
      fields: {
        project: { key: s.project.key },
        issuetype: { id: type.id },
        summary: issue.summary,
        description: jiraDoc([issue.description]),
      },
    });
    result.issues[issue.id] = { id: made.id, key: made.key };
  }
  log(`Created ${s.issues.length} issues`);

  for (const item of s.items) {
    if (item.type === 'page') {
      const urls = (item.links ?? []).map((l) => `${config.site}/browse/${result.issues[l].key}`);
      const made = await api.call<{ id: string; _links: { webui: string } }>(
        'POST',
        '/wiki/api/v2/pages',
        {
          spaceId: String(space.id),
          status: 'current',
          title: item.title,
          body: { representation: 'storage', value: pageBody(item, urls) },
        },
      );
      const url = `${config.site}/wiki${made._links.webui}`;
      result.items[item.id] = { type: 'page', id: made.id, url };
    } else {
      const issue = result.issues[item.issue!];
      const made = await api.call<{ id: string }>(
        'POST',
        `/rest/api/3/issue/${issue.key}/comment`,
        { body: commentBody(item) },
      );
      const url = `${config.site}/browse/${issue.key}?focusedCommentId=${made.id}`;
      result.items[item.id] = { type: 'comment', id: made.id, issueId: issue.id, url };
    }
    log(`${item.date}  ${item.type.padEnd(7)}  ${item.id}`);
  }
  return result;
}

// ---- Command line ----

export function readConfig(env: Record<string, string | undefined>): SeedConfig {
  const { SEED_SITE, SEED_EMAIL, SEED_API_TOKEN } = env;
  if (!SEED_SITE || !SEED_EMAIL || !SEED_API_TOKEN) {
    throw new Error('Set SEED_SITE, SEED_EMAIL and SEED_API_TOKEN in .env.seed (see seed/README.md).');
  }
  const url = new URL(SEED_SITE.includes('://') ? SEED_SITE : `https://${SEED_SITE}`);
  // The token goes to this address, so accept only Atlassian cloud over https.
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.atlassian.net')) {
    throw new Error('SEED_SITE must look like https://my-site.atlassian.net');
  }
  return { site: url.origin, email: SEED_EMAIL, token: SEED_API_TOKEN };
}

function printPlan(s: Story): void {
  console.log(`Confluence space ${s.space.key}, Jira project ${s.project.key}, ${s.issues.length} issues`);
  for (const item of s.items) {
    const d = item.decision;
    const label = d ? `${d.relation}: ${d.subject} = ${d.choice}` : 'not a decision';
    console.log(`${item.date}  ${item.type.padEnd(7)}  ${item.id.padEnd(22)}  ${label}`);
  }
  console.log(`${s.items.filter((i) => i.decision).length} decisions in ${s.items.length} items`);
}

async function main(args: string[]): Promise<void> {
  const unknown = args.filter((a) => a !== '--dry-run' && a !== '--reset');
  if (unknown.length) throw new Error(`Unknown option ${unknown.join(' ')}`);
  if (args.includes('--dry-run')) {
    const problems = checkStory(STORY);
    if (problems.length) throw new Error(problems.join('\n'));
    printPlan(STORY);
    return;
  }
  try {
    process.loadEnvFile('.env.seed');
  } catch {
    // No file: the variables may already be set.
  }
  const config = readConfig(process.env);
  console.log(`Seeding ${config.site}`);
  const result = await seed(config, STORY, { reset: args.includes('--reset') });
  const out = new URL(`./out/${new URL(config.site).hostname}.json`, import.meta.url);
  mkdirSync(new URL('./out/', import.meta.url), { recursive: true });
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`Done. ${config.site}/wiki/spaces/${result.space} and ${config.site}/browse/${result.project}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
