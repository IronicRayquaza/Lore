// M5 blast radius (Member A, T19): what may be wrong because a decision was
// superseded. Read from the Teamwork Graph at request time, as the signed-in
// user (the graph filters by their permissions; asUser only, so this must run
// in a user's request, never in a queue or trigger). Not cached: results
// differ per viewer.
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
import api from '@forge/api';
import type { AtRiskItem, Decision } from '../../packages/schema';
import { parseSourceAri } from '../ingest/aris';

const MAX_ITEMS = 25;
const MAX_TEAMS_FOR = 3;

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
  customQuery(queryKey: $queryKey, queryParams: $queryParams, first: 25) {
    edges { node { columns { key value { __typename
      ... on CypherQueryResultNode { id data { __typename ... on JiraWorkItem { id key summary webUrl } } }
    } } } }
  }
}`;

const PAGE_PEOPLE = `query precedent_pagePeople($id: ID!) {
  owners: confluencePageOwners(id: $id, first: 10) { edges { node { __typename ... on AtlassianUser { id name } } } }
  contributors: confluencePageContributors(id: $id, first: 10) { edges { node { __typename ... on AtlassianUser { id name } } } }
}`;

const USER_TEAMS = `query precedent_userTeams($userId: ID!) {
  atlassianUserInTeams(userId: $userId, first: 5) { edges { node { __typename ... on AtlassianTeam { id displayName profileUrl } } } }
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

export interface BlastDeps {
  graph?: GraphRequest;
  /** Persisted query key for PAGE_WORK_ITEMS_CYPHER; linked issues are skipped without it. */
  pageWorkItemsKey?: string;
  log?: (message: string, error: unknown) => void;
  /** Waits between retries; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
}

// The graph sometimes answers "Permission checks are temporarily unavailable.
// Please retry after a short delay." (seen 14 Dec on a fresh site for ~25 min,
// and once on an older site for a minute). A second try often works, so each
// lookup retries transient errors with a short wait. The retries share one
// budget per call, so a long outage costs at most a few seconds of waiting
// (Forge resolvers time out at 25 s), then the lookup is skipped as before.
const RETRY_WAITS_MS = [300, 900];
const RETRY_BUDGET = 4;

/** True for graph errors worth retrying. Exported for tests. */
export function isTransientGraphError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /temporarily unavailable|retry after|rate limit|HTTP (429|5\d\d)\b/i.test(message);
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface BlastResult {
  items: AtRiskItem[];
  /** True if a lookup still failed after its retries: items may be missing some. */
  incomplete: boolean;
  /**
   * What wasn't looked at by design, in plain words: no persisted query key,
   * or more items than fit. Not a failure, so not `incomplete`; the plan check
   * says it so no one reads the list as complete (Astra R09).
   */
  limits?: string[];
}

export async function blastRadius(decision: Decision, deps: BlastDeps = {}): Promise<BlastResult> {
  const graph = deps.graph ?? graphAsUser;
  const key = deps.pageWorkItemsKey ?? process.env['TWG_PAGE_ISSUES_QUERY_KEY'];
  const log = deps.log ?? ((message, error) => console.warn(message, error));
  const sleep = deps.sleep ?? wait;
  let retriesLeft = RETRY_BUDGET;
  let incomplete = false;
  const found: AtRiskItem[] = [];

  async function attempt<T>(what: string, run: () => Promise<T>, fallback: T): Promise<T> {
    for (let tries = 0; ; tries++) {
      try {
        return await run();
      } catch (error) {
        if (tries < RETRY_WAITS_MS.length && retriesLeft > 0 && isTransientGraphError(error)) {
          retriesLeft--;
          log(`blast radius: ${what} failed, retrying`, error);
          await sleep(RETRY_WAITS_MS[tries]!);
          continue;
        }
        log(`blast radius: ${what} failed`, error);
        incomplete = true;
        return fallback;
      }
    }
  }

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
    if (ref?.kind !== 'confluence-page') continue;

    if (key) {
      const data = await attempt(
        'linked issues',
        () => graph(PAGE_WORK_ITEMS, { queryKey: key, queryParams: { id: source.ari } }),
        null,
      );
      found.push(...workItemsFrom(data));
    }
    const peopleData = obj(await attempt('page people', () => graph(PAGE_PEOPLE, { id: source.ari }), null));
    const owners = people(peopleData['owners'], 'page owner');
    found.push(...owners, ...people(peopleData['contributors'], 'contributor'));
    for (const owner of owners.slice(0, MAX_TEAMS_FOR)) {
      found.push(...teams(await attempt('owner teams', () => graph(USER_TEAMS, { userId: owner.ari }), null)));
    }
  }

  const seen = new Set<string>();
  const unique = found.filter((i) => !seen.has(i.ari) && seen.add(i.ari));
  const limits: string[] = [];
  const hasPage = decision.sources.some((s) => parseSourceAri(s.ari)?.kind === 'confluence-page');
  if (hasPage && !key) limits.push('linked Jira work items are not checked on this site');
  if (unique.length > MAX_ITEMS) limits.push(`only the first ${MAX_ITEMS} linked items are listed`);
  return { items: unique.slice(0, MAX_ITEMS), incomplete, ...(limits.length ? { limits } : {}) };
}
