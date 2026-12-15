import type { ReactNode } from "react";
import { SectionHead } from "../section-head";

function Place({
  title,
  text,
  className = "",
  children,
}: {
  title: string;
  text: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className}>
      {children}
      <h3 className="display title-md mt-5">{title}</h3>
      <p className="mt-2 max-w-[46ch]">{text}</p>
    </div>
  );
}

/** A real screen from Lore's demo site. Phones get a tighter crop, so the words stay readable. */
function Shot({
  name,
  alt,
  width,
  height,
  phone,
  className = "",
}: {
  name: string;
  alt: string;
  width: number;
  height: number;
  phone?: { name: string; width: number; height: number };
  className?: string;
}) {
  return (
    <picture>
      {phone && (
        <source
          media="(max-width: 767px)"
          srcSet={`/product/${phone.name}.webp`}
          width={phone.width}
          height={phone.height}
        />
      )}
      <img
        src={`/product/${name}.webp`}
        alt={alt}
        width={width}
        height={height}
        loading="lazy"
        decoding="async"
        className={`h-auto w-full ${className}`}
      />
    </picture>
  );
}

/** One plain frame for every real screen, so they read as one set. */
function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-[12px] border border-ink/10 bg-white">
      {children}
    </div>
  );
}

function Confluence() {
  return (
    <Frame>
      <Shot
        name="confluence-label-open"
        alt="Lore's label on a Confluence page, opened. This page says main Postgres database. Replaced by Redis, decided 20 November 2026 by Ben Ortiz, with a link to the ticket LUMEN-3."
        width={1385}
        height={868}
        phone={{ name: "confluence-label-open-phone", width: 916, height: 604 }}
      />
    </Frame>
  );
}

function Jira() {
  return (
    <Frame>
      <Shot
        name="jira-panel"
        alt="Lore's panel on the ticket LUMEN-1. This work relies on the main Postgres database, a decision that Redis replaced on 20 November 2026."
        width={982}
        height={901}
      />
    </Frame>
  );
}

function MapPicture() {
  return (
    <Frame>
      <Shot
        name="decision-map"
        alt="The Decision Map open on User session storage: Postgres was replaced by Redis, and two tickets may still rely on Postgres."
        width={1456}
        height={816}
        phone={{ name: "decision-map-phone", width: 660, height: 812 }}
      />
    </Frame>
  );
}

function Rovo() {
  return (
    <div className="space-y-3">
      <p className="ml-auto w-fit max-w-[85%] rounded-[12px] bg-lilac px-5 py-4 font-display text-lg leading-snug font-medium">
        What&apos;s our call on session storage?
      </p>
      <div className="max-w-[94%] rounded-[12px] bg-white px-5 py-5">
        <p>
          <strong className="font-medium">Redis.</strong> Ben Ortiz decided this
          on 20 November 2026, because Postgres couldn&apos;t keep up with that
          many writes. It replaced the earlier choice, Postgres.
        </p>
        <p className="mt-3 underline decoration-lilac-deep decoration-2 underline-offset-4">
          LUMEN-3: Checkout is slow at peak traffic
        </p>
      </div>
    </div>
  );
}

function Agent() {
  return (
    <div className="rounded-[14px] bg-ink p-6 font-mono text-[0.9rem] leading-relaxed text-white md:p-9">
      <p>
        <span className="text-lilac">&gt; </span>Check this plan with Lore
        before I build it: we&apos;ll keep user sessions in Postgres, add an
        index to the session table, and run a nightly cleanup job.
      </p>
      <p className="mt-6">This plan follows a decision that was replaced.</p>
      <p className="mt-3 text-lilac">
        Redis replaced Postgres on 20 November 2026, decided by Ben Ortiz in a
        comment on LUMEN-3.
      </p>
      <p className="mt-3">
        Two tickets rest on the old decision: LUMEN-1 and LUMEN-2.
      </p>
    </div>
  );
}

export function Places() {
  return (
    <section className="section">
      <SectionHead
        className="gutter"
        title="You see it where you already read and plan."
      />

      <div className="gutter mt-10 grid gap-x-8 gap-y-16 md:mt-14 md:grid-cols-12">
        <Place
          className="md:col-span-8"
          title="On a Confluence page"
          text="A label under the page title tells you whether its decisions still stand. Open it to see what replaced them, who decided that, and where."
        >
          <Confluence />
        </Place>
        <Place
          className="md:col-span-4"
          title="On a Jira ticket"
          text="A panel lists the decisions the ticket depends on, and warns you when one of them has been replaced."
        >
          <Jira />
        </Place>
      </div>

      <div className="gutter mt-20 md:mt-28">
        <Place
          title="On the Decision Map"
          text="One page in Confluence shows every subject your team has decided on, with its full history and the work that may still follow an old choice. This is also where people settle decisions that disagree."
        >
          <MapPicture />
        </Place>
      </div>

      <div className="gutter mt-20 grid gap-x-8 gap-y-16 md:mt-28 md:grid-cols-12">
        <Place
          className="md:col-span-4 md:col-start-2 md:mt-40"
          title="In a chat with Rovo"
          text="Ask Rovo, the assistant in Confluence and Jira, what your team decided. The answer comes with a link to the page or comment it came from."
        >
          <Rovo />
        </Place>
        <Place
          className="md:col-span-6 md:col-start-7"
          title="In your coding agent"
          text="Claude Code can check a plan against your team's decisions before it writes any code."
        >
          <Agent />
        </Place>
      </div>
    </section>
  );
}
