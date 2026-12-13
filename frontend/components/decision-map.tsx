'use client';
// Every subject as a strip of time: how long each decision stood, and what
// took over from it.
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { along, isMain, longDate, sentence, type Shown, type State, type Subject } from '@/lib/ledger';
import { StateLabel } from './state-label';

const MONTHS = [
  ['September', '2026-09-14'],
  ['October', '2026-10-01'],
  ['November', '2026-11-01'],
  ['December', '2026-12-01'],
] as const;

const EASE = [0.22, 0.8, 0.24, 1] as const;

export interface MapRow {
  subject: Subject;
  /** A plain name, when the subject's own name needs explaining. */
  name?: string;
  result?: string;
}

interface Props {
  rows: MapRow[];
  /** Every decision on a subject, with the work that depends on it. */
  full?: boolean;
  opened?: string;
  onKeep?: (decision: Shown) => void;
  onReject?: (decision: Shown) => void;
}

const STRIP: Record<State, string> = {
  current: 'bg-lilac',
  superseded: 'bg-white text-quiet',
  contested: 'hatch',
  review: 'bg-white',
  rejected: 'bg-white text-quiet',
};
const STRUCK = 'line-through decoration-lilac-deep decoration-2';

function Strip({ decision, index, half }: { decision: Shown; index: number; half: 'top' | 'bottom' | null }) {
  const left = along(decision.date);
  const right = decision.until ? along(decision.until) : 100;
  // Too short for its own name, so the name goes in front of it.
  const short = left > 84;
  const place = half === 'top' ? 'top-0 h-[calc(50%-2px)]' : half === 'bottom' ? 'bottom-0 h-[calc(50%-2px)]' : 'inset-y-0';
  const follows = decision.relation === 'supersedes';
  const struck = decision.state === 'superseded' ? STRUCK : '';
  const text = `font-display font-medium ${half ? 'text-sm' : 'text-sm md:text-base'}`;
  return (
    <>
      <motion.span
        className={`absolute block overflow-hidden rounded-[6px] ${place} ${STRIP[decision.state]}`}
        style={{ left: `${left}%`, right: `calc(${100 - right}% + ${decision.until ? 3 : 0}px)` }}
        variants={{ before: { clipPath: 'inset(0 100% 0 0)' }, after: { clipPath: 'inset(0 0% 0 0)' } }}
        transition={{ duration: 0.9, delay: index * 0.45, ease: EASE }}
      >
        {follows && (
          <span
            className="absolute bottom-0 left-0 size-[22px] bg-lilac-deep"
            style={{ clipPath: 'polygon(0 0, 100% 100%, 0 100%)' }}
          />
        )}
        {!short && (
          <span className={`absolute inset-y-0 left-0 flex max-w-full items-center pr-2 ${follows ? 'pl-7' : 'pl-3'} ${text}`}>
            <span className={`truncate ${decision.state === 'contested' ? 'rounded-[3px] bg-white px-1.5' : ''} ${struck}`}>
              {decision.choice}
            </span>
          </span>
        )}
      </motion.span>
      {short && (
        <span className={`absolute flex max-w-full items-center pr-3 ${place} ${text}`} style={{ right: `${100 - left}%`, width: `${left}%` }}>
          <span className={`ml-auto truncate ${struck}`}>{decision.choice}</span>
        </span>
      )}
    </>
  );
}

const WORDS = {
  new: null,
  supersedes: 'Replaced the earlier decision',
  refines: 'Added detail to the earlier decision',
  reaffirms: 'Confirmed the earlier decision',
  contradicts: 'Disagrees with the earlier decision',
} as const;

