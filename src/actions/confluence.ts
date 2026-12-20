// Confluence writes for the action layer (Member A, T21). Comments are posted
// as the person who asked, so the page shows who suggested the update.
import api, { route } from '@forge/api';
import { createHash } from 'node:crypto';

export interface PostedComment {
  url: string | null;
}

export type PostPageComment = (pageId: string, storageBody: string) => Promise<PostedComment>;

/** A change detector for Map previews. Access is checked independently on every call. */
export function pagePreviewId(pageAri: string, version: number, staleId: string, winnerId: string, draft: string) {
  return createHash('sha256').update(JSON.stringify([pageAri, version, staleId, winnerId, draft])).digest('hex');
}

export async function pageVersionAsUser(pageId: string): Promise<number> {
  const response = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`checking the page version failed: HTTP ${response.status}`);
  const body = (await response.json()) as { version?: { number?: number } };
  const version = body.version?.number;
  if (!version || !Number.isSafeInteger(version)) throw new Error('missing page version');
  return version;
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Plain-text draft -> Confluence storage: one paragraph per line, URLs as links. */
export function draftToStorage(draft: string): string {
  return draft
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const escaped = escapeHtml(line);
      const linked = escaped.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
      return `<p>${linked}</p>`;
    })
    .join('');
}

export const postPageCommentAsUser: PostPageComment = async (pageId, storageBody) => {
  const response = await api.asUser().requestConfluence(route`/wiki/api/v2/footer-comments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ pageId, body: { representation: 'storage', value: storageBody } }),
  });
  if (!response.ok) throw new Error(`posting the comment failed: HTTP ${response.status}`);
  const body = (await response.json()) as { _links?: { webui?: string; base?: string } };
  const webui = body._links?.webui;
  const base = body._links?.base;
  return { url: webui && base ? `${base}${webui}` : null };
};
