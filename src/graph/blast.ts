// M5 blast radius (Member A, T19): what may be wrong because a decision was
// superseded. Read from the Teamwork Graph at request time, as the signed-in
// user (the graph filters by their permissions; asUser only, so this must run
// in a user's request, never in a queue or trigger). Only linked issues can be
// reused, after a fresh permission check for each issue.
//
// For each source of the superseded decision:
//   Confluence page -> linked Jira work items (persisted Cypher query, key in
//                      the Forge variable TWG_PAGE_ISSUES_QUERY_KEY), page
//                      owners and contributors (curated), owners' teams (2 hops)
//   Jira comment    -> the issue it was made in (from the ledger, no graph call)
// Each lookup fails on its own: one broken query never empties the rest.
// Transient graph errors are retried briefly first (see RETRY_WAITS_MS). A
// lookup that still fails marks the result incomplete, so the page can say
// "Couldn't check linked work right now" instead of "No linked work found".
//
// Outages of the graph last minutes, longer than any retry, so a successful
// linked-issues lookup is also saved (KVS, a week), and if that lookup later
// fails with a temporary error it falls back to the saved result, with
// cachedAt saying when that was. The result stays incomplete: nothing was
// checked just now. Saved results are shared across viewers, so each saved
// Jira work item is shown only if this viewer can open it (Jira, not the
// graph, answers that). Never after a denial or any other non-temporary
// error. Page people and teams are never saved: nothing outside the graph can
// recheck them for another viewer (Astra re-audit, 17 Dec, §05).
import { createHash } from 'node:crypto';
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { AtRiskItem, Timestamp, type Decision } from '../../packages/schema';
import { parseSourceAri } from '../ingest/aris';

const MAX_ITEMS = 25;
const MAX_TEAMS_FOR = 3;
// How many of each lookup are listed. Each query asks for one more: only an
// extra row proves the list was cut, and then the result is marked
// incomplete (Astra re-audit R09). Exactly this many is complete.
// The persisted query allows first: 25 at most, so 24 are listed.
const WORK_ITEMS_FIRST = 24;
const PEOPLE_FIRST = 10;
const TEAMS_FIRST = 10;

export type GraphRequest = (query: string, variables: Record<string, unknown>) => Promise<unknown>;

/** Runs a Teamwork Graph query as the current user; throws on GraphQL errors. */
export const graphAsUser: GraphRequest = async (query, variables) => {
  const response = await api.asUser().requestTeamworkGraph(query, variables);
  const body = (await response.json()) as { data?: unknown; errors?: Array<{ message?: string }> };
  if (!response.ok || body.errors?.length) {
    throw new Error(`teamwork graph: ${body.errors?.map((e) => e.message).join('; ') || `HTTP ${response.status}`}`);
  }
  return body.data;
};

export const PAGE_WORK_ITEMS_CYPHER =
  'MATCH (page:ConfluencePage {ari: $id})-[:content_entity_links_entity]->(item:JiraWorkItem) RETURN item';

const PAGE_WORK_ITEMS = `query precedent_pageWorkItems($queryKey: String!, $queryParams: CypherRequestParams) {
  customQuery(queryKey: $queryKey, queryParams: $queryParams, first: ${WORK_ITEMS_FIRST + 1}) {
    edges { node { columns { key value { __typename
      ... on CypherQueryResultNode { id data { __typename ... on JiraWorkItem { id key summary webUrl } } }
    } } } }
  }
}`;

const PAGE_PEOPLE = `query precedent_pagePeople($id: ID!) {
  owners: confluencePageOwners(id: $id, first: ${PEOPLE_FIRST + 1}) { edges { node { __typename ... on AtlassianUser { id name } } } }
  contributors: confluencePageContributors(id: $id, first: ${PEOPLE_FIRST + 1}) { edges { node { __typename ... on AtlassianUser { id name } } } }
}`;

const USER_TEAMS = `query precedent_userTeams($userId: ID!) {
  atlassianUserInTeams(userId: $userId, first: ${TEAMS_FIRST + 1}) { edges { node { __typename ... on AtlassianTeam { id displayName profileUrl } } } }
}`;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const nodes = (connection: unknown) => arr(obj(connection)['edges']).map((e) => obj(obj(e)['node']));

