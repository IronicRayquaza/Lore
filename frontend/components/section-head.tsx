import type { ReactNode } from 'react';

/** Every section opens the same way: the heading on the left, what it means on the right. */
export function SectionHead({
  title,
  id,
  className = '',
  children,
}: {
  title: string;
  id?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={`grid gap-x-8 gap-y-5 md:grid-cols-12 ${className}`}>
      <h2 id={id} className={`display title-lg ${children ? 'md:col-span-7 md:pr-6' : 'md:col-span-9'}`}>
        {title}
      </h2>
      {children && <div className="lead space-y-4 md:col-span-5 md:pt-1">{children}</div>}
    </div>
  );
}
