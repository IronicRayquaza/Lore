// M6 Confluence badge popover (Member B, T12), in UI Kit.
import React from 'react';
import ForgeReconciler, { Box, SectionMessage, Stack, Text } from '@forge/react';
import { DecisionCard, LoadFailed, LoadingDecisions, SampleNote } from './decision-card';
import type { PageDecisions } from './format';
import { useDecisions } from './use-decisions';

const App = () => {
  const { data, failed, retry } = useDecisions<PageDecisions>('getPageDecisions');
  if (!data) return <Box padding="space.200">{failed ? <LoadFailed retry={retry} /> : <LoadingDecisions />}</Box>;
  return (
    <Box padding="space.200">
      <Stack space="space.300">
        {data.unverified && (
          <SectionMessage appearance="information" title="Lore hasn't checked the latest version of this page yet">
            <Text>Until it does, nothing from this page shows as current. Warnings about older decisions stay.</Text>
          </SectionMessage>
        )}
        {data.items.length === 0 && !data.unverified && <Text>Lore found no decisions on this page.</Text>}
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
