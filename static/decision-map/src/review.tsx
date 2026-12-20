// M9 review queue (Member B, T23): decisions that wait for a person, settled in one click.
import React, { useState } from 'react';
import { invoke } from '@forge/bridge';
import Button from '@atlaskit/button/new';
import SectionMessage from '@atlaskit/section-message';
import type { Decision } from '../../../packages/schema';
import { longDate, ownerOf, sentence } from '../../../src/ui/format';
import type { ReviewEntry, ReviewOutcome, ReviewQueue, SubjectTimeline } from '../../../src/ui/map-types';
import { PageUpdate } from './page-update';
import { Failed, Loading, SourceLink, State } from './parts';
import type { Remote } from './use-remote';

type Verdict = 'confirm' | 'reject';

/** True for a review outcome; false for null, undefined or an empty reply. */
const isOutcome = (reply: unknown): reply is ReviewOutcome =>
  typeof reply === 'object' && reply !== null && 'decision' in reply && 'dropped' in reply;

const Side = ({ decision, children }: { decision: Decision; children?: React.ReactNode }) => {
  const owner = ownerOf(decision);
  return (
    <div className="side">
      <p className="quiet">
        {longDate(decision.validFrom)}
        {owner && 'name' in owner && ` · ${owner.name}`}
      </p>
      <h3>{sentence(decision.choice)}</h3>
      {decision.quote && <blockquote>{decision.quote}</blockquote>}
      {decision.sources.map((s) => (
        <SourceLink key={s.id} href={s.url}>
          {s.title ?? 'Open the source'}
        </SourceLink>
      ))}
      {children}
    </div>
  );
};

const Entry = ({ entry, onDone, refresh }: { entry: ReviewEntry; refresh: () => void; onDone: (outcome: ReviewOutcome | null) => void }) => {
  const { subject, decision, conflictsWith, replaces } = entry;
  /** The button that was pressed, as "decision verdict". */
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const affected = (id: string) => id === decision.id ? replaces : entry.rivalReplaces ?? [];

  const decide = async (decisionId: string, verdict: Verdict) => {
    setBusy(`${decisionId} ${verdict}`);
    setFailed(false);
    try {
      const rivalId = conflictsWith && (decisionId === decision.id ? conflictsWith.id : decision.id);
      const reply: unknown = await invoke<ReviewOutcome | null>('reviewDecision', {
        decisionId, verdict, rivalId, resume: !!entry.resume,
        replaces: affected(decisionId).map((d) => d.id),
      });
      // A resolver's null can arrive as undefined or {}: only a real outcome counts.
      onDone(isOutcome(reply) ? reply : null);
      setBusy(null);
    } catch (error) {
      console.error('review failed', error);
      setFailed(true);
      setBusy(null);
      refresh();
    }
  };
  const button = (d: Decision, verdict: Verdict, label: string, primary = false) => (
    <Button
      appearance={primary ? 'primary' : 'default'}
      aria-label={`${label}: ${d.choice}`}
      isLoading={busy === `${d.id} ${verdict}`}
      isDisabled={busy !== null}
      onClick={() => decide(d.id, verdict)}
    >
      {label}
    </Button>
  );

  const sides = conflictsWith
    ? [decision, conflictsWith].sort((a, b) => Date.parse(a.validFrom) - Date.parse(b.validFrom))
    : [];
  return (
    <li>
      <article className="card">
        <div className="card-top">
          <State state={conflictsWith ? 'contested' : 'pending-review'} />
          <h2>{sentence(subject)}</h2>
        </div>
        {entry.resume ? (
          <Side decision={decision}>
            <p>The previous review was interrupted. Finish saving the original verdict.</p>
            <div className="actions">
              {button(decision, entry.resume, entry.resume === 'confirm' ? 'Finish confirming' : 'Finish rejecting', true)}
            </div>
          </Side>
        ) : conflictsWith ? (
          <>
            <p className="relation">These contradict each other. Which one stands?</p>
            <div className="sides">
              {sides.map((d) => (
                <Side key={d.id} decision={d}>
                  {affected(d.id).length > 0 && (
                    <p>Keeping this also replaces <strong>{affected(d.id).map((old) => sentence(old.choice)).join(', ')}</strong>.</p>
                  )}
                  <div className="actions">{button(d, 'confirm', 'Keep this one')}</div>
                </Side>
              ))}
            </div>
          </>
        ) : (
          <>
            <p className="relation">Lore isn&apos;t sure about this one. Is it a real decision?</p>
            <Side decision={decision}>
              {replaces.length > 0 && (
                <p>
                  Confirming it replaces <strong>{replaces.map((d) => sentence(d.choice)).join(', ')}</strong>.
                </p>
              )}
              <div className="actions">
                {button(decision, 'confirm', 'Confirm', true)}
                {button(decision, 'reject', 'Reject')}
              </div>
            </Side>
          </>
        )}
        {failed && (
          <p className="problem" role="alert">
            Couldn&apos;t verify that your answer was saved. Check the refreshed queue and try again.
          </p>
        )}
      </article>
    </li>
  );
};

