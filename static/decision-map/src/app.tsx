// M6 Decision Map (Member B, T22): every subject, how its decisions changed, and
// the work that may still rely on a replaced one.
import React, { useState } from 'react';
import SectionMessage from '@atlaskit/section-message';
import type { MapSubject, MapSubjects, SubjectTimeline } from '../../../src/ui/map-types';
import { AtRiskPanel } from './at-risk';
import { Failed, Loading } from './parts';
import { SubjectList } from './subject-list';
import { Timeline } from './timeline';
import { useRemote } from './use-remote';
import { useSubjectPath } from './use-subject-path';

const Subject = ({ subject }: { subject: MapSubject }) => {
  const remote = useRemote<SubjectTimeline | null>('getSubjectTimeline', { subject: subject.name });
  const [picked, setPicked] = useState<string | null>(null);
  if (remote.status === 'loading') return <Loading label="Loading decisions" />;
  if (remote.status === 'failed') return <Failed what="these decisions" retry={remote.retry} />;
  if (!remote.data) return <p>This subject is no longer in the ledger.</p>;
  const { items } = remote.data;
  // Newest first, so this starts on the latest decision that was replaced.
  const replaced = items.filter((i) => i.state === 'superseded');
  const chosen = replaced.find((i) => i.decision.id === picked) ?? replaced[0];
  return (
    <div className={chosen ? 'subject with-risk' : 'subject'}>
      <main>
        <h1>{subject.name}</h1>
        <p className="quiet">{items.length === 1 ? '1 decision' : `${items.length} decisions, newest first`}</p>
        {subject.contested && (
          <SectionMessage appearance="warning" title="Current decisions contradict each other">
            <p>Ask their owners to agree before building on this.</p>
          </SectionMessage>
        )}
        <Timeline items={items} chosen={chosen?.decision.id ?? null} onChoose={setPicked} />
      </main>
      {chosen && <AtRiskPanel key={chosen.decision.id} item={chosen} />}
    </div>
  );
};

export const App = () => {
  const remote = useRemote<MapSubjects>('getMapSubjects');
  const [id, choose] = useSubjectPath();
  if (remote.status === 'loading') return <Loading label="Loading subjects" />;
  if (remote.status === 'failed') return <Failed what="the Decision Map" retry={remote.retry} />;
  const { subjects, sample } = remote.data;
  const subject = subjects.find((s) => s.id === id) ?? subjects[0];
  return (
    <>
      {sample && <p className="sample">Sample data. The real decision ledger isn&apos;t connected yet.</p>}
      {subject ? (
        <div className="map">
          <SubjectList subjects={subjects} chosen={subject.id} onChoose={choose} />
          <Subject key={subject.id} subject={subject} />
        </div>
      ) : (
        <SectionMessage title="No decisions yet">
          <p>Precedent adds decisions here as it finds them in Confluence pages and Jira comments.</p>
        </SectionMessage>
      )}
    </>
  );
};
