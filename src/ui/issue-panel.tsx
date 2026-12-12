// M6 Jira issue panel (Member B, T16), in UI Kit: the decisions a work item
// relies on, found through the pages that mention it, and those made in its
// own comments.
import React from 'react';
import ForgeReconciler, { Heading, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { DecisionCard, LoadFailed, SampleNote } from './decision-card';
import type { IssueDecisions, ShownDecision } from './format';
import { useDecisions } from './use-decisions';

const Group = ({ title, lead, items }: { title: string; lead: string; items: ShownDecision[] }) =>
  items.length === 0 ? null : (
    <Stack space="space.200">
      <Heading size="medium">{title}</Heading>
      {items.map((item) => (
        <DecisionCard key={item.decision.id} item={item} lead={lead} showSource />
      ))}
    </Stack>
  );

const App = () => {
  const { data, failed } = useDecisions<IssueDecisions>('getIssueDecisions');
  if (failed) return <LoadFailed hint="Reload the page to try again." />;
  if (!data) return <Spinner label="Loading decisions" />;
  const { reliesOn, madeHere, linksChecked, sample } = data;
  return (
    <Stack space="space.300">
      {!linksChecked && (
        <SectionMessage appearance="warning" title="Couldn't check linked pages">
          <Text>Decisions on Confluence pages that mention this work item may be missing.</Text>
        </SectionMessage>
      )}
      {linksChecked && reliesOn.length + madeHere.length === 0 && (
        <Text>Precedent found no decisions for this work item.</Text>
      )}
      <Group title="This work relies on" lead="Decision" items={reliesOn} />
      <Group title="Decided in this work item" lead="Decision" items={madeHere} />
      {sample && <SampleNote />}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
