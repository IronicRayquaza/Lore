// Finds the Confluence pages that mention a Jira issue. Confluence adds a
// "mentioned in" remote link to an issue whenever a page links to it, so no
// search is needed. Runs as the viewer, so Jira checks their access.
import api, { route } from '@forge/api';

interface RemoteLink {
  /** For Confluence pages: "appId=<uuid>&pageId=<id>". */
  globalId?: string;
  application?: { type?: string };
  object?: { url?: string };
}

const MAX_PAGES = 20;

/** siteUrl keeps out pages on another Confluence site, whose ids could clash. */
export function pageIdsFrom(links: RemoteLink[], siteUrl?: string): string[] {
  const site = siteUrl?.replace(/\/+$/, '');
  const ids = links
    .filter((l) => l.application?.type === 'com.atlassian.confluence')
    .filter((l) => !site || l.object?.url?.startsWith(`${site}/`))
    .map((l) => new URLSearchParams(l.globalId ?? '').get('pageId') ?? '')
    .filter((id) => /^\d+$/.test(id));
  return [...new Set(ids)].slice(0, MAX_PAGES);
}

export async function linkedPageIds(issueId: string, siteUrl?: string): Promise<string[]> {
  const reply = await api.asUser().requestJira(route`/rest/api/3/issue/${issueId}/remotelink`, {
    headers: { Accept: 'application/json' },
  });
  if (!reply.ok) throw new Error(`remote links for issue ${issueId}: ${reply.status}`);
  return pageIdsFrom((await reply.json()) as RemoteLink[], siteUrl);
}