/** Pulls JiraWorkItems out of a customQuery result. Exported for tests. */
export function workItemsFrom(data: unknown): AtRiskItem[] {
  const items: AtRiskItem[] = [];
  for (const row of nodes(obj(data)['customQuery'])) {
    for (const column of arr(row['columns'])) {
      const item = obj(obj(obj(column)['value'])['data']);
      const ari = str(item['id']);
      if (!ari?.startsWith('ari:cloud:')) continue;
      const key = str(item['key']);
      items.push({
        ari,
        kind: 'jira-issue',
        title: [key, str(item['summary'])].filter(Boolean).join(' ') || ari,
        url: str(item['webUrl']),
        relation: 'linked issue',
        hops: 1,
      });
    }
  }
  return items;
}

function people(connection: unknown, relation: string): AtRiskItem[] {
  return nodes(connection).flatMap((n) => {
    const ari = str(n['id']);
    return ari?.startsWith('ari:cloud:')
      ? [{ ari, kind: 'user' as const, title: str(n['name']) ?? 'Unknown person', url: null, relation, hops: 1 as const }]
      : [];
  });
}

function teams(data: unknown): AtRiskItem[] {
  return nodes(obj(data)['atlassianUserInTeams']).flatMap((n) => {
    const ari = str(n['id']);
    return ari?.startsWith('ari:cloud:')
      ? [{ ari, kind: 'team' as const, title: str(n['displayName']) ?? 'Team', url: str(n['profileUrl']), relation: "owner's team", hops: 2 as const }]
      : [];
  });
}

/** A lookup's last good result. */
export interface GraphCacheEntry {
  at: string;
  items: AtRiskItem[];
}

export interface GraphCache {
  get(key: string): Promise<GraphCacheEntry | undefined>;
  set(key: string, entry: GraphCacheEntry): Promise<void>;
}

/** Saved results older than this are not shown. */
const CACHE_DAYS = 7;
/** How long an answer waits for its save before going without it. */
const SAVE_WAIT_MS = 1000;
/** Clock drift allowed on a saved timestamp. */
const FUTURE_SLACK_MS = 5 * 60_000;

export const kvsGraphCache: GraphCache = {
  get: async (key) => (await kvs.get<GraphCacheEntry>(key)) ?? undefined,
  set: (key, entry) => kvs.set(key, entry, { ttl: { value: CACHE_DAYS, unit: 'DAYS' } }),
};

/** KVS keys can't hold the '/' in an ARI, so the ARI is hashed. */
const cacheKey = (lookup: 'issues', ari: string) =>
  `twg:${lookup}:${createHash('sha256').update(ari).digest('hex')}`;

const ISSUE_ARI = /^ari:cloud:jira:[^:]+:issue\/(\d+)$/;

/** A saved entry fit to use at `nowMs`: a real, recent, non-future time and only Jira work items. */
function usableEntry(entry: unknown, nowMs: number): GraphCacheEntry | null {
  const e = obj(entry);
  const at = str(e['at']);
  if (!at || !Timestamp.safeParse(at).success) return null;
  const taken = Date.parse(at);
  if (!Number.isFinite(taken) || taken > nowMs + FUTURE_SLACK_MS || nowMs - taken > CACHE_DAYS * 86_400_000) return null;
  const items = AtRiskItem.array().safeParse(e['items']);
  if (!items.success || items.data.some((i) => i.kind !== 'jira-issue' || !ISSUE_ARI.test(i.ari))) return null;
  return { at, items: items.data };
}

/** Can the signed-in user open this Jira work item? Asks Jira, which works when the graph is down. */
export async function canOpenIssueAsUser(ari: string): Promise<boolean> {
  const id = ISSUE_ARI.exec(ari)?.[1];
  if (!id) return false;
  const response = await api.asUser().requestJira(route`/rest/api/3/issue/${id}?fields=summary`, {
    headers: { Accept: 'application/json' },
  });
  if (response.ok) return true;
  if ([401, 403, 404].includes(response.status)) return false;
  throw new Error(`jira issue check: HTTP ${response.status}`);
}

export interface BlastDeps {
  graph?: GraphRequest;
  /** Persisted query key for PAGE_WORK_ITEMS_CYPHER; linked issues are skipped without it. */
  pageWorkItemsKey?: string;
  log?: (message: string, error: unknown) => void;
  /** Waits between retries; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Where each lookup's last good result is kept. */
  cache?: GraphCache;
  /** Viewer check for saved Jira work items. */
  canOpenIssue?: (ari: string) => Promise<boolean>;
  now?: () => Date;
}

