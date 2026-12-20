// S06 (Member B): the empty Decision Map, with a button that loads the demo.
import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@forge/bridge';
import Button from '@atlaskit/button/new';
import SectionMessage from '@atlaskit/section-message';
import type { DemoStatus } from '../../../src/ui/map-types';

const NOTES = {
  exists:
    'This site already has a Jira project LUMEN or a Confluence space LUMENENG, maybe in the trash, so Lore stopped. Lore never changes existing projects or spaces. If you deleted an earlier demo, empty it from the Jira and Confluence trash, then try again.',
  forbidden:
    'You need permission to create Jira projects and Confluence spaces, and Lore must be installed in both. Ask a site admin to load the demo.',
};

const pause = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));

/** Shown while there are no decisions. `status` is null when it couldn't be loaded. */
export const NoDecisions = ({ status, onLoaded }: { status: DemoStatus | null; onLoaded: () => void }) => {
  const [latest, setLatest] = useState<DemoStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const now = latest ?? status;

  const load = async () => {
    setBusy(true);
    setFailed(false);
    try {
      let reply: DemoStatus;
      do {
        reply = (await invoke<DemoStatus>('loadDemo')) as DemoStatus;
        if (!open.current) return;
        setLatest(reply);
        if (reply.waitSeconds) await pause(reply.waitSeconds);
      } while (open.current && reply.phase === 'started' && !reply.problem);
      if (reply.phase === 'loaded') onLoaded();
    } catch (error) {
      console.error('loadDemo failed', error);
      setFailed(true);
    }
    setBusy(false);
  };

  if (now?.phase === 'loaded') {
    return now.reads ? (
      <SectionMessage title="Reading the demo content">
        <p>The first decisions appear here in a few minutes. This page updates by itself.</p>
      </SectionMessage>
    ) : (
      <SectionMessage appearance="warning" title="The demo content is ready, but nothing is reading it">
        <p>Finding decisions is turned off for this app. They appear here once it is turned on.</p>
      </SectionMessage>
    );
  }
  return (
    <>
      <SectionMessage title="No decisions yet">
        <p>Lore adds decisions here as it finds them in Confluence pages and Jira comments.</p>
      </SectionMessage>
      {now && now.phase !== 'unavailable' && (
        <section className="demo">
          <h2>Try it with demo content</h2>
          <p>
            Creates a Confluence space and a Jira project for Lumen Market, a made-up online shop, in your name. It
            takes about two minutes.
          </p>
          {busy ? (
            <>
              <progress value={now.done} max={now.total} aria-label="Loading demo content" />
              <p className="quiet" role="status">
                {now.done} of {now.total} created. Keep this page open.
              </p>
            </>
          ) : (
            <>
              {now.problem && (
                <SectionMessage appearance="warning" title="The demo can't be loaded">
                  <p>{NOTES[now.problem]}</p>
                </SectionMessage>
              )}
              {failed && (
                <SectionMessage appearance="error" title="Loading stopped">
                  <p>What was created is kept. Try again to carry on from there.</p>
                </SectionMessage>
              )}
              <Button appearance="primary" onClick={load}>
                {now.done > 0 ? 'Continue loading' : failed || now.problem ? 'Try again' : 'Load demo content'}
              </Button>
            </>
          )}
        </section>
      )}
    </>
  );
};
