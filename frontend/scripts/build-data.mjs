// Builds data/ledger.json, the sample decisions the site shows, from the demo
// story in ../seed. Run `npm run data` after the story changes. The result is
// checked in, so the site builds without the rest of the repo.
import { readFileSync, writeFileSync } from 'node:fs';
import { URL } from 'node:url';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const story = read('../../seed/story.json');
const expected = read('../../seed/expected.json');

const issues = new Map(story.issues.map((issue, i) => [issue.id, { key: `LUMEN-${i + 1}`, title: issue.summary }]));
const decisions = [];

for (const item of story.items) {
  const answer = expected[item.id];
  if (!answer) continue;
  const mention = new RegExp(answer.mention, 'i');
  const sentences = item.text.flatMap((t) => t.split(/(?<=[.!?])\s+/));
  const issue = issues.get(item.issue);
  decisions.push({
    id: item.id,
    subject: answer.subject,
    choice: answer.choice,
    quote: sentences.find((s) => mention.test(s)) ?? sentences[0],
    owner: item.owner,
    date: item.date,
    source: issue ? { kind: 'comment', title: `${issue.key}: ${issue.title}` } : { kind: 'page', title: item.title },
    relation: answer.relation,
    target: answer.target ?? null,
    keywords: answer.mention.split('|'),
    links: (item.links ?? []).map((id) => issues.get(id)),
  });
}

writeFileSync(new URL('../data/ledger.json', import.meta.url), `${JSON.stringify(decisions, null, 2)}\n`);