// The graph sometimes answers "Permission checks are temporarily unavailable.
// Please retry after a short delay." (seen 14 Dec on a fresh site for ~25 min,
// and once on an older site for a minute). A second try often works, so each
// lookup retries transient errors with a short wait. The retries share one
// budget per call, so a long outage costs at most a few seconds of waiting
// (Forge resolvers time out at 25 s), then the lookup falls back to its last
// good result. Waits were 0.3 s and 0.9 s until 16 Dec; the outages seen that
// day lasted minutes, so they are a little longer now (worst case about 5 s).
const RETRY_WAITS_MS = [500, 2000];
const RETRY_BUDGET = 4;

/** True for graph errors worth retrying. Exported for tests. */
export function isTransientGraphError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /temporarily unavailable|retry after|rate limit|HTTP (429|5\d\d)\b/i.test(message);
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface BlastResult {
  items: AtRiskItem[];
  /**
   * True when the items may not be all the linked work: a lookup failed after
   * its retries, or linked Jira work or people weren't all looked at (see
   * limits). A cut list of owners' teams is named in limits but doesn't set
   * this: on the Map it would read as missed linked work. The Map only
   * gets this flag, so a skipped lookup must never read as "nothing linked"
   * (Astra re-audit R09).
   */
  incomplete: boolean;
  /** True if a lookup still failed after its retries (an outage, not a limit). */
  failed?: boolean;
  /**
   * What wasn't looked at by design, in plain words: no persisted query key,
   * a lookup that came back full, or more items than fit. The plan check
   * names each one, so no one reads the list as complete (Astra R09).
   */
  limits?: string[];
  /**
   * When the oldest saved result used in place of a failed lookup was taken;
   * null if everything shown was looked up just now.
   */
  cachedAt?: string | null;
}

