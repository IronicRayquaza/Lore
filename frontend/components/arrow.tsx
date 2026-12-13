import { ArrowUpRight } from 'lucide-react';

/** The round arrow at the end of a button that takes you somewhere. */
export function Arrow() {
  return (
    <span className="btn-arrow" aria-hidden="true">
      <ArrowUpRight strokeWidth={2.25} />
      <ArrowUpRight strokeWidth={2.25} />
    </span>
  );
}
