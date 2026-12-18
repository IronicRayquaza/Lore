import Link from 'next/link';
import { listSubjects } from '@/lib/ledger';
import { DecisionMap } from '../decision-map';
import { SectionHead } from '../section-head';
import { StateLabel } from '../state-label';

/** The app's own labels, in plain words. */
const LABELS = [
  ['current', 'This decision stands today.'],
  ['superseded', 'A newer decision replaced this one.'],
  ['contested', 'Two decisions disagree, and nobody has settled it yet.'],
] as const;

const PICKED = [
  {
    subject: 'session storage',
    name: 'Where user sessions are stored',
    result: 'The second decision replaced the first. Two tickets need another look.',
  },
  {
    subject: 'payment provider',
    name: 'Which company handles card payments',
    result: 'The second decision replaced the first, because European cards cost about a third less.',
  },
  {
    subject: 'release schedule',
    name: 'How often new versions are released',
    result: 'The second decision replaced the first, because small releases are easier to fix.',
  },
  {
    subject: 'public API rate limit',
    name: 'How many requests partners can make',
    result: 'These two disagree, and nobody has settled it. Lore marks both as Contested and asks the team to choose.',
  },
];

export function SmallMap() {
  const all = listSubjects();
  const rows = PICKED.flatMap(({ subject, name, result }) => {
    const found = all.find((s) => s.name === subject);
    if (!found) return [];
    // Only the decisions that changed something; the playground has the rest.
    const decisions = found.decisions.filter((d) => d.relation !== 'refines' && d.relation !== 'reaffirms');
    return [{ subject: { ...found, decisions }, name, result }];
  });
  return (
    <section className="gutter section">
      <SectionHead className="mb-10 md:mb-14" title="Pick a subject and see how the decision changed.">
        <p>
          These are the sample decisions from Lumen Market. Choose one to see what was decided first, what replaced it, and
          who wrote it.
        </p>
      </SectionHead>
      <ul className="mb-6 flex flex-col gap-x-9 gap-y-3 md:flex-row md:flex-wrap">
        {LABELS.map(([state, text]) => (
          <li key={state} className="flex items-center gap-3">
            <span className="shrink-0">
              <StateLabel state={state} />
            </span>
            {text}
          </li>
        ))}
      </ul>
      <DecisionMap rows={rows} />
      <p className="mt-8 md:text-right">
        <Link href="/playground" className="link title-sm">
          Open the full map in the playground
        </Link>
      </p>
    </section>
  );
}