export async function blastRadius(decision: Decision, deps: BlastDeps = {}): Promise<BlastResult> {
  const graph = deps.graph ?? graphAsUser;
  const key = deps.pageWorkItemsKey ?? process.env['TWG_PAGE_ISSUES_QUERY_KEY'];
  const log = deps.log ?? ((message, error) => console.warn(message, error));
  const sleep = deps.sleep ?? wait;
  const cache = deps.cache ?? kvsGraphCache;
  const canOpenIssue = deps.canOpenIssue ?? canOpenIssueAsUser;
  const now = deps.now ?? (() => new Date());
  let retriesLeft = RETRY_BUDGET;
  let failed = false;
  /** Lookups that came back full, so may have been cut (one line each). */
  const cut = new Set<string>();
  /**
   * Team lists cut short: named in limits, but not incomplete. A team is two
   * hops out (the page owner's team); a long team list must not read as
   * "Lore missed linked work" on the Map, which only gets the flag.
   */
  const teamCut = new Set<string>();
  const full = (connection: unknown, size: number) => arr(obj(connection)['edges']).length > size;
  let cachedAt: string | null = null;
  const saves: Promise<void>[] = [];
  const found: AtRiskItem[] = [];

  /** Runs a lookup with retries; on failure says whether the last error was temporary. */
  async function attempt<T>(what: string, run: () => Promise<T>): Promise<{ value: T } | { transient: boolean }> {
    for (let tries = 0; ; tries++) {
      try {
        return { value: await run() };
      } catch (error) {
        const transient = isTransientGraphError(error);
        if (tries < RETRY_WAITS_MS.length && retriesLeft > 0 && transient) {
          retriesLeft--;
          log(`blast radius: ${what} failed, retrying`, error);
          await sleep(RETRY_WAITS_MS[tries]!);
          continue;
        }
        log(`blast radius: ${what} failed`, error);
        failed = true;
        return { transient };
      }
    }
  }

  /** Saved linked issues for a lookup that failed for now; each rechecked for this viewer. */
  async function saved(storeKey: string): Promise<AtRiskItem[]> {
    let entry: GraphCacheEntry | null;
    try {
      entry = usableEntry(await cache.get(storeKey), now().getTime());
    } catch (error) {
      log('blast radius: reading the saved result failed', error);
      return [];
    }
    if (!entry) return [];
    const open = await Promise.all(entry.items.map((item) => canOpenIssue(item.ari).catch(() => false)));
    if (cachedAt === null || Date.parse(entry.at) < Date.parse(cachedAt)) cachedAt = entry.at;
    return entry.items.filter((_, i) => open[i]);
  }

  /** A lookup that is never saved or reused: empty if it fails. */
  async function live(what: string, run: () => Promise<AtRiskItem[]>): Promise<AtRiskItem[]> {
    const result = await attempt(what, run);
    return 'value' in result ? result.value : [];
  }

  /** The linked-issues lookup: saved when it works, reused only after a temporary failure. */
  async function savedLookup(what: string, storeKey: string, run: () => Promise<AtRiskItem[]>): Promise<AtRiskItem[]> {
    const result = await attempt(what, run);
    if (!('value' in result)) return result.transient ? saved(storeKey) : [];
    saves.push(
      cache
        .set(storeKey, { at: now().toISOString(), items: result.value.filter((i) => i.kind === 'jira-issue') })
        .catch((error: unknown) => log('blast radius: saving the result failed', error)),
    );
    return result.value;
  }

  const pages = new Set<string>();
  for (const source of decision.sources) {
    const ref = parseSourceAri(source.ari);
    if (ref?.kind === 'jira-comment') {
      found.push({
        ari: source.containerAri,
        kind: 'jira-issue',
        title: source.title ?? 'Jira work item',
        url: source.url.replace(/[?&]focusedCommentId=\d+/, '') || null,
        relation: 'where it was decided',
        hops: 1,
      });
      continue;
    }
    if (ref?.kind !== 'confluence-page' || pages.has(source.ari)) continue;
    pages.add(source.ari);

    if (key) {
      found.push(
        ...(await savedLookup('linked issues', cacheKey('issues', source.ari), async () => {
          const data = await graph(PAGE_WORK_ITEMS, { queryKey: key, queryParams: { id: source.ari } });
          if (full(obj(data)['customQuery'], WORK_ITEMS_FIRST)) {
            cut.add(`there may be more than ${WORK_ITEMS_FIRST} linked Jira work items`);
          }
          return workItemsFrom(data).slice(0, WORK_ITEMS_FIRST);
        })),
      );
    }
    const pagePeople = await live('page people', async () => {
      const data = obj(await graph(PAGE_PEOPLE, { id: source.ari }));
      if (full(data['owners'], PEOPLE_FIRST) || full(data['contributors'], PEOPLE_FIRST)) {
        cut.add('there may be more page owners or contributors than listed');
      }
      return [
        ...people(data['owners'], 'page owner').slice(0, PEOPLE_FIRST),
        ...people(data['contributors'], 'contributor').slice(0, PEOPLE_FIRST),
      ];
    });
    found.push(...pagePeople);
    const owners = pagePeople.filter((p) => p.relation === 'page owner');
    if (owners.length > MAX_TEAMS_FOR) teamCut.add(`teams are checked for the first ${MAX_TEAMS_FOR} page owners only`);
    for (const owner of owners.slice(0, MAX_TEAMS_FOR)) {
      found.push(
        ...(await live('owner teams', async () => {
          const data = await graph(USER_TEAMS, { userId: owner.ari });
          if (full(obj(data)['atlassianUserInTeams'], TEAMS_FIRST)) teamCut.add('a page owner may be in more teams than listed');
          return teams(data).slice(0, TEAMS_FIRST);
        })),
      );
    }
  }
  // Saving is a bonus: wait briefly so it usually lands, never hold the answer for it.
  if (saves.length) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(saves), new Promise<void>((resolve) => (timer = setTimeout(resolve, SAVE_WAIT_MS)))]);
    clearTimeout(timer);
  }

  const seen = new Set<string>();
  const unique = found.filter((i) => !seen.has(i.ari) && seen.add(i.ari));
  // Work items come first, then people, then teams, so the overall cut drops
  // teams before anything else. A cut that drops only teams is a team cut.
  const dropped = unique.slice(MAX_ITEMS);
  if (dropped.length && dropped.every((i) => i.relation === "owner's team")) {
    teamCut.add(`only the first ${MAX_ITEMS} linked items are listed; the rest are owners' teams`);
  }
  const limits: string[] = [];
  const hasPage = decision.sources.some((s) => parseSourceAri(s.ari)?.kind === 'confluence-page');
  if (hasPage && !key) limits.push('linked Jira work items are not checked on this site');
  limits.push(...cut);
  if (dropped.length && !dropped.every((i) => i.relation === "owner's team")) {
    limits.push(`only the first ${MAX_ITEMS} linked items are listed`);
  }
  // Anything not looked at makes the result incomplete too: the Map gets only
  // this flag, and must never say "no linked work" for a lookup it skipped.
  // A cut team list is named but doesn't count (see teamCut).
  const incomplete = failed || limits.length > 0;
  limits.push(...teamCut);
  return { items: unique.slice(0, MAX_ITEMS), incomplete, failed, cachedAt, ...(limits.length ? { limits } : {}) };
}
