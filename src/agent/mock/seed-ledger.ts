// T12 sample ledger (Member B): the seeded demo story (T10) as a mock ledger, so
// surfaces show believable states on the real demo pages before the engine has
// run. It is built from the expected answers, not from anything the engine
// found, so every surface that uses it says "sample data".
//
// demo-site.json is a copy of the seed/out/ file for Member B's demo site.
// After `seed.ts --reset`, copy it again. On any other site nothing matches.
import type { AtRiskItem, Decision, Edge, EdgeType, Source, Subject } from '../../../packages/schema';
import expected from '../../../seed/expected.json';
import story from '../../../seed/story.json';
import { issueAri, jiraCommentAri, pageAri } from '../../ingest/aris';
import demoSite from './demo-site.json';
import type { MockLedger } from './fixtures';

interface Answer {
  subject: string;
  choice: string;
  mention: string;
  relation: string;
  target?: string;
}
interface Item {
  id: string;
  type: string;
  title?: string;
  issue?: string;
  date: string;
  owner: string;
  text: string[];
  links?: string[];
}
interface Created {
  type: string;
  id: string;
  issueId?: string;
  url: string;
}

const EDGE_TYPES: Record<string, EdgeType> = {
  supersedes: 'SUPERSEDES',
  refines: 'REFINES',
  reaffirms: 'REAFFIRMS',
  contradicts: 'CONTRADICTS',
};

/** Other ways people name each subject; the engine learns these itself (T09). */
const ALIASES: Record<string, string[]> = {
  'session storage': ['session store', 'session table', 'user sessions', 'sessions'],
  'calls between services': ['service calls', 'service communication', 'internal api', 'internal calls'],
  'payment provider': ['payments', 'card payments', 'payment processor'],
  'frontend framework': ['frontend', 'ui framework'],
  'product search': ['search engine', 'search'],
  'release schedule': ['releases', 'release', 'deploys'],
  'build system': ['ci', 'builds'],
  'product photo storage': ['product photos', 'image storage', 'image uploads', 'photo storage'],
  'log format': ['logs', 'logging'],
  'storing money amounts': ['money amounts', 'prices', 'refund amounts'],
  'public api rate limit': ['api rate limit', 'rate limit', 'rate limiting'],
  'error tracking': ['error reporting'],
  'how long we keep orders': ['order retention', 'data retention', 'keep orders'],
  'feature flags': ['feature toggles'],
  'seller account login': ['seller login', 'seller sign-in'],
  'supported browsers': ['browser support', 'browsers'],
};

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const morning = (date: string) => `${date}T09:00:00.000Z`;

export function createSeedLedger(): MockLedger {
  const { cloudId, site } = demoSite;
  const answers = expected as Record<string, Answer | null>;
  const createdItems = demoSite.items as Record<string, Created>;
  const createdIssues = demoSite.issues as Record<string, { id: string; key: string }>;
  const summaries = new Map(story.issues.map((i) => [i.id, i.summary]));

  const subjects = new Map<string, Subject>();
  const decisions = new Map<string, Decision>();
  const edges: Edge[] = [];
  const atRisk: Record<string, AtRiskItem[]> = {};
  const keywords: Record<string, string[]> = {};
  const links = new Map<string, string[]>();

  function issue(id: string) {
    const made = createdIssues[id];
    if (!made) throw new Error(`demo-site.json has no issue ${id}`);
    return {
      ari: issueAri(cloudId, made.id),
      title: `${made.key} ${summaries.get(id) ?? ''}`.trim(),
      url: `${site}/browse/${made.key}`,
    };
  }

  function source(item: Item): Source {
    const made = createdItems[item.id];
    if (!made) throw new Error(`demo-site.json has no item ${item.id}`);
    const base = { id: `src-${item.id}`, decisionId: item.id, url: made.url };
    if (item.type === 'page') {
      const ari = pageAri(cloudId, made.id);
      return { ...base, ari, containerAri: ari, kind: 'confluence-page', version: 1, title: item.title ?? null };
    }
    const parent = issue(item.issue ?? '');
    return {
      ...base,
      ari: jiraCommentAri(cloudId, made.issueId ?? '', made.id),
      containerAri: parent.ari,
      kind: 'jira-comment',
      version: null,
      title: parent.title,
    };
  }

  // Story order is date order, so a target always exists before its successor.
  for (const item of story.items as Item[]) {
    const answer = answers[item.id];
    if (!answer) continue;
    const at = morning(item.date);

    const subjectId = `sub-${slug(answer.subject)}`;
    if (!subjects.has(subjectId)) {
      subjects.set(subjectId, {
        id: subjectId,
        canonicalName: answer.subject,
        aliases: [answer.subject.toLowerCase(), ...(ALIASES[answer.subject.toLowerCase()] ?? [])],
        createdAt: at,
      });
    }

    const mention = new RegExp(answer.mention, 'i');
    const quote = item.text.find((t) => mention.test(t)) ?? item.text[0] ?? '';
    decisions.set(item.id, {
      id: item.id,
      subjectId,
      choice: answer.choice,
      rationale: item.text.filter((t) => t !== quote).join(' '),
      quote: quote.slice(0, 280),
      // Made-up people, so there is no account to link.
      ownerAri: null,
      ownerName: item.owner,
      confidence: 0.9,
      status: answer.relation === 'contradicts' ? 'proposed' : 'confirmed',
      validFrom: at,
      validTo: null,
      createdAt: at,
      sources: [source(item)],
    });
    keywords[item.id] = answer.mention.split('|');
    links.set(item.id, item.links ?? []);

    const type = EDGE_TYPES[answer.relation];
    if (!type || !answer.target) continue;
    edges.push({
      id: `edge-${item.id}`,
      fromId: item.id,
      toId: answer.target,
      type,
      classifiedBy: 'llm',
      confidence: 0.9,
      at,
    });
    const target = decisions.get(answer.target);
    if (type === 'SUPERSEDES' && target) {
      target.validTo = at;
      atRisk[target.id] = (links.get(target.id) ?? []).map((id) => ({
        ...issue(id),
        kind: 'jira-issue' as const,
        relation: 'linked issue',
        hops: 1 as const,
      }));
    }
  }

  return {
    subjects: [...subjects.values()],
    decisions: [...decisions.values()],
    edges,
    atRisk,
    keywords,
  };
}
