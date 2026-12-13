// Fetches a source's text and citation details from Confluence or Jira
// (M1/M2, Member A). Runs as the app, inside the queue consumer.
import api, { route } from '@forge/api';
import type { SourceKind } from '../../packages/schema';
import { adfToText, storageToText } from '../extract/text';
import { containerAriOf, parseSourceAri, type SourceRef } from './aris';
import { jiraSiteUrl } from './site';

export interface SourceDocument {
  sourceAri: string;
  containerAri: string;
  kind: SourceKind;
  version: number | null;
  url: string;
  /** Page title, or "KEY-1 Issue summary" for a comment. */
  title: string;
  /** Plain text of the page or comment. */
  text: string;
  /** When the page version or comment was written (ISO). */
  writtenAt: string;
}

export type FetchSource = (sourceAri: string) => Promise<SourceDocument | null>;

interface ConfluencePage {
  id: string;
  title: string;
  version?: { number?: number; createdAt?: string };
  body?: { storage?: { value?: string } };
  _links?: { webui?: string; base?: string };
}

interface JiraComment {
  id: string;
  self: string;
  body?: unknown;
  created?: string;
  updated?: string;
}

interface JiraIssue {
  key: string;
  fields?: { summary?: string };
}

async function getJson<T>(response: { ok: boolean; status: number; json(): Promise<unknown> }): Promise<T | null> {
  if (response.status === 404 || response.status === 403) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as T;
}

async function fetchPage(ref: Extract<SourceRef, { kind: 'confluence-page' }>, sourceAri: string) {
  const page = await getJson<ConfluencePage>(
    await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${ref.pageId}?body-format=storage`),
  );
  if (!page) return null;
  const base = page._links?.base ?? '';
  return {
    sourceAri,
    containerAri: containerAriOf(ref),
    kind: 'confluence-page' as const,
    version: page.version?.number ?? null,
    url: `${base}${page._links?.webui ?? ''}`,
    title: page.title,
    text: storageToText(page.body?.storage?.value ?? ''),
    writtenAt: page.version?.createdAt ?? new Date().toISOString(),
  };
}

async function fetchJiraComment(ref: Extract<SourceRef, { kind: 'jira-comment' }>, sourceAri: string) {
  const jira = api.asApp();
  const comment = await getJson<JiraComment>(
    await jira.requestJira(route`/rest/api/3/issue/${ref.issueId}/comment/${ref.commentId}`),
  );
  if (!comment) return null;
  const issue = await getJson<JiraIssue>(
    await jira.requestJira(route`/rest/api/3/issue/${ref.issueId}?fields=summary`),
  );
  // Without the site's address the link is wrong for now; the hourly tick repairs it.
  const origin = (await jiraSiteUrl()) ?? new URL(comment.self).origin;
  const key = issue?.key ?? ref.issueId;
  return {
    sourceAri,
    containerAri: containerAriOf(ref),
    kind: 'jira-comment' as const,
    version: null,
    url: `${origin}/browse/${key}?focusedCommentId=${ref.commentId}`,
    title: `${key} ${issue?.fields?.summary ?? ''}`.trim(),
    text: adfToText(comment.body),
    writtenAt: comment.updated ?? comment.created ?? new Date().toISOString(),
  };
}

/** Returns null when the source is gone, not readable, or not a kind we ingest. */
export const fetchSource: FetchSource = async (sourceAri) => {
  const ref = parseSourceAri(sourceAri);
  if (!ref) return null;
  return ref.kind === 'confluence-page' ? fetchPage(ref, sourceAri) : fetchJiraComment(ref, sourceAri);
};
