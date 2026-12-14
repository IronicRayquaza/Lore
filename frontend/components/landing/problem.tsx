// Three subjects from the sample team: what the page still says, and what a later comment decided.
import { SectionHead } from '../section-head';
import { DECISIONS, longDate } from '@/lib/ledger';

const PICKED = [
  { id: 'payments-adyen', subject: 'Card payments', before: 'Stripe', after: 'Adyen' },
  { id: 'release-on-merge', subject: 'New releases', before: 'Every Thursday', after: 'After every merged change' },
  { id: 'search-opensearch', subject: 'Product search', before: 'Postgres', after: 'OpenSearch' },
];

const ROWS = PICKED.flatMap((row) => {
  const later = DECISIONS.find((d) => d.id === row.id);
  const page = DECISIONS.find((d) => d.id === later?.target);
  return later && page ? [{ ...row, wrote: page.date, changed: later.date }] : [];
});

const COLUMNS = 'grid grid-cols-2 gap-x-8 md:grid-cols-12';
const SAYS = 'The page still says';
const DECIDED = 'A later comment says';

function Choice({ label, text, date, old = false }: { label: string; text: string; date: string; old?: boolean }) {
  return (
    <div className={old ? 'text-white/60 md:col-span-4' : 'md:col-span-5'}>
      <p className="mb-1 text-sm text-lilac md:sr-only">{label}</p>
      <p className="lead">{text}</p>
      <p className="text-sm text-white/60">{longDate(date)}</p>
    </div>
  );
}

export function Problem() {
  return (
    <section className="gutter mt-20 bg-ink py-16 text-white md:mt-28 md:py-20">
      <SectionHead title="Teams change their minds in comments, and the old page stays online.">
        <p>
          A decision starts on a Confluence page. Later, the team changes it in a Jira comment, and nobody updates the page.
        </p>
        <p>The next person or coding agent to read that page follows the old decision.</p>
      </SectionHead>

      <div className={`${COLUMNS} mt-12 hidden pb-3 text-sm text-lilac md:grid`} aria-hidden="true">
        <p className="md:col-span-4 md:col-start-4">{SAYS}</p>
        <p className="md:col-span-5">{DECIDED}</p>
      </div>
      <ul className="mt-10 border-b border-white/20 md:mt-0">
        {ROWS.map((row) => (
          <li key={row.id} className={`${COLUMNS} gap-y-3 border-t border-white/20 py-5`}>
            <p className="lead col-span-2 md:col-span-3">{row.subject}</p>
            <Choice old label={SAYS} text={row.before} date={row.wrote} />
            <Choice label={DECIDED} text={row.after} date={row.changed} />
          </li>
        ))}
      </ul>
    </section>
  );
}
