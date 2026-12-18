import React, { useState } from 'react';
import Textfield from '@atlaskit/textfield';
import { sentence, standsLine } from '../../../src/ui/format';
import type { MapSubject } from '../../../src/ui/map-types';
import { filterSubjects, FILTERS, type Filter } from './filter';
import { Loading, State } from './parts';

interface Props {
  /** null while they load; the review queue doesn't wait for them. */
  subjects: MapSubject[] | null;
  chosen: string | null;
  onChoose: (id: string) => void;
  /** waiting is null while the queue loads or when it failed. */
  review: { waiting: number | null; open: boolean; onOpen: () => void };
  /** Decisions waiting for review, by subject name. */
  waitingOn: Map<string, number>;
  /** True when the list hit its limit, so there may be more subjects. */
  capped: boolean;
}

export const SubjectList = ({ subjects, chosen, onChoose, review, waitingOn, capped }: Props) => (
  <nav className="subjects" aria-label="Subjects">
    <button
      type="button"
      className="to-review"
      aria-current={review.open ? 'page' : undefined}
      onClick={review.onOpen}
    >
      Waiting for review {review.waiting !== null && <span className="count">{review.waiting}</span>}
    </button>
    {subjects ? (
      <Subjects subjects={subjects} chosen={chosen} onChoose={onChoose} waitingOn={waitingOn} capped={capped} />
    ) : (
      <Loading label="Loading subjects" />
    )}
  </nav>
);

const Subjects = ({
  subjects,
  chosen,
  onChoose,
  waitingOn,
  capped,
}: Pick<Props, 'chosen' | 'onChoose' | 'waitingOn' | 'capped'> & { subjects: MapSubject[] }) => {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const shown = filterSubjects(subjects, query, filter);
  return (
    <>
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
      {capped && <p className="quiet">Showing up to {subjects.length} subjects, most recently changed first.</p>}
      {shown.length === 0 && <p className="quiet">No subjects match.</p>}
      <ul>
        {shown.map((s) => (
          <li key={s.id}>
            <button type="button" aria-current={s.id === chosen ? 'true' : undefined} onClick={() => onChoose(s.id)}>
              <span className="subject-name">
                <span className="name">{sentence(s.name)}</span>
                {s.contested && <State state="contested" />}
              </span>
              <span className="quiet clip">{standsLine(s.current, waitingOn.get(s.name) ?? 0)}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
};