export function Work({ decision }: { decision: Shown }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-4">
      {!open && (
        <button type="button" className="link font-display font-medium" onClick={() => setOpen(true)}>
          Show the work that still depends on this
        </button>
      )}
      <div role="status">
        {open && decision.links.length === 0 && <p>We found no open work that depends on this decision.</p>}
        {open && decision.links.length > 0 && (
          <ul className="space-y-2">
            {decision.links.map((t) => (
              <li key={t.key} className="flex gap-3 rounded-[8px] bg-ground px-4 py-3">
                <span className="shrink-0 font-display font-medium">{t.key}</span>
                <span>{t.title}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Detail({ row, full, onKeep, onReject }: { row: MapRow } & Pick<Props, 'full' | 'onKeep' | 'onReject'>) {
  const shown = full ? row.subject.decisions : row.subject.decisions.filter(isMain);
  return (
    <div className="rounded-[14px] bg-white px-5 py-6 md:px-8 md:py-8">
      {row.result && <p className="display title-md mb-8 max-w-[52ch]">{row.result}</p>}
      <ol>
        {shown.map((d) => (
          <li key={d.id} className="grid gap-x-8 gap-y-3 border-t border-line py-6 first:border-0 first:pt-0 last:pb-0 md:grid-cols-12">
            <div className="md:col-span-3">
              <p className="font-display font-medium">{longDate(d.date)}</p>
              <p className="text-quiet">{d.owner}</p>
            </div>
            <div className="md:col-span-5">
              {full && WORDS[d.relation] && <p className="text-quiet">{WORDS[d.relation]}</p>}
              <p className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 title-sm">
                {d.choice} <StateLabel state={d.state} />
              </p>
              {full && d.state === 'superseded' && d.until && d.relation !== 'contradicts' && <Work decision={d} />}
              {d.state === 'contested' && onKeep && (
                <button type="button" className="btn-ink mt-2" onClick={() => onKeep(d)}>
                  <span>Keep this decision</span>
                </button>
              )}
              {d.state === 'review' && onKeep && onReject && (
                <div className="mt-2">
                  <p className="mb-3">Precedent isn&apos;t sure about this one. Is it a real decision?</p>
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                    <button type="button" className="btn-ink" onClick={() => onKeep(d)}>
                      <span>Yes, it is a decision</span>
                    </button>
                    <button type="button" className="link font-display font-medium" onClick={() => onReject(d)}>
                      No, leave it out
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="md:col-span-4">
              <p>&ldquo;{d.quote}&rdquo;</p>
              <p className="mt-2 text-sm text-quiet">
                {d.source.kind === 'page' ? 'Confluence page' : 'Comment on'} {d.source.title}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

const COLUMNS = 'md:grid-cols-[minmax(14rem,27%)_1fr_2rem] md:gap-x-6';

export function DecisionMap({ rows, full = false, opened, onKeep, onReject }: Props) {
  const [open, setOpen] = useState<string | null>(opened ?? null);
  const still = useReducedMotion();
  return (
    <div>
      <div className={`hidden pb-3 text-sm text-quiet md:grid ${COLUMNS}`} aria-hidden="true">
        <div className="relative col-start-2 h-5">
          {MONTHS.map(([name, date]) => (
            <span key={name} className="absolute" style={{ left: `${along(date)}%` }}>
              {name}
            </span>
          ))}
        </div>
      </div>
      <ul className="border-b border-line">
        {rows.map((row) => {
          const { subject } = row;
          const isOpen = open === subject.name;
          const main = subject.decisions.filter(isMain);
          const extra = subject.decisions.filter((d) => !isMain(d) && d.state !== 'rejected');
          const split = main.some((d) => d.relation === 'contradicts');
          return (
            <li key={subject.name} className="border-t border-line">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpen(isOpen ? null : subject.name)}
                className={`group grid w-full grid-cols-[1fr_2rem] items-center gap-y-3 py-4 text-left md:py-3 ${COLUMNS}`}
              >
                <span className="title-sm">
                  {row.name ?? sentence(subject.name)}
                </span>
                {/* The row starts its strips: a fully clipped strip never counts as in view. */}
                <motion.span
                  initial="before"
                  whileInView="after"
                  viewport={{ once: true, margin: '0px 0px -8% 0px' }}
                  className={`relative order-last col-span-2 block md:order-none md:col-span-1 ${split ? 'h-[76px]' : 'h-[52px]'}`}
                >
                  {main.map((d, i) => (
                    <Strip key={d.id} decision={d} index={i} half={split ? (i === 0 ? 'top' : 'bottom') : null} />
                  ))}
                  {extra.map((d) => (
                    <span
                      key={d.id}
                      title={`${longDate(d.date)}: ${d.choice}`}
                      className={`absolute bottom-0 h-3 w-[7px] md:inset-y-[10px] md:h-auto rounded-[2px] ${d.state === 'review' ? 'bg-white outline-2 outline-dashed outline-ink' : 'bg-ink'}`}
                      style={{ left: `${along(d.date)}%` }}
                    />
                  ))}
                </motion.span>
                <Plus
                  aria-hidden="true"
                  className={`justify-self-end transition-transform duration-500 ease-turn ${isOpen ? 'rotate-45' : 'group-hover:rotate-90'}`}
                />
              </button>
              <AnimatePresence initial={false}>
                {isOpen && (
                  <motion.div
                    initial={{ height: 0 }}
                    animate={{ height: 'auto' }}
                    exit={{ height: 0 }}
                    transition={{ duration: still ? 0 : 0.5, ease: EASE }}
                    className="overflow-hidden"
                  >
                    <div className="pt-1 pb-6">
                      <Detail row={row} full={full} onKeep={onKeep} onReject={onReject} />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
