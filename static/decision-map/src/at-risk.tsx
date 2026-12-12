import React from 'react';
import type { AtRiskItem } from '../../../packages/schema';
import type { AtRisk, TimelineItem } from '../../../src/ui/map-types';
import { Failed, Loading, SourceLink } from './parts';
import { useRemote } from './use-remote';

const KINDS: [AtRiskItem['kind'], string][] = [
  ['jira-issue', 'Work items'],
  ['confluence-page', 'Pages'],
  ['user', 'People'],
  ['team', 'Teams'],
];

export const AtRiskPanel = ({ item }: { item: TimelineItem }) => {
  const remote = useRemote<AtRisk>('getAtRisk', { decisionId: item.decision.id });
  return (
    <aside className="at-risk" aria-label="Work at risk">
      <h2>Work at risk</h2>
      <p className="quiet">
        May still rely on <strong>{item.decision.choice}</strong>, which was replaced.
      </p>
      {remote.status === 'loading' && <Loading label="Loading work at risk" />}
      {remote.status === 'failed' && <Failed what="work at risk" retry={remote.retry} />}
      {remote.status === 'ready' && remote.data.items.length === 0 && <p>No linked work found.</p>}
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
