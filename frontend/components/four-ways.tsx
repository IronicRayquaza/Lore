'use client';
// The four ways a new decision can meet an earlier one, drawn as the same
// strips of time the Decision Map uses.
import { motion } from 'framer-motion';
import type { ReactNode } from 'react';

const EASE = [0.22, 0.8, 0.24, 1] as const;

function Grow({ className, delay = 0, children }: { className: string; delay?: number; children?: ReactNode }) {
  return (
    <motion.div
      className={`absolute flex items-center overflow-hidden rounded-[8px] px-4 font-display font-medium md:text-lg ${className}`}
      variants={{ before: { clipPath: 'inset(0 100% 0 0)' }, after: { clipPath: 'inset(0 0% 0 0)' } }}
      transition={{ duration: 0.8, delay, ease: EASE }}
    >
      {children}
    </motion.div>
  );
}

const WAYS: Array<{ title: string; text: string; picture: ReactNode }> = [
  {
    title: 'It replaces it',
    text: 'Card payments move from Stripe to Adyen. The Stripe decision no longer stands.',
    picture: (
      <>
        <Grow className="inset-y-0 left-0 w-[56%] bg-white text-quiet">
          <span className="line-through decoration-lilac-deep decoration-2">Stripe</span>
        </Grow>
        <Grow className="inset-y-0 right-0 left-[calc(56%+4px)] bg-lilac pl-10" delay={0.5}>
          <span className="absolute bottom-0 left-0 size-7 bg-lilac-deep" style={{ clipPath: 'polygon(0 0, 100% 100%, 0 100%)' }} />
          Adyen
        </Grow>
      </>
    ),
  },
  {
    title: 'It adds detail to it',
    text: 'After the move to Redis, the team agrees that sessions end after 30 minutes without activity. Both decisions stand.',
    picture: (
      <>
        <Grow className="inset-y-0 right-0 left-0 bg-lilac">Redis</Grow>
        <Grow className="inset-y-2.5 right-2.5 left-[46%] rounded-[5px] bg-ink text-white" delay={0.5}>
          Sessions end after 30 minutes
        </Grow>
      </>
    ),
  },
  {
    title: 'It confirms it',
    text: 'Stripe offers a discount and the team says no. Adyen still stands.',
    picture: (
      <>
        <Grow className="inset-y-0 right-0 left-0 bg-lilac">Adyen</Grow>
        <Grow className="inset-y-2.5 left-[72%] w-2 rounded-[2px] bg-ink px-0!" delay={0.6} />
        <Grow className="inset-y-0 left-[73%]" delay={0.7}>
          Still Adyen
        </Grow>
      </>
    ),
  },
  {
    title: 'It disagrees with it',
    text: 'One page says to keep orders for 7 years. A later comment says 2 years. Both stay marked until someone settles it.',
    picture: (
      <>
        <Grow className="hatch top-0 right-0 left-0 h-[calc(50%-2px)]">
          <span className="rounded-[4px] bg-white px-2 text-base">7 years</span>
        </Grow>
        <Grow className="hatch right-0 bottom-0 left-[48%] h-[calc(50%-2px)]" delay={0.5}>
          <span className="rounded-[4px] bg-white px-2 text-base">2 years</span>
        </Grow>
      </>
    ),
  },
];

export function FourWays() {
  return (
    <ul className="border-b border-line">
      {WAYS.map((way) => (
        <li key={way.title} className="grid items-center gap-x-8 gap-y-4 border-t border-line py-8 md:grid-cols-12">
          <h3 className="display title-md md:col-span-3">{way.title}</h3>
          {/* The row starts the drawing: a fully clipped strip never counts as in view. */}
          <motion.div
            className="relative h-[84px] md:col-span-5"
            initial="before"
            whileInView="after"
            viewport={{ once: true, amount: 0.8 }}
          >
            {way.picture}
          </motion.div>
          <p className="lead md:col-span-4">{way.text}</p>
        </li>
      ))}
    </ul>
  );
}
