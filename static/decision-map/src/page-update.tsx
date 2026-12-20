// The note for a page that still states a replaced decision (T23): first the
// draft, then, only when asked, a comment on the page as the signed-in person.
import React, { useState } from 'react';
import { invoke } from '@forge/bridge';
import Button from '@atlaskit/button/new';
import type { PageUpdate as Update, StalePage } from '../../../src/ui/map-types';
import { SourceLink } from './parts';

interface Props {
  subject: string;
  /** The decision that no longer stands. */
  decisionId: string;
  page: StalePage;
  sample: boolean;
}

export const PageUpdate = ({ subject, decisionId, page, sample }: Props) => {
  const [update, setUpdate] = useState<Update | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const call = async (resolver: 'draftPageUpdate' | 'postPageUpdate', failed: string) => {
    setBusy(true);
    setProblem(null);
    try {
      const found: unknown = await invoke<Update | null>(resolver, {
        subject, decisionId, pageAri: page.ari, previewId: update?.previewId,
      });
      // A resolver's null can arrive as undefined or {}: only a real draft counts.
      if (typeof found === 'object' && found !== null && 'draft' in found) {
        const next = found as Update;
        setUpdate(next);
        if (resolver === 'postPageUpdate' && !next.posted) {
          setProblem('The page or decision changed. Review the new draft before posting.');
        }
      } else {
        setUpdate(null);
        setProblem('This page no longer needs an update or the decision is unresolved.');
      }
    } catch (error) {
      console.error(`${resolver} failed`, error);
      setUpdate(null);
      setProblem(failed);
    }
    setBusy(false);
  };

  return (
    <div className="page-update">
      <SourceLink href={page.url}>{page.title}</SourceLink>
      {!update && (
        <Button spacing="compact" isLoading={busy} onClick={() => call('draftPageUpdate', "Couldn't write the draft. Try again.")}>
          Draft update
        </Button>
      )}
      {update && <p className="draft">{update.draft}</p>}
      {update && !update.posted && (
        <>
          <Button
            spacing="compact"
            appearance="primary"
            isLoading={busy}
            isDisabled={sample}
            onClick={() =>
              // A lost reply can hide a posted comment, so don't invite a blind retry.
              call('postPageUpdate', "Couldn't confirm the comment was posted. Check the page before trying again.")
            }
          >
            Post as comment
          </Button>
          <p className="quiet">
            {sample ? "Sample data can't be posted to the page." : 'Posts under your name. The page itself stays unchanged.'}
          </p>
        </>
      )}
      <div role="status">
        {update?.posted && (
          <p>
            Comment posted. <SourceLink href={update.commentUrl ?? page.url}>Open it</SourceLink>
          </p>
        )}
        {problem && <p className="problem">{problem}</p>}
      </div>
    </div>
  );
};
