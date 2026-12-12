// T11 mock ledger data (Member B): a small made-up ledger covering every state
// a surface has to render. Not seed data: the demo site is built by T10.
import type {
  AtRiskItem,
  Decision,
  DecisionStatus,
  Edge,
  EdgeType,
  Source,
  SourceKind,
  Subject,
} from '../../../packages/schema';

const BASE_URL = 'https://example.atlassian.net';

/** ARIs the mock knows, for use in surface tests and tunnel sessions. */
export const pageAri = (id: number) => `ari:cloud:confluence:mock-site:page/${id}`;
export const issueAri = (id: number) => `ari:cloud:jira:mock-site:issue/${id}`;
const userAri = (name: string) => `ari:cloud:identity::user/mock-${name}`;

export const MOCK_IDS = {
  postgresSessions: 'dec-session-postgres',
  redisSessions: 'dec-session-redis',
  restCalls: 'dec-rpc-rest',
  grpcCalls: 'dec-rpc-grpc',
  grpcDeadlines: 'dec-rpc-deadlines',
  rateLimit100: 'dec-rate-100',
  rateLimit600: 'dec-rate-600',
  logs30Days: 'dec-logs-30d',
  flagsInHouse: 'dec-flags-inhouse',
} as const;

export interface MockLedger {
  subjects: Subject[];
  decisions: Decision[];
  edges: Edge[];
  /** At-risk items by superseded decision id. */
  atRisk: Record<string, AtRiskItem[]>;
  /** Words that show a plan follows a decision; stands in for the LLM. */
  keywords: Record<string, string[]>;
}

const day = (date: string) => `${date}T09:00:00.000Z`;

function subject(id: string, canonicalName: string, aliases: string[], created: string): Subject {
  return { id, canonicalName, aliases: [canonicalName, ...aliases], createdAt: day(created) };
}

function page(id: number, title: string) {
  return {
    kind: 'confluence-page' as SourceKind,
    ari: pageAri(id),
    containerAri: pageAri(id),
    version: 3,
    url: `${BASE_URL}/wiki/spaces/ENG/pages/${id}`,
    title,
  };
}

function jiraComment(commentId: number, issueId: number, key: string, summary: string) {
  return {
    kind: 'jira-comment' as SourceKind,
    ari: `ari:cloud:jira:mock-site:issue-comment/${commentId}`,
    containerAri: issueAri(issueId),
    version: null,
    url: `${BASE_URL}/browse/${key}?focusedCommentId=${commentId}`,
    title: `${key} ${summary}`,
  };
}

function decision(d: {
  id: string;
  subjectId: string;
  choice: string;
  rationale: string;
  quote: string;
  owner: string | null;
  confidence: number;
  status?: DecisionStatus;
  from: string;
  to?: string;
  source: Omit<Source, 'id' | 'decisionId'>;
}): Decision {
  return {
    id: d.id,
    subjectId: d.subjectId,
    choice: d.choice,
    rationale: d.rationale,
    quote: d.quote,
    ownerAri: d.owner ? userAri(d.owner) : null,
    confidence: d.confidence,
    status: d.status ?? 'confirmed',
    validFrom: day(d.from),
    validTo: d.to ? day(d.to) : null,
    createdAt: day(d.from),
    sources: [{ id: `src-${d.id}`, decisionId: d.id, ...d.source }],
  };
}

function edge(fromId: string, type: EdgeType, toId: string, at: string, confidence: number): Edge {
  return {
    id: `edge-${fromId.slice(4)}`,
    fromId,
    toId,
    type,
    classifiedBy: 'llm',
    confidence,
    at: day(at),
  };
}

const ID = MOCK_IDS;

