import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { CopyBlock } from '@/components/copy-block';
import { FourWays } from '@/components/four-ways';
import { Arrow } from '@/components/arrow';
import { SectionHead } from '@/components/section-head';
import { INSTALL_URL, REPO_URL } from '@/lib/site';

const RUN_YOUR_OWN = [
  'npm ci',
  'forge register',
  'forge deploy -e development',
  'forge install -e development --site your-site.atlassian.net --product confluence',
  'forge install -e development --site your-site.atlassian.net --product jira',
].join('\n');

export const metadata: Metadata = {
  title: 'How Lore works',
  description: 'What happens after your team writes a decision, and how to set Lore up in Confluence, Jira and Claude Code.',
};

const COMMAND =
  'claude mcp add --transport http lore https://mcp.atlassian.com/forge/607b1e8b-fd51-4359-8a8d-f3226d31859a';
const PROMPT =
  "Check this plan with Lore before I build it: we'll keep user sessions in Postgres, add an index to the session table, and run a nightly cleanup job.";

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="gutter section">
      <SectionHead title={title}>{children}</SectionHead>
    </section>
  );
}

function Steps({ items, start = 1 }: { items: Array<{ title: string; body: ReactNode }>; start?: number }) {
  return (
    <ol start={start} className="mt-10 border-b border-line md:mt-14">
      {items.map((item, i) => (
        <li key={item.title} className="grid gap-x-8 gap-y-3 border-t border-line py-7 md:grid-cols-12 md:py-9">
          <p className="display title-md text-lilac-deep md:col-span-1" aria-hidden="true">
            {start + i}
          </p>
          <h3 className="display title-md md:col-span-6">{item.title}</h3>
          <div className="space-y-4 md:col-span-5">{item.body}</div>
        </li>
      ))}
    </ol>
  );
}

function Agreement() {
  return (
    <p>
      By installing Lore you agree to the{' '}
      <Link href="/terms" className="link">
        terms and conditions
      </Link>{' '}
      and the{' '}
      <Link href="/privacy" className="link">
        privacy policy
      </Link>
      .
    </p>
  );
}

const FIXES = [
  [
    'The Decision Map stays empty',
    'Write or edit a page that contains a decision, then wait a few minutes. Older pages are not read until someone edits them.',
  ],
  [
    'Load demo content says you don’t have permission',
    'Ask a site admin to load it, or to let you create Jira projects and Confluence spaces.',
  ],
  [
    'Your site isn’t in the list when you sign in from Claude Code',
    'Ask a site admin to turn on access for your site, then sign in again.',
  ],
  ['Lore’s tools are missing in Claude Code', 'Check that access is still turned on for your site, then restart Claude Code.'],
] as const;

