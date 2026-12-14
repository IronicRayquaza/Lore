'use client';
// The comments keep moving as you scroll; the page stays exactly where it was.
import { motion, useReducedMotion, useScroll, useTransform, type MotionValue } from 'framer-motion';
import { useRef } from 'react';
import { SectionHead } from '../section-head';
import { DECISIONS, longDate, type Decision } from '@/lib/ledger';

const COMMENTS = DECISIONS.filter((d) => d.source.kind === 'comment');
const LANES = [COMMENTS.filter((_, i) => i % 2 === 0), COMMENTS.filter((_, i) => i % 2 === 1)];

function Lane({ items, x }: { items: Decision[]; x: MotionValue<string> }) {
  return (
    <motion.ul style={{ x }} className="flex w-max gap-4">
      {items.map((d) => (
        <li key={d.id} className="w-[19rem] shrink-0 rounded-[10px] bg-[#1d1d2a] p-5 text-white md:w-[25rem]">
          <p className="text-sm text-lilac">
            {d.owner}, {longDate(d.date)}
          </p>
          <p className="mt-2 leading-snug">{d.quote}</p>
        </li>
      ))}
    </motion.ul>
  );
}

export function Problem() {
  const section = useRef<HTMLElement>(null);
  const still = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: section, offset: ['start end', 'end start'] });
  const near = useTransform(scrollYProgress, [0, 1], still ? ['-10%', '-10%'] : ['4%', '-26%']);
  const far = useTransform(scrollYProgress, [0, 1], still ? ['-4%', '-4%'] : ['-2%', '-18%']);

  return (
    <section ref={section} className="mt-20 overflow-hidden bg-ink py-16 text-white md:mt-28 md:py-20">
      <SectionHead className="gutter" title="Teams change their minds in comments, and the old page stays online.">
        <p>
          Someone writes a decision on a Confluence page. Two months later the team picks something else, in a comment on a
          Jira ticket. Nobody goes back to edit the page.
        </p>
        <p>
          The next person who opens that page has no way to tell that it is out of date. They plan their work around it, and
          so does the coding agent that reads it for them.
        </p>
      </SectionHead>

      <div className="relative mt-14 mb-6 md:mt-16">
        <div className="space-y-4" aria-hidden="true">
          <Lane items={LANES[0] as Decision[]} x={near} />
          <Lane items={LANES[1] as Decision[]} x={far} />
        </div>
        <div className="absolute -top-6 -bottom-6 left-[clamp(1.125rem,2.6vw,3rem)] flex w-[13rem] flex-col justify-between rounded-[12px] bg-white p-5 text-ink shadow-[0_0_0_14px_var(--color-ink)] md:w-[23rem] md:p-7">
          <div>
            <p className="text-sm text-quiet">Confluence page</p>
            <p className="display title-md mt-2">
              Where we store user sessions
            </p>
          </div>
          <p className="text-sm md:text-base">Last edited on 14 September 2026</p>
        </div>
      </div>
    </section>
  );
}
