'use client';
import { Search, X } from 'lucide-react';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { checkPlan, isMain, keep, listSubjects, longDate, matches, sentence, type Choices, type Finding, type Shown } from '@/lib/ledger';
import { ADD_LABEL, ADD_URL } from '@/lib/site';
import { Arrow } from '../arrow';
import { DecisionMap } from '../decision-map';
import { SectionHead } from '../section-head';
import { StateLabel } from '../state-label';

const FILTERS = [
  ['all', 'Show every subject', 'Press any subject to open it. Press it again to close it.'],
  [
    'contested',
    'Show decisions that disagree',
    'On these subjects, two people wrote different things. Open one, read both, and keep the decision you agree with.',
  ],
  [
    'review',
    'Show decisions waiting for a person',
    'Lore needs an answer on these. Open one and choose, or say whether it is a real decision.',
  ],
] as const;
type Filter = (typeof FILTERS)[number][0];

const KEY = [
  ['current', 'bg-lilac', 'This decision stands today.'],
  ['superseded', 'bg-white', 'A newer decision replaced this one.'],
  ['contested', 'hatch', 'Another decision says something different, and nobody has settled it yet.'],
  ['review', 'bg-white outline-2 outline-dashed outline-ink', 'Lore isn’t sure, so it is waiting for a person to confirm it.'],
] as const;

const TASKS = [
  ['#full-map', 'Look through the decisions', 'Open a subject to see what was decided first, what replaced it, and who wrote it.'],
  ['#settle', 'Settle a disagreement', 'Two people gave partners different limits. Choose the one that should stand.'],
  ['#check', 'Check a plan before you build it', 'Write what you want to build, and see whether the team has already decided against it.'],
] as const;

const PLANS = [
  'We’ll keep user sessions in Postgres, add an index to the session table, and clear out old sessions every night.',
  'We’ll take card payments through Stripe and update the order when a refund goes through.',
  'We’ll limit each partner to 100 requests a minute.',
  'Every service will write its logs as JSON.',
];

function FullMap({ choices, setChoices }: { choices: Choices; setChoices: (next: Choices) => void }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const all = listSubjects(choices);
  const counts = {
    all: all.length,
    contested: all.filter((s) => s.contested).length,
    review: all.filter((s) => s.contested || s.review).length,
  };
  const shown = all.filter(
    (s) => matches(s, query) && (filter === 'all' || s.contested || (filter === 'review' && s.review)),
  );

  return (
    <section className="gutter section" aria-labelledby="full-map">
      <SectionHead id="full-map" title="Every decision the team made, and what happened to it.">
        <p>
          Each row is one subject, and each strip shows how long a decision stood. Press a row to read the exact sentence,
          who wrote it and when. We opened the first one for you.
        </p>
      </SectionHead>

      <dl className="mt-10 grid gap-x-8 gap-y-4 border-y border-line py-6 md:mt-14 md:grid-cols-2">
        {KEY.map(([state, strip, meaning]) => (
          <div key={state} className="grid grid-cols-[3.5rem_1fr] items-center gap-x-4 gap-y-1 sm:grid-cols-[3.5rem_7rem_1fr]">
            <dt className="contents">
              <span className={`h-7 rounded-[5px] ${strip}`} aria-hidden="true" />
              <span>
                <StateLabel state={state} />
              </span>
            </dt>
            <dd className="col-start-2 sm:col-start-3">{meaning}</dd>
          </div>
        ))}
        <p className="flex items-center gap-4 md:col-span-2">
          <span className="flex h-7 w-14 shrink-0 justify-center rounded-[5px] bg-lilac py-1" aria-hidden="true">
            <span className="w-[7px] rounded-[2px] bg-ink" />
          </span>
          A black mark shows the day the team confirmed a decision or added to it.
        </p>
      </dl>

      <div className="mt-8 flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex w-full items-center gap-3 rounded-[10px] bg-white px-4 ring-2 ring-transparent transition-shadow focus-within:ring-ink lg:max-w-[27rem]">
          <Search aria-hidden="true" className="size-5 shrink-0" />
          <input
            type="search"
            aria-label="Search for a subject, such as payments"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search for a subject, such as payments"
            className="w-full min-w-0 bg-transparent py-3.5 outline-none placeholder:text-quiet"
          />
          {query && (
            <button type="button" aria-label="Clear the search" onClick={() => setQuery('')} className="-mr-1 shrink-0 p-1">
              <X className="size-5" />
            </button>
          )}
        </div>
        <div role="group" aria-label="What to show" className="flex flex-wrap gap-x-7 gap-y-2 font-display font-medium">
          {FILTERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
              className={`text-left ${filter === key ? 'link' : 'text-quiet hover:text-ink'}`}
            >
              {label} ({counts[key]})
            </button>
          ))}
        </div>
      </div>
      <p className="mt-5 text-quiet" role="status">
        {FILTERS.find(([key]) => key === filter)?.[2]}
      </p>

      <div className="mt-6">
        {shown.length > 0 ? (
          <DecisionMap
            full
            opened="session storage"
            rows={shown.map((subject) => ({ subject }))}
            onKeep={(d) => setChoices(keep(choices, d))}
            onReject={(d) => setChoices({ ...choices, [d.id]: 'reject' })}
          />
        ) : (
          <p className="title-md display py-12" role="status">
            {query.trim()
              ? 'No subject matches that. Try a broader word, such as search or payments.'
              : 'Nothing is waiting here. You have settled all of these.'}
          </p>
        )}
      </div>
    </section>
  );
}

