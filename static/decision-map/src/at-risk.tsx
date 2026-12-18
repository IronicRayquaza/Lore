import React from 'react';
import type { AtRiskItem } from '../../../packages/schema';
import { sentence } from '../../../src/ui/format';
import type { AtRisk, TimelineItem } from '../../../src/ui/map-types';
import { PageUpdate } from './page-update';
import SectionMessage from '@atlaskit/section-message';
import Button from '@atlaskit/button/new';
import { Failed, Loading, SourceLink } from './parts';
import { useRemote } from './use-remote';

const KINDS: [AtRiskItem['kind'], string][] = [
  ['jira-issue', 'Work items'],
  ['confluence-page', 'Pages'],
  ['user', 'People'],
  ['team', 'Teams'],
];

/** "18 Dec, 14:05" in the viewer's time zone. */
const asOf = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * How much of the linked work was checked (re-audit R09, §05). "Incomplete"
 * can mean the Teamwork Graph failed, wasn't asked on this site, or had more
 * than Lore lists, so the wording holds for all three and never reads as
 * "nothing at risk".
 */
export const Coverage = ({ data, refresh }: { data: AtRisk; refresh: () => void }) => {
  if (data.cachedAt) {
    return (
      <SectionMessage appearance="warning" title={`Linked work as of ${asOf(data.cachedAt)}`}>
        <p>The Teamwork Graph didn't answer just now, so this is the last list Lore got. It may be out of date or missing items.</p>
        <Button onClick={refresh}>Try again</Button>
      </SectionMessage>
    );
  }
  if (data.incomplete) {
    return (
      <SectionMessage
        appearance="warning"
        title={data.items.length === 0 ? "Lore couldn't check the linked work" : 'There may be more linked work'}
      >
        <p>
          {data.items.length === 0
            ? 'Work that relies on this decision may exist even though none is listed.'
            : 'Lore couldn\'t check all of it, so this list may be missing items.'}
        </p>
        <Button onClick={refresh}>Try again</Button>
      </SectionMessage>
    );
  }
  return data.items.length === 0 ? <p>No linked work found.</p> : null;
};

export const AtRiskPanel = ({ subject, item, sample }: { subject: string; item: TimelineItem; sample: boolean }) => {
  const remote = useRemote<AtRisk>('getAtRisk', { decisionId: item.decision.id });
  return (
    <aside className="at-risk" aria-label="Work at risk">
      <h2>Work at risk</h2>
      <p className="quiet">
        May still rely on <strong>{sentence(item.decision.choice)}</strong>, which was replaced.
      </p>
      {item.stalePages.length > 0 && (
        <section>
          <h3>{item.stalePages.length === 1 ? 'Page to update' : 'Pages to update'}</h3>
          {item.stalePages.map((page) => (
            <PageUpdate key={page.ari} subject={subject} decisionId={item.decision.id} page={page} sample={sample} />
          ))}
        </section>
      )}
      {remote.status === 'loading' && <Loading label="Loading work at risk" />}
      {remote.status === 'failed' && <Failed what="work at risk" retry={remote.retry} />}
      {remote.status === 'ready' && <Coverage data={remote.data} refresh={remote.refresh} />}
      {remote.status === 'ready' &&
        KINDS.map(([kind, label]) => {
          const found = remote.data.items.filter((i) => i.kind === kind);
          return found.length === 0 ? null : (
            <section key={kind}>
              <h3>
                {label} <span className="count">{found.length}</span>
              </h3>
              {kind === 'team' && (
                <p className="quiet">Lore checks up to 10 teams for each of the first 3 owners per page.</p>
              )}
              <ul>
                {found.map((i) => (
                  <li key={i.ari}>
                    {i.url ? <SourceLink href={i.url}>{i.title}</SourceLink> : i.title}
                    <span className="quiet">{i.relation}</span>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
    </aside>
  );
};
