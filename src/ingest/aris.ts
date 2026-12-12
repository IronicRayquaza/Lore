// Source ARIs (Member A). A job carries only { sourceAri, version }, so the
// ARI must hold everything needed to fetch the source again.
//
// Page and issue ARIs follow Atlassian's format (Teamwork Graph looks pages
// up by them). Jira comment ARIs carry both ids: issue-comment/<issue>/<comment>.

export type SourceRef =
  | { kind: 'confluence-page'; cloudId: string; pageId: string }
  | { kind: 'jira-comment'; cloudId: string; issueId: string; commentId: string };

const ID = '([A-Za-z0-9-]+)';
const PAGE = new RegExp(`^ari:cloud:confluence:${ID}:page/(\\d+)$`);
const JIRA_COMMENT = new RegExp(`^ari:cloud:jira:${ID}:issue-comment/(\\d+)/(\\d+)$`);
const SITE = /^ari:cloud:(?:confluence|jira)::site\/([A-Za-z0-9-]+)$/;

export const pageAri = (cloudId: string, pageId: string | number): string =>
  `ari:cloud:confluence:${cloudId}:page/${pageId}`;

export const issueAri = (cloudId: string, issueId: string | number): string =>
  `ari:cloud:jira:${cloudId}:issue/${issueId}`;

export const jiraCommentAri = (
  cloudId: string,
  issueId: string | number,
  commentId: string | number,
): string => `ari:cloud:jira:${cloudId}:issue-comment/${issueId}/${commentId}`;

/** The ARI of a source's container: the page itself, or the comment's issue. */
export function containerAriOf(ref: SourceRef): string {
  return ref.kind === 'confluence-page' ? pageAri(ref.cloudId, ref.pageId) : issueAri(ref.cloudId, ref.issueId);
}

export function parseSourceAri(ari: string): SourceRef | null {
  const page = PAGE.exec(ari);
  if (page) return { kind: 'confluence-page', cloudId: page[1], pageId: page[2] };
  const comment = JIRA_COMMENT.exec(ari);
  if (comment) return { kind: 'jira-comment', cloudId: comment[1], issueId: comment[2], commentId: comment[3] };
  return null;
}

/** Cloud id from a Forge installContext such as ari:cloud:confluence::site/<id>. */
export function cloudIdFromInstallContext(installContext: unknown): string | null {
  return typeof installContext === 'string' ? (SITE.exec(installContext)?.[1] ?? null) : null;
}
