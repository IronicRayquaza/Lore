// What the demo content looks like in Jira and Confluence. Shared by the seed
// script (seed.ts) and the app's own loader (src/ui/demo.ts), so both make the
// same pages, issues and comments. Keep it free of Node and Forge imports.

/** Marks demo content. The script and the app only touch what carries it. */
export const MARKER = 'Demo data made by the Lore seed script.';

/** The marker from before the app was renamed to Lore, still on sites seeded earlier. */
export const OLD_MARKER = 'Demo data made by the Precedent seed script.';

/** Whether a space or project description says the demo made it, under either name. */
export function isDemoText(text: string | undefined): boolean {
  return !!text && (text.includes(MARKER) || text.includes(OLD_MARKER));
}

/** The parts of a story item that end up on the page or in the comment. */
export interface ItemText {
  date: string;
  owner: string;
  text: string[];
}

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

export function commentBody(item: ItemText) {
  return jiraDoc([...item.text, `${item.owner}, ${longDate(item.date)}`]);
}

/** Confluence storage format. Issue links become Jira smart links. */
export function pageBody(item: ItemText, issueUrls: string[]): string {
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

// ---- Request bodies ----

export const projectRequest = (project: { key: string; name: string }, leadAccountId: string) => ({
  key: project.key,
  name: project.name,
  description: MARKER,
  projectTypeKey: 'software',
  projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-agility-kanban',
  leadAccountId,
});

export interface IssueType {
  id: string;
  name: string;
  subtask: boolean;
}

export const pickIssueType = (types: IssueType[]): IssueType | undefined =>
  types.find((t) => t.name === 'Task') ?? types.find((t) => !t.subtask);

export const issueRequest = (
  projectKey: string,
  issueTypeId: string,
  issue: { summary: string; description: string },
) => ({
  fields: {
    project: { key: projectKey },
    issuetype: { id: issueTypeId },
    summary: issue.summary,
    description: jiraDoc([issue.description]),
  },
});

export const spaceRequest = (space: { key: string; name: string }) => ({
  key: space.key,
  name: space.name,
  description: { plain: { value: MARKER, representation: 'plain' } },
});

export const pageRequest = (spaceId: string, item: ItemText & { title?: string }, issueUrls: string[]) => ({
  spaceId,
  status: 'current',
  title: item.title,
  body: { representation: 'storage', value: pageBody(item, issueUrls) },
});
