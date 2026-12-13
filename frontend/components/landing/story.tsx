'use client';
// The text scrolls past; the scene beside it stays and changes with each date.
import { motion, useReducedMotion } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';
import { SectionHead } from '../section-head';
import { StateLabel } from '../state-label';

const STEPS = [
  {
    when: '14 September 2026',
    text: 'Asha Rao writes a Confluence page: user sessions will be stored in the Postgres database.',
  },
  {
    when: 'The weeks after',
    text: 'Two Jira tickets are based on that page. LUMEN-1 makes the session table faster. LUMEN-2 clears old sessions out of it every night.',
  },
  {
    when: '20 November 2026',
    text: 'Checkout is slow, and Ben Ortiz finds out why: Postgres can’t keep up with the sessions. In a comment on a third ticket, LUMEN-3, Ben writes that sessions are moving to Redis.',
  },
  {
    when: 'Today',
    text: 'Asha’s page still says Postgres. Both tickets are still open, for a table the team is about to stop using.',
  },
  {
    when: 'What Precedent does about it',
    text: 'Precedent reads Ben’s comment and connects it to Asha’s page. The page now shows that its decision was replaced, with a link to the comment, and both tickets are listed as work to check again.',
  },
];

const EASE = [0.22, 0.8, 0.24, 1] as const;

function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const watch = new ResizeObserver(() => setSize({ w: node.clientWidth, h: node.clientHeight }));
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  return [ref, size] as const;
}

function Ticket({ id, title, flagged }: { id: string; title: string; flagged: boolean }) {
  return (
    <div className="relative h-full overflow-hidden rounded-[10px] bg-white px-3 py-2 md:p-4">
      <p className="text-xs text-quiet md:text-sm">{id}</p>
      <p className="mt-0.5 font-display text-[0.78rem] leading-tight font-medium tracking-tight md:text-[clamp(1rem,1.3vw,1.6rem)]">{title}</p>
      <motion.p
        className="absolute inset-x-0 bottom-0 bg-ink px-3 py-1 font-display text-[0.7rem] font-medium text-white md:px-4 md:py-2.5 md:text-base"
        initial={false}
        animate={{ y: flagged ? '0%' : '101%' }}
        transition={{ duration: 0.5, delay: flagged ? 0.9 : 0, ease: EASE }}
      >
        Check this again
      </motion.p>
    </div>
  );
}

