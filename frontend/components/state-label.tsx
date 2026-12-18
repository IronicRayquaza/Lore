import type { State } from '@/lib/ledger';

const LOOK: Record<State, { text: string; look: string }> = {
  current: { text: 'Current', look: 'bg-ink text-white' },
  superseded: { text: 'Superseded', look: 'bg-lilac-pale text-ink' },
  contested: { text: 'Contested', look: 'hatch text-ink' },
  review: { text: 'In review', look: 'bg-white text-ink outline-2 -outline-offset-2 outline-dashed outline-lilac-deep' },
  rejected: { text: 'Rejected', look: 'bg-ground text-quiet' },
};

/** The same words the app uses. */
export function StateLabel({ state }: { state: State }) {
  const { text, look } = LOOK[state];
  return (
    <span
      className={`inline-block rounded-[5px] font-display text-sm leading-none font-medium tracking-normal ${state === 'contested' ? 'p-1' : 'px-2 py-1.5'} ${look}`}
    >
      {state === 'contested' ? <span className="block rounded-[3px] bg-white px-1.5 py-0.5">{text}</span> : text}
    </span>
  );
}
