// M6 Confluence badge popover (Member B, T12), in UI Kit.
import React, { useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import ForgeReconciler, {
  Box,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  User,
} from '@forge/react';
import type { Decision } from '../../packages/schema';
import { LOZENGES, longDate, ownerOf, type PageDecision, type PageDecisions } from './byline-format';

const OwnerLine = ({ decision }: { decision: Decision }) => {
  const owner = ownerOf(decision);
  if (!owner) return <Text>Owner: not recorded</Text>;
  if ('name' in owner) return <Text>Owner: {owner.name}</Text>;
  return (
    <Text>
      Owner: <User accountId={owner.accountId} />
    </Text>
  );
};

/** A decision made somewhere else: what, when, who and where. */
const OtherDecision = ({ decision }: { decision: Decision }) => {
  const source = decision.sources.at(0);
  return (
    <Stack space="space.050">
      <Text>
        <Strong>{decision.choice}</Strong>
      </Text>
      <Text>Decided {longDate(decision.validFrom)}</Text>
      <OwnerLine decision={decision} />
      {source && (
        <Text>
          Source:{' '}
          <Link href={source.url} openNewTab>
            {source.title ?? 'Open the source'}
          </Link>
        </Text>
      )}
    </Stack>
  );
};

const Item = ({ item }: { item: PageDecision }) => {
  const { label, appearance } = LOZENGES[item.state];
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center">
        <Heading size="small">{item.subject.charAt(0).toUpperCase() + item.subject.slice(1)}</Heading>
        <Lozenge appearance={appearance}>{label}</Lozenge>
      </Inline>
      <Text>
        This page says: <Strong>{item.decision.choice}</Strong>
      </Text>
      {item.state === 'superseded' ? (
        <Text>Decided {longDate(item.decision.validFrom)}</Text>
      ) : (
        <Stack space="space.050">
          <Text>Decided {longDate(item.decision.validFrom)}</Text>
          <OwnerLine decision={item.decision} />
        </Stack>
      )}
      {item.supersededBy && (
        <SectionMessage appearance="error" title="Replaced by">
          <OtherDecision decision={item.supersededBy} />
          {item.replacedAgain && <Text>This one has since been replaced too.</Text>}
        </SectionMessage>
      )}
      {item.rivals.map((rival) => (
        <SectionMessage key={rival.id} appearance="warning" title="Contradicted by">
          <OtherDecision decision={rival} />
        </SectionMessage>
      ))}
      {item.state === 'pending-review' && <Text>Waiting for its owner to confirm it.</Text>}
    </Stack>
  );
};

const App = () => {
  const [data, setData] = useState<PageDecisions | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    invoke<PageDecisions>('getPageDecisions').then((reply) => setData(reply as PageDecisions), (error) => {
      console.error('byline: popover failed', error);
      setFailed(true);
    });
  }, []);

  if (failed) {
    return (
      <SectionMessage appearance="warning" title="Couldn't load the decisions">
        <Text>Close this and try again.</Text>
      </SectionMessage>
    );
  }
  if (!data) return <Spinner label="Loading decisions" />;
  return (
    <Box padding="space.200">
      <Stack space="space.300">
        {data.items.length === 0 && <Text>Precedent found no decisions on this page.</Text>}
        {data.items.map((item) => (
          <Item key={item.decision.id} item={item} />
        ))}
        {data.sample && (
          <Text size="small" color="color.text.subtle">
            Sample data: the decision ledger is not connected yet.
          </Text>
        )}
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
