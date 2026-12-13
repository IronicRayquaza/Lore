import React from 'react';
import { router } from '@forge/bridge';
import Button from '@atlaskit/button/new';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import Spinner from '@atlaskit/spinner';
import type { DecisionState } from '../../../packages/schema';
import { LOZENGES } from '../../../src/ui/format';

const APPEARANCE = { danger: 'removed', warning: 'moved', success: 'success', neutral: 'default' } as const;

export const State = ({ state }: { state: DecisionState }) => (
  <Lozenge appearance={APPEARANCE[LOZENGES[state].appearance]}>{LOZENGES[state].label}</Lozenge>
);

/** Links inside a Forge page do nothing by themselves; the bridge opens them. */
export const SourceLink = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a
    href={href}
    onClick={(event) => {
      event.preventDefault();
      router.open(href).catch((error: unknown) => console.error('link failed', error));
    }}
  >
    {children}
  </a>
);

export const Loading = ({ label }: { label: string }) => (
  <div className="loading">
    <Spinner size="large" />
    <p role="status">{label}</p>
  </div>
);

export const Failed = ({ what, retry }: { what: string; retry: () => void }) => (
  <SectionMessage appearance="error" title={`Couldn't load ${what}`}>
    <Button onClick={retry}>Try again</Button>
  </SectionMessage>
);
