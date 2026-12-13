import React from 'react';
import type { EdgeType } from '../../../packages/schema';
import { longDate, ownerOf, sentence } from '../../../src/ui/format';
import type { TimelineItem } from '../../../src/ui/map-types';
import { SourceLink, State } from './parts';

const RELATION: Record<EdgeType, string> = {
  SUPERSEDES: 'Replaced',
  REFINES: 'Added detail to',
  REAFFIRMS: 'Confirmed',
  CONTRADICTS: 'Contradicts',
};

interface Props {
  items: TimelineItem[];
  /** The replaced decision whose at-risk work is shown. */
  chosen: string | null;
  onChoose: (decisionId: string) => void;
}

export const Timeline = ({ items, chosen, onChoose }: Props) => (
  <ol className="timeline">
    {items.map(({ decision, state, relations }) => {
      const owner = ownerOf(decision);
      const isChosen = decision.id === chosen;
      return (
        <li key={decision.id} className={`step ${state}`}>
          <article className={isChosen ? 'card chosen' : 'card'}>
            <div className="card-top">
              <State state={state} />
              <span className="quiet">
                {longDate(decision.validFrom)}
                {owner && 'name' in owner && ` · ${owner.name}`}
              </span>
            </div>
            <h2>{sentence(decision.choice)}</h2>
            {relations.map((r) => (
              <p key={r.type + r.choice} className="relation">
                {RELATION[r.type]} <strong>{sentence(r.choice)}</strong>
              </p>
            ))}
            {decision.quote && <blockquote>{decision.quote}</blockquote>}
            <div className="card-bottom">
              {decision.sources.map((s) => (
                <SourceLink key={s.id} href={s.url}>
                  {s.title ?? 'Open the source'}
                </SourceLink>
              ))}
              {state === 'superseded' && (
                <button type="button" className="link" aria-pressed={isChosen} onClick={() => onChoose(decision.id)}>
                  {isChosen ? 'Showing work at risk' : 'Show work at risk'}
                </button>
              )}
            </div>
          </article>
        </li>
      );
    })}
  </ol>
);
