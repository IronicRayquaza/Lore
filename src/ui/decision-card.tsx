// One decision with its state, in UI Kit. Shared by the Confluence popover and
// the Jira panel.
import React from 'react';
import { Heading, Inline, Link, Lozenge, SectionMessage, Stack, Strong, Text, User } from '@forge/react';
import type { Decision } from '../../packages/schema';
import { LOZENGES, longDate, ownerOf, type ShownDecision } from './format';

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

const SourceLine = ({ decision }: { decision: Decision }) => {
  const source = decision.sources.at(0);
  if (!source) return null;
  return (
    <Text>
      Source:{' '}
      <Link href={source.url} openNewTab>
        {source.title ?? 'Open the source'}
      </Link>
    </Text>
  );
};

/** A decision made somewhere else: what, when, who and where. */
const OtherDecision = ({ decision }: { decision: Decision }) => (
  <Stack space="space.050">
    <Text>
      <Strong>{decision.choice}</Strong>
    </Text>
    <Text>Decided {longDate(decision.validFrom)}</Text>
    <OwnerLine decision={decision} />
    <SourceLine decision={decision} />
  </Stack>
);

interface Props {
  item: ShownDecision;
  /** Goes before the choice: "This page says". */
  lead: string;
  /** Link to where the decision was found; off when that is the open page. */
  showSource?: boolean;
}

export const DecisionCard = ({ item, lead, showSource = false }: Props) => {
  const { label, appearance } = LOZENGES[item.state];
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center">
        <Heading size="small">{item.subject.charAt(0).toUpperCase() + item.subject.slice(1)}</Heading>
        <Lozenge appearance={appearance}>{label}</Lozenge>
      </Inline>
      <Stack space="space.050">
        <Text>
          {lead}: <Strong>{item.decision.choice}</Strong>
        </Text>
        <Text>Decided {longDate(item.decision.validFrom)}</Text>
        {item.state !== 'superseded' && <OwnerLine decision={item.decision} />}
        {showSource && <SourceLine decision={item.decision} />}
      </Stack>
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

export const SampleNote = () => (
  <Text size="small" color="color.text.subtle">
    Sample data: the decision ledger is not connected yet.
  </Text>
);

export const LoadFailed = ({ hint }: { hint: string }) => (
  <SectionMessage appearance="warning" title="Couldn't load the decisions">
    <Text>{hint}</Text>
  </SectionMessage>
);