function Scene({ step }: { step: number }) {
  const [box, { w, h }] = useSize();
  const still = useReducedMotion();
  const move = { duration: still ? 0 : 0.8, ease: EASE };
  const solved = step === 4;

  // Paths between the pieces, in the same proportions as their boxes below.
  const toTicket = (y: number) =>
    `M ${w * 0.48} ${h * 0.3} C ${w * 0.56} ${h * 0.3}, ${w * 0.52} ${h * y}, ${w * 0.6} ${h * y}`;
  const toComment = `M ${w * 0.4} ${h * 0.68} C ${w * 0.4} ${h * 0.6}, ${w * 0.24} ${h * 0.62}, ${w * 0.24} ${h * 0.54}`;

  return (
    <div ref={box} className="relative h-full w-full overflow-hidden rounded-[14px] bg-lilac">
      {w > 0 && (
        <svg className="absolute inset-0 h-full w-full" fill="none" strokeWidth="3" aria-hidden="true">
          {[0.2, 0.46].map((y) => (
            <motion.path
              key={y}
              d={toTicket(y)}
              stroke="#0c0c14"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: step >= 1 ? 1 : 0 }}
              transition={move}
              style={{ opacity: step >= 1 ? 1 : 0 }}
            />
          ))}
          <motion.path
            d={toComment}
            stroke="#0c0c14"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: solved ? 1 : 0 }}
            transition={move}
            style={{ opacity: solved ? 1 : 0 }}
          />
        </svg>
      )}

      {/* Asha's page */}
      <motion.div
        className="absolute top-[7%] left-[4%] h-[47%] w-[44%] [--corner:30px] md:[--corner:64px]"
        initial={false}
        animate={{ rotate: step === 0 ? -1.5 : 0 }}
        transition={move}
      >
        <div
          className="flex h-full flex-col rounded-[10px] bg-white p-3 transition-[clip-path] duration-700 ease-turn md:p-6"
          style={{
            clipPath: solved
              ? 'polygon(0 0, 100% 0, 100% calc(100% - var(--corner)), calc(100% - var(--corner)) 100%, 0 100%)'
              : 'polygon(0 0, 100% 0, 100% 100%, 100% 100%, 0 100%)',
          }}
        >
          <p className="text-xs text-quiet md:text-sm">Confluence page, by Asha Rao</p>
          <p className="mt-1 font-display text-sm leading-tight font-medium tracking-tight md:text-[clamp(1.2rem,1.65vw,2.1rem)]">
            Where we store user sessions
          </p>
          <div className="mt-2 h-7 overflow-hidden md:mt-3">
            <motion.div initial={false} animate={{ y: solved ? 0 : -32 }} transition={{ ...move, delay: solved ? 0.5 : 0 }}>
              <StateLabel state="superseded" />
            </motion.div>
          </div>
          <p className="mt-auto max-w-[26ch] pr-4 text-[0.7rem] leading-snug md:pr-0 md:text-[clamp(1rem,1.2vw,1.5rem)]">
            We will store user sessions in our main{' '}
            <span className={solved ? 'line-through decoration-lilac-deep decoration-[3px]' : ''}>Postgres database</span>.
          </p>
        </div>
        <motion.span
          className="absolute right-0 bottom-0 size-(--corner) origin-bottom-right bg-lilac-deep"
          style={{ clipPath: 'polygon(0 0, 100% 0, 0 100%)' }}
          initial={false}
          animate={{ scale: solved ? 1 : 0 }}
          transition={{ duration: still ? 0 : 0.7, ease: EASE }}
        />
      </motion.div>

      {/* The tickets that follow it */}
      {[
        { id: 'LUMEN-1', title: 'Add an index to the session table', top: '8%' },
        { id: 'LUMEN-2', title: 'Nightly job to clear expired sessions', top: '34%' },
      ].map((t, i) => (
        <motion.div
          key={t.id}
          className="absolute left-[54%] h-[23%] w-[43%] md:left-[60%] md:w-[36%]"
          style={{ top: t.top }}
          initial={false}
          animate={{ x: step >= 1 ? '0%' : '125%' }}
          transition={{ ...move, delay: step === 1 ? i * 0.12 : 0 }}
        >
          <Ticket id={t.id} title={t.title} flagged={solved} />
        </motion.div>
      ))}

      {/* Ben's comment */}
      <motion.div
        className="absolute right-[4%] bottom-[6%] left-[18%] h-[26%] rounded-[10px] bg-ink p-3 text-white md:p-5"
        initial={false}
        animate={{ y: step >= 2 ? '0%' : '140%' }}
        transition={move}
      >
        <p className="text-xs text-lilac md:text-sm">Ben Ortiz, in a comment on LUMEN-3: Checkout is slow at peak traffic</p>
        <p className="mt-1.5 font-display text-sm leading-tight font-medium tracking-tight md:text-[clamp(1.35rem,1.95vw,2.5rem)]">
          We’re moving the session store to Redis from next sprint.
        </p>
      </motion.div>
    </div>
  );
}

export function Story() {
  const [step, setStep] = useState(0);
  const items = useRef<Array<HTMLLIElement | null>>([]);

  useEffect(() => {
    const watch = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setStep(items.current.indexOf(entry.target as HTMLLIElement));
        }
      },
      { rootMargin: '-58% 0px -40% 0px' },
    );
    items.current.forEach((node) => node && watch.observe(node));
    return () => watch.disconnect();
  }, []);

  return (
    <section className="gutter section">
      <SectionHead title="Here is how one comment made a page and two tickets out of date.">
        <p>
          Lumen Market is an online shop we made up to test Precedent. Its team needed a place to keep user sessions, the
          record of who is signed in.
        </p>
      </SectionHead>

      <div className="mt-10 md:mt-14 md:grid md:grid-cols-12 md:gap-x-8">
        <div className="sticky top-[72px] z-10 -mx-[clamp(1.125rem,2.6vw,3rem)] h-[52svh] bg-ground p-3 md:top-[84px] md:order-2 md:col-span-8 md:mx-0 md:h-[calc(100svh-108px)] md:max-h-[56rem] md:p-0">
          <Scene step={step} />
        </div>
        <ol className="md:col-span-4">
          {STEPS.map((s, i) => (
            <li
              key={s.when}
              ref={(node) => {
                items.current[i] = node;
              }}
              className="flex min-h-[46svh] flex-col justify-center py-8 md:min-h-[92svh]"
            >
              <p
                className={`display title-md transition-colors duration-500 ${step === i ? 'text-ink' : 'text-[#8d93ad]'}`}
              >
                {s.when}
              </p>
              <p className="lead mt-4 max-w-[38ch]">{s.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