const Outcome = ({ outcome, sample }: { outcome: ReviewOutcome; sample: boolean }) => {
  const { subject, decision, verdict, dropped } = outcome;
  const pages = dropped.flatMap((d) => d.stalePages.map((page) => ({ page, decisionId: d.decision.id })));
  return (
    <SectionMessage appearance="success" title={`${verdict === 'confirm' ? 'Confirmed' : 'Rejected'}: ${sentence(decision.choice)}`}>
      {dropped.map(({ decision: d }) => (
        <p key={d.id}>
          <strong>{sentence(d.choice)}</strong> is now {d.status === 'rejected' ? 'rejected' : 'superseded'}.
        </p>
      ))}
      {pages.length > 0 && (
        <p>{pages.length === 1 ? 'This page still states' : 'These pages still state'} the old decision:</p>
      )}
      {pages.map(({ page, decisionId }) => (
        <PageUpdate key={decisionId + page.ari} subject={subject} decisionId={decisionId} page={page} sample={sample} />
      ))}
    </SectionMessage>
  );
};

interface Props {
  queue: Remote<ReviewQueue>;
  sample: boolean;
  /** Called after every answer, so the counts and the subject list catch up. */
  onReviewed: () => void;
}

export const Review = ({ queue, sample, onReviewed }: Props) => {
  const [outcomes, setOutcomes] = useState<ReviewOutcome[]>([]);
  const [answered, setAnswered] = useState<string[]>([]);
  /** A review someone else settled first, and what stands now (null until known). */
  const [gone, setGone] = useState<{ subject: string; now: string[] | null } | null>(null);

  const done = (entry: ReviewEntry, outcome: ReviewOutcome | null) => {
    // The sample can be served by a fresh in-memory ledger on refresh.
    if (sample && outcome) setAnswered((ids) => [...ids, entry.decision.id]);
    if (outcome) {
      setGone(null);
      setOutcomes((all) => [outcome, ...all]);
    } else {
      // This tab was out of date (re-audit R02): say what the other review decided.
      const subject = entry.subject;
      setGone({ subject, now: null });
      invoke<SubjectTimeline | null>('getSubjectTimeline', { subject }).then(
        (reply) => {
          const timeline = reply as SubjectTimeline | null;
          const now = (timeline?.items ?? []).filter((i) => i.state === 'current').map((i) => sentence(i.decision.choice));
          setGone((g) => (g?.subject === subject ? { subject, now } : g));
        },
        (error: unknown) => console.error('getSubjectTimeline failed', error),
      );
    }
    onReviewed();
  };

  const entries = queue.status === 'ready' ? queue.data.entries.filter((e) => !answered.includes(e.decision.id)) : [];
  return (
    <main className="review">
      <h1>Review</h1>
      <p className="quiet">Decisions that need a person, oldest first</p>
      <div className="outcomes" role="status">
        {gone && (
          <SectionMessage title={`Review changed: ${sentence(gone.subject)}`}>
            <p>The original review is no longer pending. The queue has been refreshed.</p>
            {gone.now && (
              <p>
                {gone.now.length === 0 ? (
                  'Nothing stands on it now.'
                ) : (
                  <>
                    What stands now: <strong>{gone.now.join(', ')}</strong>.
                  </>
                )}
              </p>
            )}
          </SectionMessage>
        )}
        {outcomes.map((o, i) => (
          <Outcome key={outcomes.length - i} outcome={o} sample={sample} />
        ))}
      </div>
      {queue.status === 'loading' && <Loading label="Loading the review queue" />}
      {queue.status === 'failed' && <Failed what="the review queue" retry={queue.retry} />}
      {queue.status === 'ready' && entries.length === 0 && <p>Nothing is waiting for review.</p>}
      <ul className="queue">
        {entries.map((e) => (
          <Entry key={JSON.stringify([e.decision.id, e.conflictsWith?.id, e.resume])} entry={e} refresh={onReviewed} onDone={(outcome) => done(e, outcome)} />
        ))}
      </ul>
    </main>
  );
};
