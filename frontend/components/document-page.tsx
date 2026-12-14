import Link from 'next/link';
import type { ReactNode } from 'react';
import { HELP_URL } from '@/lib/site';

export type Entry = readonly [title: string, body: ReactNode];

/** A page people look things up in: the question on the left, the answer on the right. */
export function DocumentPage({
  title,
  intro,
  updated,
  entries,
  other,
}: {
  title: string;
  intro: string;
  updated: string;
  entries: readonly Entry[];
  other: { href: string; label: string };
}) {
  return (
    <>
      <section className="gutter grid gap-x-8 gap-y-7 pt-8 md:grid-cols-12 md:pt-14">
        <h1 className="display title-xl md:col-span-12 md:max-w-[26ch]">{title}</h1>
        <div className="md:col-span-5 md:col-start-8">
          <p className="lead">{intro}</p>
          <p className="mt-4 text-quiet">Last updated {updated}</p>
        </div>
      </section>
      <div className="gutter section pb-24 md:pb-32">
        <div className="border-b border-line">
          {entries.map(([heading, body]) => (
            <section key={heading} className="grid gap-x-8 gap-y-3 border-t border-line py-7 md:grid-cols-12 md:py-9">
              <h2 className="display title-md md:col-span-6 md:pr-6">{heading}</h2>
              <div className="max-w-[68ch] space-y-4 md:col-span-6">{body}</div>
            </section>
          ))}
        </div>
        <p className="mt-8 md:text-right">
          <Link href={other.href} className="link title-sm">
            {other.label}
          </Link>
        </p>
      </div>
    </>
  );
}

export function Contact() {
  return HELP_URL ? (
    <p>
      <a href={HELP_URL} className="link">
        Write to us on GitHub
      </a>
      . Anyone can read what is posted there, so leave out anything private.
    </p>
  ) : (
    <p>A way to contact us will be added here before Lore can be installed.</p>
  );
}
