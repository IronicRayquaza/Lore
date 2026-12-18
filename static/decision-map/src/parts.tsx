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

/**
 * Catches a render error in one view, so the Map never goes blank: it says
 * so and offers a reload, which fetches everything again.
 */
export class Recover extends React.Component<{ what: string; children: React.ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  componentDidCatch(error: unknown) {
    console.error(`${this.props.what} failed to show`, error);
  }
  render() {
    if (!this.state.broken) return this.props.children;
    return (
      <SectionMessage appearance="error" title={`Couldn't show ${this.props.what}`}>
        <p>Something changed while this tab was open. Reload to see the latest.</p>
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </SectionMessage>
    );
  }
}
