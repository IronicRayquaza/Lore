// M6 Confluence badge popover (Member B, T12), in UI Kit.
import React from 'react';
import ForgeReconciler, { Box, Spinner, Stack, Text } from '@forge/react';
import { DecisionCard, LoadFailed, SampleNote } from './decision-card';
import type { PageDecisions } from './format';
import { useDecisions } from './use-decisions';

const App = () => {
  const { data, failed } = useDecisions<PageDecisions>('getPageDecisions');
  if (failed) return <LoadFailed hint="Close this and try again." />;
  if (!data) return <Spinner label="Loading decisions" />;
  return (
    <Box padding="space.200">
      <Stack space="space.300">
        {data.items.length === 0 && <Text>Precedent found no decisions on this page.</Text>}
        {data.items.map((item) => (
          <DecisionCard key={item.decision.id} item={item} lead="This page says" />
        ))}
        {data.sample && <SampleNote />}
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
