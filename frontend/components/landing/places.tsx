'use client';
import { AnimatePresence, motion } from 'framer-motion';
import { useState, type ReactNode } from 'react';
import { along, listSubjects } from '@/lib/ledger';
import { SectionHead } from '../section-head';
import { StateLabel } from '../state-label';

function Place({ title, text, className = '', children }: { title: string; text: string; className?: string; children: ReactNode }) {
  return (
    <div className={className}>
      {children}
      <h3 className="display title-md mt-5">{title}</h3>
      <p className="mt-2 max-w-[46ch]">{text}</p>
    </div>
  );
}

function Confluence() {
  const [open, setOpen] = useState(true);
  return (
    <div className="rounded-[14px] bg-white p-6 md:min-h-[30rem] md:p-10">
      <p className="quote font-medium">ADR-001: Where we store user sessions</p>
      <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2">
        <span className="text-quiet">By Asha Rao</span>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex items-center gap-2 rounded-[7px] bg-ground py-1.5 pr-1.5 pl-3 font-display font-medium"
        >
          Decisions <StateLabel state="superseded" />
        </button>
      </div>
      <div className="mt-6 flex flex-col-reverse items-start gap-6 md:mt-9 md:flex-row-reverse md:justify-end md:gap-9">
        <motion.p layout="position" transition={{ duration: 0.4, ease: [0.22, 0.8, 0.24, 1] }} className="lead max-w-[46ch]">
          We need a place to keep user sessions now that we run more than one app server. We will store user sessions in our
          main Postgres database, in a table called sessions. We already run Postgres and know how to back it up, so there is
          nothing new to operate.
        </motion.p>
        <AnimatePresence initial={false} mode="popLayout">
          {open && (
            <motion.div
              className="w-full shrink-0 rounded-[12px] bg-ink p-6 text-white md:w-[23rem] md:p-8"
              initial={{ clipPath: 'inset(0 0 100% 0 round 12px)' }}
              animate={{ clipPath: 'inset(0 0 0% 0 round 12px)' }}
              exit={{ clipPath: 'inset(0 0 100% 0 round 12px)' }}
              transition={{ duration: 0.4, ease: [0.22, 0.8, 0.24, 1] }}
            >
              <p className="text-lilac">This page says</p>
              <p className="font-display text-xl font-medium line-through decoration-lilac-deep decoration-2">Postgres</p>
              <p className="mt-4 text-lilac">Replaced by</p>
              <p className="display title-md">Redis</p>
              <p className="mt-2">Decided 20 November 2026 by Ben Ortiz</p>
              <p className="mt-1 underline decoration-lilac-deep decoration-2 underline-offset-4">
                LUMEN-3: Checkout is slow at peak traffic
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

function Jira() {
  return (
    <div className="rounded-[14px] bg-lilac p-5 md:p-7">
      <p className="text-sm">LUMEN-1</p>
      <p className="title-sm">Add an index to the session table</p>
      <div className="mt-6 rounded-[10px] bg-white p-5">
        <p className="font-display font-medium">This work relies on</p>
        <p className="mt-3 flex flex-wrap items-center gap-2">
          Session storage: Postgres <StateLabel state="superseded" />
        </p>
        <p className="mt-4 border-t border-line pt-4">
          Replaced by <strong className="font-medium">Redis</strong>, decided 20 November 2026 by Ben Ortiz.
        </p>
      </div>
    </div>
  );
}

function MapPicture() {
  const rows = listSubjects().filter((s) => s.decisions.some((d) => d.relation === 'supersedes' || d.relation === 'contradicts'));
  return (
    <div className="space-y-2.5 rounded-l-[14px] bg-ink py-8 pl-6 md:py-12 md:pl-10" aria-hidden="true">
      {rows.map((s) => (
        <div key={s.name} className="flex items-center gap-5 text-white">
          <span className="w-[9.5rem] shrink-0 text-sm first-letter:uppercase md:w-[14rem] md:text-base">{s.name}</span>
          <motion.span
            className="relative h-9 grow md:h-11"
            initial="before"
            whileInView="after"
            viewport={{ once: true, amount: 0.6 }}
          >
            {s.decisions
              .filter((d) => d.relation !== 'refines' && d.relation !== 'reaffirms')
              .map((d, i) => (
                <motion.span
                  key={d.id}
                  className={`absolute rounded-[5px] ${d.state === 'superseded' ? 'bg-[#3a3a52]' : d.state === 'contested' ? 'hatch' : 'bg-lilac'} ${
                    s.contested ? (i === 0 ? 'top-0 h-[46%]' : 'bottom-0 h-[46%]') : 'inset-y-0'
                  }`}
                  style={{ left: `${along(d.date)}%`, right: `calc(${100 - (d.until ? along(d.until) : 100)}% + 3px)`, originX: 0 }}
                  variants={{ before: { scaleX: 0 }, after: { scaleX: 1 } }}
                  transition={{ duration: 0.8, delay: i * 0.4, ease: [0.22, 0.8, 0.24, 1] }}
                />
              ))}
          </motion.span>
        </div>
      ))}
    </div>
  );
}

function Rovo() {
  return (
    <div className="space-y-3">
      <p className="ml-auto w-fit max-w-[85%] rounded-[12px] bg-lilac px-5 py-4 font-display text-lg leading-snug font-medium">
        What&apos;s our call on session storage?
      </p>
      <div className="max-w-[94%] rounded-[12px] bg-white px-5 py-5">
        <p>
          <strong className="font-medium">Redis.</strong> Ben Ortiz decided this on 20 November 2026, because Postgres
          couldn&apos;t keep up with that many writes. It replaced the earlier choice, Postgres.
        </p>
        <p className="mt-3 underline decoration-lilac-deep decoration-2 underline-offset-4">
          LUMEN-3: Checkout is slow at peak traffic
        </p>
      </div>
    </div>
  );
}

function Agent() {
  return (
    <div className="rounded-[14px] bg-ink p-6 font-mono text-[0.9rem] leading-relaxed text-white md:p-9">
      <p>
        <span className="text-lilac">&gt; </span>Check this plan with Precedent before I build it: we&apos;ll keep user sessions in
        Postgres, add an index to the session table, and run a nightly cleanup job.
      </p>
      <p className="mt-6">This plan follows a decision that was replaced.</p>
      <p className="mt-3 text-lilac">Redis replaced Postgres on 20 November 2026, decided by Ben Ortiz in a comment on LUMEN-3.</p>
      <p className="mt-3">Two tickets rest on the old decision: LUMEN-1 and LUMEN-2.</p>
    </div>
  );
}

export function Places() {
  return (
    <section className="section">
      <SectionHead className="gutter" title="You see it where you already read and plan." />

      <div className="gutter mt-10 grid gap-x-8 gap-y-16 md:mt-14 md:grid-cols-12">
        <Place
          className="md:col-span-8"
          title="On a Confluence page"
          text="A label under the page title tells you whether its decisions still stand. Open it to see what replaced them, who decided that, and where."
        >
          <Confluence />
        </Place>
        <Place
          className="md:col-span-4 md:mt-40"
          title="On a Jira ticket"
          text="A panel lists the decisions the ticket depends on, and warns you when one of them has been replaced."
        >
          <Jira />
        </Place>
      </div>

      <div className="mt-20 grid items-end gap-x-8 gap-y-6 pl-[clamp(1.125rem,2.6vw,3rem)] md:mt-28 md:grid-cols-12">
        <div className="pr-5 md:col-span-3 md:pr-0">
          <h3 className="display title-md">On the Decision Map</h3>
          <p className="mt-2">
            One page in Confluence shows every subject your team has decided on, with its full history. This is also where
            people settle decisions that disagree.
          </p>
        </div>
        <div className="md:col-span-9">
          <MapPicture />
        </div>
      </div>

      <div className="gutter mt-20 grid gap-x-8 gap-y-16 md:mt-28 md:grid-cols-12">
        <Place
          className="md:col-span-4 md:col-start-2 md:mt-40"
          title="In a chat with Rovo"
          text="Ask Rovo, the assistant in Confluence and Jira, what your team decided. The answer comes with a link to the page or comment it came from."
        >
          <Rovo />
        </Place>
        <Place
          className="md:col-span-6 md:col-start-7"
          title="In your coding agent"
          text="Claude Code can check a plan against your team's decisions before it writes any code."
        >
          <Agent />
        </Place>
      </div>
    </section>
  );
}
