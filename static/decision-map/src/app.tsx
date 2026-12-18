// M6 Decision Map (Member B, T22): every subject, how its decisions changed, and
// the work that may still rely on a replaced one.
import React, { useEffect, useState } from 'react';
import Button from '@atlaskit/button/new';
import SectionMessage from '@atlaskit/section-message';
import { sentence } from '../../../src/ui/format';
import type { DemoStatus, MapSubject, MapSubjects, ReviewQueue, SubjectTimeline } from '../../../src/ui/map-types';
import { AtRiskPanel } from './at-risk';
import { NoDecisions } from './demo';
import { Failed, Loading, Recover } from './parts';
import { Review } from './review';
import { SubjectList } from './subject-list';
import { Timeline } from './timeline';
import { useRemote } from './use-remote';
import { useSubjectPath } from './use-subject-path';

/** The review queue's place in the page's address, where a subject's id goes. */
const REVIEW = 'review';
/** Decisions keep arriving for a while after the demo is loaded (S06). */
const READING_MS = 10 * 60_000;
const READING_POLL_MS = 15_000;

const Subject = ({ subject, sample, onReview }: { subject: MapSubject; sample: boolean; onReview: () => void }) => {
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
        <h1>{sentence(subject.name)}</h1>
        <p className="quiet">{items.length === 1 ? '1 decision' : `${items.length} decisions, newest first`}</p>
        {subject.contested && (
          <SectionMessage appearance="warning" title="Current decisions contradict each other">
            <p>Ask their owners to agree before building on this.</p>
            <div className="notice-action">
              <Button spacing="compact" onClick={onReview}>
                Review it
              </Button>
            </div>
          </SectionMessage>
        )}
        <Timeline items={items} chosen={chosen?.decision.id ?? null} onChoose={setPicked} />
      </main>
      {chosen && <AtRiskPanel key={chosen.decision.id} subject={subject.name} item={chosen} sample={sample} />}
    </div>
  );
};

export const App = () => {
  const map = useRemote<MapSubjects>('getMapSubjects');
  const queue = useRemote<ReviewQueue>('getReviewQueue');
  const demo = useRemote<DemoStatus>('getDemoStatus');
  const [id, choose] = useSubjectPath();
  const status = demo.status === 'ready' ? demo.data : null;
  const refreshMap = map.status === 'ready' ? map.refresh : undefined;
  const refreshQueue = queue.status === 'ready' ? queue.refresh : undefined;
  const readingUntil = status?.reads && status.loadedAt ? status.loadedAt + READING_MS : 0;
  useEffect(() => {
    if (readingUntil <= Date.now()) return;
    const timer = setInterval(() => {
      if (Date.now() > readingUntil) clearInterval(timer);
      refreshMap?.();
      refreshQueue?.();
    }, READING_POLL_MS);
    return () => clearInterval(timer);
  }, [readingUntil, refreshMap, refreshQueue]);
  const reviewing = id === REVIEW;
  const openReview = () => choose(REVIEW);
  if (map.status === 'failed') return <Failed what="the Decision Map" retry={map.retry} />;
  const subjects = map.status === 'ready' ? map.data.subjects : null;
  // Only says what to show: the backend never posts sample data.
  const sample = map.status === 'ready' && map.data.sample;
  const subject = subjects?.find((s) => s.id === id) ?? subjects?.[0];
  const waitingOn = new Map<string, number>();
  for (const e of queue.status === 'ready' ? queue.data.entries : []) {
    waitingOn.set(e.subject, (waitingOn.get(e.subject) ?? 0) + 1);
  }
  const onReviewed = () => {
    if (map.status === 'ready') map.refresh();
    if (queue.status === 'ready') queue.refresh();
  };
  if (subjects?.length === 0) {
    if (demo.status === 'loading') return <Loading label="Loading decisions" />;
    return <NoDecisions status={status} onLoaded={() => demo.status === 'ready' && demo.refresh()} />;
  }
  return (
    <>
      {sample && <p className="sample">Sample data. The real decision ledger isn&apos;t connected yet, and reviews aren&apos;t saved.</p>}
      <div className="map">
        <SubjectList
          subjects={subjects}
          waitingOn={waitingOn}
          capped={map.status === 'ready' && map.data.capped}
          chosen={reviewing ? null : (subject?.id ?? null)}
          onChoose={choose}
          review={{
            waiting: queue.status === 'ready' ? queue.data.entries.length : null,
            open: reviewing,
            onOpen: openReview,
          }}
        />
        {reviewing ? (
          <Recover key="review" what="the review queue">
            <Review queue={queue} sample={sample} onReviewed={onReviewed} />
          </Recover>
        ) : subject ? (
          <Recover key={subject.id} what="this subject">
            <Subject subject={subject} sample={sample} onReview={openReview} />
          </Recover>
        ) : (
          <Loading label="Loading decisions" />
        )}
      </div>
    </>
  );
};
