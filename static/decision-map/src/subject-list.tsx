import React, { useState } from 'react';
import Textfield from '@atlaskit/textfield';
import type { MapSubject } from '../../../src/ui/map-types';
import { filterSubjects, FILTERS, type Filter } from './filter';
import { State } from './parts';

interface Props {
  subjects: MapSubject[];
  chosen: string | null;
  onChoose: (id: string) => void;
  /** waiting is null while the queue loads or when it failed. */
  review: { waiting: number | null; open: boolean; onOpen: () => void };
}

export const SubjectList = ({ subjects, chosen, onChoose, review }: Props) => {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const shown = filterSubjects(subjects, query, filter);
  return (
    <nav className="subjects" aria-label="Subjects">
      <button
        type="button"
        className="to-review"
        aria-current={review.open ? 'page' : undefined}
        onClick={review.onOpen}
      >
        Waiting for review {review.waiting !== null && <span className="count">{review.waiting}</span>}
      </button>
      <Textfield
        aria-label="Search subjects"
        placeholder="Search subjects"
        value={query}
        onChange={(event: React.ChangeEvent<HTMLInputElement>) => setQuery(event.target.value)}
      />
      <div className="filters" role="group" aria-label="Show">
        {FILTERS.map(({ key, label }) => (
          <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {label} <span className="count">{filterSubjects(subjects, '', key).length}</span>
          </button>
        ))}
      </div>
      {shown.length === 0 && <p className="quiet">No subjects match.</p>}
      <ul>
        {shown.map((s) => (
          <li key={s.id}>
            <button type="button" aria-current={s.id === chosen ? 'true' : undefined} onClick={() => onChoose(s.id)}>
              <span className="subject-name">
                <span className="name">{s.name}</span>
                {s.contested && <State state="contested" />}
              </span>
              <span className="quiet clip">{s.current.join(' · ') || 'Nothing current'}</span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
};
