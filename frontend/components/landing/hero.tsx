import Link from 'next/link';
import { ADD_URL } from '@/lib/site';
import { Arrow } from '../arrow';
import { TurningSheet } from '../turning-sheet';

function Sheet({ where, who, children }: { where: string; who: string; children: string }) {
  return (
    <div className="flex h-full flex-col justify-between gap-8 p-5 md:p-8">
      <div>
        <p>{where}</p>
        <p className="opacity-70">{who}</p>
      </div>
      <p className="quote max-w-[25ch] pr-16 pb-16 sm:pr-0 sm:pb-0">{children}</p>
    </div>
  );
}

export function Hero() {
  return (
    <section className="gutter pt-8 md:pt-[clamp(2rem,5vh,4rem)]">
      <h1 className="display title-xl lg:whitespace-nowrap">
        Know which team decision <em className="font-slant font-light tracking-[-0.05em]">still stands.</em>
      </h1>
      <div className="mt-8 grid gap-x-8 gap-y-10 md:mt-[clamp(2rem,6vh,4.5rem)] md:grid-cols-12">
        <div className="md:col-span-5 md:pr-6">
          <p className="lead">
            Precedent is an app for Confluence and Jira. It finds the decisions your team writes down in pages and comments,
            and tells you when a newer one has replaced the one you are reading.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-x-7 gap-y-4">
            <Link href="/playground" className="btn">
              <span>Try it with sample decisions</span>
              <Arrow />
            </Link>
            <Link href={ADD_URL} className="link font-display font-medium">
              Add it to your Atlassian site
            </Link>
          </div>
        </div>
        <TurningSheet
          className="h-[25rem] md:col-span-7 md:h-[clamp(23rem,56svh,38rem)]"
          turnLabel="Pull the corner to see what replaced this decision"
          backLabel="Pull the corner again to go back to the old page"
          first={
            <Sheet where="Confluence page: Where we store user sessions" who="Asha Rao, 14 September 2026">
              We will store user sessions in our main Postgres database.
            </Sheet>
          }
          second={
            <Sheet where="Replaced by a comment on LUMEN-3: Checkout is slow at peak traffic" who="Ben Ortiz, 20 November 2026">
              We’re moving the session store to Redis from next sprint.
            </Sheet>
          }
        />
      </div>
    </section>
  );
}
