// Product event -> ingest job (M1, Member A). Pure, so it is easy to test.
import { cloudIdFromInstallContext, jiraCommentAri, pageAri } from './aris';

/** One unit of work for the extractor: a page or comment at a given version. */
export interface IngestJob {
  sourceAri: string;
  /** Page version; Jira comments have none (stored as 0). */
  version: number | null;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' ? (v as Obj) : null);
const idOf = (v: unknown): string | null =>
  typeof v === 'string' && /^\d+$/.test(v) ? v : typeof v === 'number' ? String(v) : null;

function pageVersion(content: Obj): number | null {
  const version = content['version'];
  if (typeof version === 'number') return version;
  const number = obj(version)?.['number'];
  return typeof number === 'number' ? number : null;
}

/**
 * Maps a Confluence page or Jira comment event to a job. Returns null for
 * anything we don't ingest (blog posts, events without ids, unknown sites).
 */
export function jobFromEvent(event: Obj, context?: Obj): IngestJob | null {
  const cloudId = cloudIdFromInstallContext(context?.['installContext']);
  if (!cloudId) return null;
  const eventType = String(event['eventType'] ?? '');

  if (eventType.startsWith('avi:confluence:')) {
    const content = obj(event['content']);
    if (!content || (content['type'] !== undefined && content['type'] !== 'page')) return null;
    const pageId = idOf(content['id']);
    return pageId ? { sourceAri: pageAri(cloudId, pageId), version: pageVersion(content) } : null;
  }

  if (eventType === 'avi:jira:commented:issue') {
    const issueId = idOf(obj(event['issue'])?.['id']);
    const commentId = idOf(obj(event['comment'])?.['id']);
    return issueId && commentId
      ? { sourceAri: jiraCommentAri(cloudId, issueId, commentId), version: null }
      : null;
  }

  return null;
}
