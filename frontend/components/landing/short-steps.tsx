'use client';
import { motion } from 'framer-motion';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { SectionHead } from '../section-head';

const EASE = [0.22, 0.8, 0.24, 1] as const;
const seen = { once: true, amount: 0.7 } as const;

/** Ben's comment, with the sentence that settles something marked. */
function Found() {
  return (
    <p className="font-display text-[clamp(1.2rem,1.5vw,1.9rem)] leading-[1.35] tracking-tight text-[#6b7089]">
      The session table is our busiest table at peak, and that is what slows checkout down.{' '}
      <motion.span
        className="bg-[linear-gradient(var(--color-lilac),var(--color-lilac))] bg-no-repeat [box-decoration-break:clone] px-1 text-ink"
        initial={{ backgroundSize: '0% 100%' }}
        whileInView={{ backgroundSize: '100% 100%' }}
        viewport={seen}
        transition={{ duration: 1.3, delay: 0.2, ease: EASE }}
      >
        We&apos;re moving the session store to Redis from next sprint.
      </motion.span>{' '}
      Postgres can&apos;t keep up with that many writes.
    </p>
  );
}

function Compared() {
  return (
    <motion.div
      className="space-y-2 font-display text-lg font-medium md:text-xl"
      initial="before"
      whileInView="after"
      viewport={seen}
    >
      <div className="w-[68%] rounded-[8px] bg-white px-4 py-4 text-quiet">Postgres, 14 September</div>
      <motion.div
        className="relative ml-auto w-[62%] overflow-hidden rounded-[8px] bg-lilac py-4 pr-4 pl-10"
        variants={{ before: { x: '60%' }, after: { x: '0%' } }}
        transition={{ duration: 0.9, ease: EASE }}
      >
        <span className="absolute bottom-0 left-0 size-7 bg-lilac-deep" style={{ clipPath: 'polygon(0 0, 100% 100%, 0 100%)' }} />
        Redis, 20 November
      </motion.div>
    </motion.div>
  );
}

function Marked() {
  return (
    <ul className="space-y-2">
      {['Add an index to the session table', 'Nightly job to clear expired sessions'].map((title, i) => (
        <motion.li
          key={title}
          className="relative overflow-hidden rounded-[8px] bg-white px-4 py-5"
          initial="before"
          whileInView="after"
          viewport={seen}
        >
          <span className="font-display text-lg font-medium">{title}</span>
          <motion.span
            className="absolute inset-y-0 right-0 flex items-center bg-ink px-4 font-display font-medium text-white"
            variants={{ before: { x: '101%' }, after: { x: '0%' } }}
            transition={{ duration: 0.6, delay: 0.3 + i * 0.15, ease: EASE }}
          >
            Check again
          </motion.span>
        </motion.li>
      ))}
    </ul>
  );
}

const STEPS: Array<{ text: string; picture: ReactNode }> = [
  {
    text: 'When someone writes or edits a Confluence page, or comments on a Jira ticket, Precedent looks for a decision in the text. It keeps the exact sentence, the date and the person.',
    picture: <Found />,
  },
  {
    text: 'It compares that decision with earlier ones on the same subject, and works out whether the new one replaces, adds to, confirms or disagrees with them.',
    picture: <Compared />,
  },
  {
    text: 'It marks what is out of date and lists the work that depends on it. When Precedent isn’t sure, it asks a person.',
    picture: <Marked />,
  },
];

export function ShortSteps() {
  return (
    <section className="gutter section pb-24 md:pb-32">
      <SectionHead title="It reads what your team writes and keeps track of what changed." />
      <ol className="mt-10 border-b border-line md:mt-14">
        {STEPS.map((s, i) => (
          <li key={s.text} className="grid gap-x-8 gap-y-5 border-t border-line py-9 md:grid-cols-12 md:items-center md:py-12">
            <p className="display title-lg text-lilac-deep md:col-span-1 md:self-start" aria-hidden="true">
              {i + 1}
            </p>
            <p className="lead md:col-span-5 md:self-start md:pt-1.5 md:pr-4">{s.text}</p>
            <div className="md:col-span-5 md:col-start-8">{s.picture}</div>
          </li>
        ))}
      </ol>
      <p className="mt-8 md:text-right">
        <Link href="/how-it-works" className="link title-sm">
          Read how it works and how to set it up
        </Link>
      </p>
    </section>
  );
}