export default function HowItWorks() {
  return (
    <>
      <section className="gutter grid gap-x-8 gap-y-7 pt-8 md:grid-cols-12 md:pt-14">
        <h1 className="display title-xl md:col-span-12 md:max-w-[26ch]">How Lore finds decisions and keeps them up to date.</h1>
        <div className="md:col-span-5 md:col-start-8">
          <p className="lead">
            The first half of this page explains what happens after someone writes a decision. The second half shows you how
            to set Lore up.
          </p>
          <p className="mt-5 flex flex-wrap gap-x-7 gap-y-2 font-display font-medium">
            <a href="#finding" className="link">
              Read how it works
            </a>
            <a href="#set-up" className="link">
              Go to the setup guide
            </a>
          </p>
        </div>
      </section>

      <div id="finding">
        <Part title="It looks for sentences where the team settled something.">
          <p>
            Lore reads each Confluence page when it is written or edited, and each new comment on a Jira ticket. Most of
            that text contains no decision, so it keeps nothing. Questions, ideas and status updates are left out.
          </p>
          <p>
            When it does find a decision, it keeps what was decided, the reason, the exact sentence, the date, the person and
            a link to the source.
          </p>
        </Part>
        <div className="gutter mt-10 grid gap-3 md:mt-14 md:grid-cols-12">
          <figure className="flex min-h-[15rem] flex-col justify-between gap-10 rounded-[14px] bg-lilac p-6 md:col-span-7 md:min-h-[19rem] md:p-8">
            <figcaption>Kept as a decision</figcaption>
            <blockquote className="quote max-w-[30ch]">
              &ldquo;We&apos;re moving the session store to Redis from next sprint.&rdquo;
            </blockquote>
          </figure>
          <figure className="flex min-h-[15rem] flex-col justify-between gap-10 rounded-[14px] border-2 border-dashed border-lilac-deep p-6 md:col-span-5 md:p-8">
            <figcaption>Left out, because it is only an idea</figcaption>
            <blockquote className="quote text-quiet">
              &ldquo;One idea would be to make the checkout page static and load the basket later.&rdquo;
            </blockquote>
          </figure>
        </div>
      </div>

      <section className="gutter section">
        <SectionHead className="mb-10 md:mb-14" title="A new decision can affect an earlier one in four ways." />
        <FourWays />
      </section>

      <Part title="It lists the work that still follows the old decision.">
        <p>
          When a decision is replaced, Lore looks at the page it was written on and follows its links to Jira tickets.
          Those tickets may be based on something that is no longer true, so it lists them for someone to check.
        </p>
      </Part>
      <Part title="Lore never edits what your team wrote.">
        <p>
          If it isn&apos;t sure that something is a decision, or two decisions disagree, it asks a person on the Decision Map.
          The answer is saved and shown to everyone.
        </p>
        <p>
          For a page that is out of date, it can write a short note with the new decision and its source. The note is posted
          as a comment only when someone presses the button, and it appears under that person&apos;s name. The page itself is
          never edited.
        </p>
      </Part>
      <Part title="The app runs on Atlassian’s own platform.">
        <p>
          Lore has no server of its own. The app and its database run on Atlassian&apos;s platform, and it uses the AI
          model that Atlassian provides to apps. If you connect a coding agent, the answers it asks for are sent to that
          agent. This is off until a site admin turns it on.
        </p>
      </Part>

      <div id="set-up" className="mt-24 bg-white py-20 md:mt-32 md:py-28">
        <section className="gutter">
          <SectionHead title="Set up Lore on your Atlassian site.">
            {!INSTALL_URL && (
              <p>
                Lore isn&apos;t open for public use yet. To try it now, run your own copy from the source code: it takes a few
                commands and runs under your own Atlassian developer account.
              </p>
            )}
          </SectionHead>
            <Steps
              start={0}
              items={[
                {
                  title: 'What you need before you start',
                  body: (
                    <ul className="space-y-2">
                      <li>An Atlassian Cloud site with Confluence and Jira</li>
                      <li>Permission to install apps on that site</li>
                      {!INSTALL_URL && <li>Node.js 22 or later, and the Forge CLI, signed in with forge login</li>}
                      <li>Rovo turned on for the site, if you want to ask the Lore agent or connect Claude Code</li>
                      <li>For the sample content, permission to create Jira projects and Confluence spaces</li>
                    </ul>
                  ),
                },
                {
                  title: INSTALL_URL ? 'Install the app' : 'Run your own copy',
                  body: INSTALL_URL ? (
                    <>
                      <Agreement />
                      <p>Open the install link, choose your site and approve the permissions.</p>
                      <a href={INSTALL_URL} className="btn">
                        <span>Open the install link</span>
                        <Arrow />
                      </a>
                    </>
                  ) : (
                    <>
                      <p>
                        Clone the{' '}
                        {REPO_URL ? (
                          <a href={REPO_URL} className="link">
                            Lore repository
                          </a>
                        ) : (
                          'Lore repository'
                        )}{' '}
                        and follow Run it yourself in its README. In short:
                      </p>
                      <CopyBlock text={RUN_YOUR_OWN} label="Copy the commands" />
                      <p>
                        Install on Confluence first, then Jira, so both share one installation. Forge AI use is billed to
                        your developer account, so turn it on (LLM_ENABLED) only when you need it.
                      </p>
                      <Agreement />
                    </>
                  ),
                },
                {
                  title: 'Open the Decision Map',
                  body: <p>In Confluence, open Apps in the menu and choose Decision Map. It is empty at first.</p>,
                },
                {
                  title: 'Load the sample content, or use your own',
                  body: (
                    <>
                      <p>
                        To try it on sample content, press Load demo content. Lore creates a Confluence space and a Jira
                        project for Lumen Market, in your name. This takes about two minutes, and the first decisions appear a
                        few minutes later.
                      </p>
                      <p>
                        To use your own content, keep working as usual. Lore reads pages and comments that are written or
                        edited after you install it.
                      </p>
                      <p>
                        Older pages are not read until someone edits them. To add a decision from an old page, edit and
                        publish that page.
                      </p>
                    </>
                  ),
                },
                {
                  title: 'Look at a page and a ticket',
                  body: (
                    <p>
                      Open the page called <strong className="font-medium">ADR-001: Where we store user sessions</strong> and
                      look under its title. Then open the ticket called{' '}
                      <strong className="font-medium">Add an index to the session table</strong> and look at the Decisions
                      panel.
                    </p>
                  ),
                },
                {
                  title: 'Ask Rovo',
                  body: (
                    <p>
                      Open Rovo, choose the Lore agent and ask:{' '}
                      <strong className="font-medium">What&apos;s our call on session storage?</strong>
                    </p>
                  ),
                },
              ]}
            />
        </section>

        <section className="gutter section">
          <SectionHead title="Let your coding agent check plans against your team’s decisions.">
            <p>A site admin does the first step once. After that, each person connects their own Claude Code.</p>
          </SectionHead>
            <Steps
              items={[
                {
                  title: 'Allow access for your site',
                  body: (
                    <>
                      <p>
                        Go to{' '}
                        <a href="https://admin.atlassian.com" className="link">
                          admin.atlassian.com
                        </a>{' '}
                        and choose your organization. Open Apps, then Sites, then your site. In the Site settings menu, open Connected apps. Find
                        Lore and choose View app details. Under Tools, turn on Expose tools to MCP-compatible apps.
                      </p>
                      <p>Rovo must be on for the site. If you reinstall the app, turn this on again.</p>
                    </>
                  ),
                },
                {
                  title: 'Add Lore to Claude Code',
                  body: (
                    <>
                      <p>Run this command in your terminal.</p>
                      <CopyBlock text={COMMAND} label="Copy the command" />
                    </>
                  ),
                },
                {
                  title: 'Sign in to your site',
                  body: (
                    <p>
                      Start Claude Code, type /mcp, choose lore and sign in with your Atlassian account. Pick the site
                      where you installed the app.
                    </p>
                  ),
                },
                {
                  title: 'Check a plan',
                  body: (
                    <>
                      <p>Paste this into Claude Code.</p>
                      <CopyBlock text={PROMPT} label="Copy the plan" />
                      <p>
                        With the sample content loaded, the answer says that Redis replaced Postgres, links to the comment
                        where that was decided, and lists the two tickets to check again.
                      </p>
                    </>
                  ),
                },
              ]}
            />
        </section>
      </div>

      <section className="gutter section pb-24 md:pb-32">
        <SectionHead className="mb-10 md:mb-14" title="Fixes for the problems people run into first." />
        <dl className="border-b border-line">
          {FIXES.map(([problem, fix]) => (
            <div key={problem} className="grid gap-x-8 gap-y-2 border-t border-line py-6 md:grid-cols-12">
              <dt className="title-sm md:col-span-7 md:pr-6">{problem}</dt>
              <dd className="md:col-span-5">{fix}</dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  );
}
