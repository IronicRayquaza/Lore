/** The Lore fox, from public/lore-mark.svg. */
export function Mark({ className = '' }: { className?: string }) {
  return <img src="/lore-mark.svg" alt="" width={128} height={153} className={className} />;
}

export function Logo() {
  return (
    <span className="flex items-center gap-2 font-display text-[1.45rem] leading-none font-semibold tracking-[-0.045em]">
      <Mark className="h-7 w-auto" />
      Lore
    </span>
  );
}