function Settle({ choices, setChoices }: { choices: Choices; setChoices: (next: Choices) => void }) {
  const limit = listSubjects(choices).find((s) => s.name === 'public API rate limit');
  const sides = limit?.decisions.filter(isMain) ?? [];
  const settled = limit ? !limit.contested : false;
  return (
    <section className="mt-24 bg-ink py-20 text-white md:mt-32 md:py-28" aria-labelledby="settle">
      <SectionHead id="settle" className="gutter" title="When two decisions disagree, a person chooses.">
        <p>
          Ben wrote that partners can make 100 requests a minute. Dana told those partners they can make 600. Lore
          won&apos;t guess which one is right.
        </p>
        <p>
          Press the button under the one you think should stand. The map above and the plan check below will both follow your
          choice, and you can undo it.
        </p>
      </SectionHead>

      <div className="gutter mt-10 grid gap-3 md:mt-14 md:grid-cols-2">
        {sides.map((d) => {
          const lost = d.state === 'superseded' || d.state === 'rejected';
          return (
            <div
              key={d.id}
              className={`relative flex min-h-[18rem] flex-col justify-between gap-10 overflow-hidden rounded-[14px] p-6 text-ink transition-[background-color,clip-path] duration-700 ease-turn md:min-h-[23rem] md:p-8 ${
                lost ? 'bg-[#3a3a52] text-white' : settled ? 'bg-lilac' : 'bg-white'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <p>
                  {d.owner}, {longDate(d.date)}
                  <br />
                  {d.source.kind === 'page' ? 'Confluence page' : 'Comment on'} {d.source.title}
                </p>
                <StateLabel state={d.state} />
              </div>
              <div>
                <p className="display title-xl">
                  {d.choice.split(' ')[0]}
                </p>
                <p className="title-sm mt-1">requests a minute for each partner</p>
                <div className="mt-6 min-h-[3.6rem]">
                  {!settled && (
                    <button type="button" className="btn-ink" onClick={() => setChoices(keep(choices, d))}>
                      <span>Keep this decision</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="gutter mt-6 flex min-h-8 flex-wrap items-baseline gap-x-6 gap-y-2" role="status">
        {settled && (
          <>
            <p>You kept {sides.find((d) => d.state === 'current')?.choice}.</p>
            <a href="#check" className="link font-display font-medium">
              Check a plan against your choice
            </a>
            <button
              type="button"
              className="link font-display font-medium"
              onClick={() =>
                setChoices(Object.fromEntries(Object.entries(choices).filter(([id]) => !sides.some((d) => d.id === id))))
              }
            >
              Undo this choice
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function Answer({ finding }: { finding: Finding }) {
  const { verdict, old, now, tickets } = finding;
  const current = now.at(-1) as Shown;
  const name = sentence(finding.subject);
  return (
    <li className="border-t border-line py-7 first:border-0 first:pt-0">
      <p className="text-quiet">{name}</p>
      {verdict === 'replaced' && old && (
        <>
          <p className="display title-md mt-1">This plan follows a decision that was replaced.</p>
          <p className="title-sm mt-5 flex flex-col gap-1">
            <span className="text-quiet line-through decoration-lilac-deep decoration-2">{old.choice}</span>
            <span>{current.choice}</span>
          </p>
          <p className="mt-2">
            Decided by {current.owner} on {longDate(current.date)}. &ldquo;{current.quote}&rdquo;
          </p>
          {tickets.length > 0 && (
            <>
              <p className="mt-5 font-display font-medium">Work that still depends on the old decision</p>
              <ul className="mt-2 space-y-2">
                {tickets.map((t) => (
                  <li key={t.key} className="flex gap-3 rounded-[8px] bg-ground px-4 py-3">
                    <span className="shrink-0 font-display font-medium">{t.key}</span>
                    <span>{t.title}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {verdict === 'disagree' && (
        <>
          <p className="display title-md mt-1">The team has two decisions on this that disagree.</p>
          <p className="mt-4">Ask {now.map((d) => d.owner).join(' and ')} before you build on either one.</p>
          <ul className="mt-4 space-y-2">
            {now.map((d) => (
              <li key={d.id} className="rounded-[8px] bg-ground px-4 py-3">
                <span className="font-display font-medium">{d.choice}</span>, {d.owner} on {longDate(d.date)}
              </li>
            ))}
          </ul>
        </>
      )}
      {(verdict === 'fits' || verdict === 'related') && (
        <>
          <p className="display title-md mt-1">
            {verdict === 'fits' ? 'This matches the decision that stands today.' : 'The team has a decision on this.'}
          </p>
          <p className="mt-4">
            <strong className="font-display font-medium">{current.choice}</strong>, decided by {current.owner} on{' '}
            {longDate(current.date)}.
          </p>
        </>
      )}
    </li>
  );
}

function CheckPlan({ choices }: { choices: Choices }) {
  const [plan, setPlan] = useState(PLANS[0] as string);
  const [checked, setChecked] = useState<string | null>(null);
  // Derived, so settling a disagreement updates an answer already on screen.
  const findings = checked === null ? null : checkPlan(checked, choices);
  const subjects = listSubjects(choices).map((s) => s.name);
  const answer = useRef<HTMLDivElement>(null);
  const check = (text: string) => {
    setPlan(text);
    setChecked(text);
    // Small screens: the answer may be above or below what was pressed.
    requestAnimationFrame(() => answer.current?.scrollIntoView({ block: 'nearest' }));
  };
  return (
    <section className="gutter section" aria-labelledby="check">
      <SectionHead id="check" title="Write down a plan and see whether it goes against a decision.">
        <p>
          Write one or two sentences about something you want to build. Name the tool, the number or the rule you plan to use,
          because that is what gets compared with the decisions.
        </p>
      </SectionHead>
      {/* The box and the answer start level and, until there is an answer, end level too. */}
      <div className="mt-10 grid items-start gap-x-8 md:mt-14 md:grid-cols-12">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            check(plan);
          }}
        >
          <div className="md:col-span-12">
            <label htmlFor="plan" className="title-sm">
              Describe what you plan to build
            </label>
            <p id="plan-help" className="mt-1 text-quiet">
              We filled in an example. Check it as it is, or replace it with your own plan. The check looks for words from
              the sample decisions, so a plan that uses other words may find nothing.
            </p>
          </div>
          <textarea
            id="plan"
            aria-describedby="plan-help"
            value={plan}
            maxLength={2000}
            onChange={(event) => setPlan(event.target.value)}
            className="mt-4 block h-[11rem] w-full resize-none title-sm md:col-span-7 md:row-start-2 md:h-[19rem] lg:h-[16rem] rounded-[14px] bg-white p-5 ring-2 ring-transparent transition-shadow outline-none focus:ring-ink md:p-6"
          />
          <div className="mt-5 md:col-span-7 md:row-start-3">
            <button type="submit" className="btn-ink" disabled={!plan.trim()}>
              <span>Check this plan</span>
            </button>
          </div>
        </form>
        <div className="mt-8 md:col-span-5 md:col-start-8 md:row-span-3 md:row-start-2 md:mt-4 md:self-stretch" aria-live="polite">
          <div ref={answer} className={`scroll-my-24 md:sticky md:top-24 min-h-[16rem] md:min-h-[19rem] lg:min-h-[16rem] rounded-[14px] p-6 md:p-8 ${findings ? 'bg-white' : 'bg-lilac'}`}>
            {findings === null && (
              <>
                <p className="display title-md">The answer appears here once you check a plan.</p>
                <p className="mt-4">
                  It tells you whether your plan follows a decision that was replaced, what stands today and who decided it.
                  If tickets still depend on the old decision, it lists them too.
                </p>
              </>
            )}
            {findings?.length === 0 && (
              <>
                <p className="display title-md">None of the sample decisions cover this plan.</p>
                <p className="mt-4">
                  That doesn&apos;t mean the team approved it. Try naming a tool or a subject from the list, such as Stripe,
                  Postgres or logs.
                </p>
              </>
            )}
            {findings && findings.length > 0 && (
              <ul>
                {findings.map((f) => (
                  <Answer key={f.subject} finding={f} />
                ))}
              </ul>
            )}
          </div>
        </div>
        <div className="mt-10 md:col-span-7 md:row-start-4">
          <p className="title-sm">Or choose one of these plans to check it straight away</p>
          <ul className="mt-4">
            {PLANS.map((p) => (
              <li key={p} className="border-t border-line last:border-b">
                <button
                  type="button"
                  aria-pressed={checked === p}
                  onClick={() => check(p)}
                  className={`w-full py-3.5 text-left transition-[padding] duration-300 ease-turn hover:pl-3 ${checked === p ? 'pl-3 font-medium' : ''}`}
                >
                  {p}
                </button>
              </li>
            ))}
          </ul>
          <p className="title-sm mt-10">What the sample team has decided on</p>
          <p className="mt-2 text-quiet">
            A plan about anything else will find nothing. The team has decisions on {subjects.slice(0, -1).join(', ')} and{' '}
            {subjects.at(-1)}.
          </p>
        </div>
      </div>
    </section>
  );
}

export function Playground() {
  const [choices, setChoices] = useState<Choices>({});
  return (
    <>
      <section className="gutter pt-8 md:pt-14">
        <h1 className="display title-xl md:max-w-[26ch]">Try Lore on the decisions of a made-up online shop.</h1>
        <div className="mt-8 grid gap-x-8 gap-y-8 md:mt-12 md:grid-cols-12">
          <div className="lead space-y-4 md:col-span-5 md:pr-6">
            <p>
              Lumen Market&apos;s team wrote these decisions between September and December 2026. There are three things to
              try, in any order.
            </p>
            <p>Nothing you do here is saved. Reload the page whenever you want to start again.</p>
          </div>
          <ol className="border-b border-line md:col-span-7">
            {TASKS.map(([href, title, text], i) => (
              <li key={href} className="border-t border-line">
                <a href={href} className="group grid grid-cols-[2rem_1fr] gap-x-4 py-5">
                  <span className="title-sm text-lilac-deep" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span>
                    <span className="title-sm link group-hover:[text-underline-offset:0.12em]">{title}</span>
                    <span className="mt-1 block">{text}</span>
                  </span>
                </a>
              </li>
            ))}
          </ol>
        </div>
      </section>
      <FullMap choices={choices} setChoices={setChoices} />
      <Settle choices={choices} setChoices={setChoices} />
      <CheckPlan choices={choices} />
      <section className="gutter section pb-24 md:pb-32">
        <SectionHead title="The real app reads your own pages and comments.">
          <p>
            This playground runs in your browser with sample decisions. In Confluence and
            Jira, Lore uses an AI model to find the decisions your team writes, and links each one to its source.
          </p>
          <Link href={ADD_URL} className="btn mt-3">
            <span>{ADD_LABEL}</span>
            <Arrow />
          </Link>
        </SectionHead>
      </section>
    </>
  );
}