export const MOCK_LEDGER: MockLedger = {
  subjects: [
    subject('sub-session', 'session storage', ['session store', 'session data', 'sessions'], '2026-09-14'),
    subject('sub-rpc', 'service-to-service calls', ['internal api', 'service communication'], '2026-09-21'),
    subject('sub-rate', 'api rate limit', ['rate limit', 'rate limiting'], '2026-10-12'),
    subject('sub-logs', 'log retention', ['logs', 'log storage'], '2026-12-07'),
    subject('sub-flags', 'feature flags', ['feature toggles'], '2026-10-26'),
  ],
  decisions: [
    // Superseded by a Jira comment; the ADR page is now stale.
    decision({
      id: ID.postgresSessions,
      subjectId: 'sub-session',
      choice: 'Postgres for session storage',
      rationale: 'We already run Postgres, so there is nothing new to operate.',
      quote: 'We will keep user sessions in the main Postgres database.',
      owner: 'asha',
      confidence: 0.94,
      from: '2026-09-14',
      to: '2026-11-20',
      source: page(1001, 'ADR-007: Session storage'),
    }),
    decision({
      id: ID.redisSessions,
      subjectId: 'sub-session',
      choice: 'Redis for session storage',
      rationale: 'The Postgres session table became the top write hotspot at peak traffic.',
      quote: 'Decision: we are moving sessions to Redis from next sprint. Postgres cannot keep up.',
      owner: 'ben',
      confidence: 0.91,
      from: '2026-11-20',
      source: jiraComment(5001, 2001, 'ENG-42', 'Checkout latency at peak'),
    }),
    // Superseded, then refined by a later decision that is also current.
    decision({
      id: ID.restCalls,
      subjectId: 'sub-rpc',
      choice: 'REST between services',
      rationale: 'Every team knows it and the tooling is in place.',
      quote: 'Services talk to each other over REST with JSON.',
      owner: 'asha',
      confidence: 0.9,
      from: '2026-09-21',
      to: '2026-11-02',
      source: page(1002, 'ADR-009: Service communication'),
    }),
    decision({
      id: ID.grpcCalls,
      subjectId: 'sub-rpc',
      choice: 'gRPC between services',
      rationale: 'Typed contracts caught breaking changes in the pilot.',
      quote: 'New service-to-service calls use gRPC. REST stays for public endpoints only.',
      owner: 'chen',
      confidence: 0.88,
      from: '2026-11-02',
      source: page(1003, 'ADR-014: gRPC for internal calls'),
    }),
    decision({
      id: ID.grpcDeadlines,
      subjectId: 'sub-rpc',
      choice: 'Every gRPC call sets a 2 second deadline',
      rationale: 'A hung dependency took down checkout on 24 November.',
      quote: 'All gRPC clients must set a deadline, 2 seconds by default.',
      owner: 'chen',
      confidence: 0.83,
      from: '2026-11-27',
      source: jiraComment(5002, 2002, 'ENG-57', 'Checkout outage follow-up'),
    }),
    // Contradiction: both are still open, the newer one waits for its owner.
    decision({
      id: ID.rateLimit100,
      subjectId: 'sub-rate',
      choice: '100 requests per minute per customer',
      rationale: 'Protects the shared database.',
      quote: 'Public API limit is 100 requests per minute for each customer.',
      owner: 'ben',
      confidence: 0.92,
      from: '2026-10-12',
      source: page(1004, 'Public API limits'),
    }),
    decision({
      id: ID.rateLimit600,
      subjectId: 'sub-rate',
      choice: '600 requests per minute per customer',
      rationale: 'Two large customers hit the limit every day.',
      quote: 'Let us go with 600 a minute for everyone.',
      owner: 'dana',
      confidence: 0.78,
      status: 'proposed',
      from: '2026-12-03',
      source: jiraComment(5003, 2003, 'ENG-63', 'Raise the API rate limit'),
    }),
    // Low confidence: waits for review, contradicts nothing.
    decision({
      id: ID.logs30Days,
      subjectId: 'sub-logs',
      choice: 'Keep application logs for 30 days',
      rationale: 'Storage cost.',
      quote: 'I think 30 days of logs is probably enough for us?',
      owner: null,
      confidence: 0.63,
      status: 'proposed',
      from: '2026-12-07',
      source: jiraComment(5004, 2004, 'ENG-66', 'Logging costs'),
    }),
    // Rejected: the subject is known but nothing on it is current.
    decision({
      id: ID.flagsInHouse,
      subjectId: 'sub-flags',
      choice: 'Build feature flags in-house',
      rationale: 'Avoids a vendor contract.',
      quote: 'We could just build our own feature flag service.',
      owner: 'dana',
      confidence: 0.66,
      status: 'rejected',
      from: '2026-10-26',
      source: page(1005, 'Feature flag options'),
    }),
  ],
  edges: [
    edge(ID.redisSessions, 'SUPERSEDES', ID.postgresSessions, '2026-11-20', 0.93),
    edge(ID.grpcCalls, 'SUPERSEDES', ID.restCalls, '2026-11-02', 0.9),
    edge(ID.grpcDeadlines, 'REFINES', ID.grpcCalls, '2026-11-27', 0.85),
    edge(ID.rateLimit600, 'CONTRADICTS', ID.rateLimit100, '2026-12-03', 0.81),
  ],
  atRisk: {
    [ID.postgresSessions]: [
      {
        ari: issueAri(2010),
        kind: 'jira-issue',
        title: 'ENG-48 Add a session table index',
        url: `${BASE_URL}/browse/ENG-48`,
        relation: 'linked issue',
        hops: 1,
      },
      {
        ari: pageAri(1006),
        kind: 'confluence-page',
        title: 'Runbook: session cleanup job',
        url: `${BASE_URL}/wiki/spaces/ENG/pages/1006`,
        relation: 'linked page',
        hops: 2,
      },
      {
        ari: userAri('asha'),
        kind: 'user',
        title: 'Asha (sample)',
        url: null,
        relation: 'page owner',
        hops: 1,
      },
      {
        ari: 'ari:cloud:identity::team/mock-checkout',
        kind: 'team',
        title: 'Checkout (sample)',
        url: null,
        relation: 'team',
        hops: 2,
      },
    ],
    [ID.restCalls]: [
      {
        ari: issueAri(2011),
        kind: 'jira-issue',
        title: 'ENG-51 REST client for the pricing service',
        url: `${BASE_URL}/browse/ENG-51`,
        relation: 'linked issue',
        hops: 1,
      },
    ],
  },
  keywords: {
    [ID.postgresSessions]: ['postgres', 'postgresql'],
    [ID.redisSessions]: ['redis'],
    [ID.restCalls]: ['rest'],
    [ID.grpcCalls]: ['grpc'],
    [ID.grpcDeadlines]: ['grpc'],
  },
};
