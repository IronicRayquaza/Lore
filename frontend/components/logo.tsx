/** A sheet with its corner turned. */
export function Mark({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 28" className={className} aria-hidden="true">
      <path d="M5 1h18a4 4 0 0 1 4 4v10L15 27H5a4 4 0 0 1-4-4V5a4 4 0 0 1 4-4z" fill="#0c0c14" />
      <path d="M27 15H18a3 3 0 0 0-3 3v9z" fill="#b7b7ed" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2.5 font-display text-[1.45rem] leading-none font-semibold tracking-[-0.045em]">
      <Mark className="size-7" />
      Precedent
    </span>
  );
}
