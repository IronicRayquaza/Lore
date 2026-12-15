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
      {remote.status === 'ready' && remote.data.incomplete && (
        <SectionMessage
          appearance="warning"
          title={remote.data.items.length === 0 ? "Couldn't check linked work right now" : "Some linked work couldn't be checked"}
        >
          <Button onClick={remote.refresh}>Try again</Button>
        </SectionMessage>
      )}
      {remote.status === 'ready' && !remote.data.incomplete && remote.data.items.length === 0 && <p>No linked work found.</p>}
      {remote.status === 'ready' &&
        KINDS.map(([kind, label]) => {
          const found = remote.data.items.filter((i) => i.kind === kind);
          return found.length === 0 ? null : (
            <section key={kind}>
              <h3>
                {label} <span className="count">{found.length}</span>
              </h3>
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
