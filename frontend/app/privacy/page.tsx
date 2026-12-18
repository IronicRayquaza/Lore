import type { Metadata } from 'next';
import { Contact, DocumentPage, type Entry } from '@/components/document-page';

export const metadata: Metadata = {
  title: 'Privacy policy',
  description: 'What Lore reads in Confluence and Jira, what it saves, who can see it, and how to delete it.',
};

const ENTRIES: readonly Entry[] = [
  [
    'Who is responsible',
    <p key="p">
      Lore is made by Satyam Singh and Pratham Singh. We, not Atlassian, are responsible for how the app handles your data.
    </p>,
  ],
  [
    'What Lore reads',
    <>
      <p>
        Lore reads Confluence pages when they are created or edited, and new comments on Jira tickets. It reads them as the
        app, so this can include pages and tickets that only some people on your site can open.
      </p>
      <p>It also reads the links between pages and tickets, to find work that depends on a decision.</p>
    </>,
  ],
  [
    'What Lore saves',
    <>
      <p>When it finds a decision, it saves:</p>
      <ul className="list-disc space-y-2 pl-5">
        <li>the subject, what was decided and the reason</li>
        <li>a quote of up to 280 characters</li>
        <li>the name of the person who made the decision, and the date</li>
        <li>the title of the page or ticket it came from, and a link to it</li>
        <li>how the decision relates to earlier ones, and whether someone confirmed or rejected it</li>
      </ul>
      <p>
        It also keeps a list of the pages and comments it has checked, by their ID, so it doesn&apos;t check them twice, and
        the latest version of each page it has read, so it knows whether what it saved is still what the page says. It
        doesn&apos;t save the full text of your pages or comments.
      </p>
      <p>
        To show the work that depends on a decision when the Teamwork Graph is briefly unavailable, Lore keeps the last list
        of linked Jira tickets it found for up to 7 days: their IDs, titles and links. It checks each ticket again for the
        person looking before showing it. It doesn&apos;t keep the people or teams it finds.
      </p>
    </>,
  ],
  [
    'How the AI model is used',
    <p key="p">
      When a page or comment looks like it could contain a decision, Lore sends its text to the AI model that Atlassian
      provides to apps. Lore also sends decisions it has saved, to work out whether a new one replaces them. We don&apos;t use
      your content to train AI models.
    </p>,
  ],
  [
    'Where it is kept',
    <p key="p">
      Saved decisions are kept in Atlassian&apos;s storage for apps, in the same location as your Confluence and Jira data. We
      don&apos;t run a server or keep a database of our own. Atlassian decides where its AI model runs.
    </p>,
  ],
  [
    'Who can see it',
    <>
      <p>
        Before Lore shows a decision, it checks, as the person looking, that they can open the exact page or Jira comment the
        decision came from. If they can&apos;t, the decision is hidden. If a decision was also found in other places that
        person can&apos;t open, those are left out of what they see.
      </p>
      <p>
        We can see the app&apos;s technical logs, which Atlassian keeps for 30 days. They contain IDs and error messages, and
        sometimes a short phrase from a possible decision. Lore also has a maintenance tool that can copy saved decisions into
        these logs. Your admin can turn off our access to the logs.
      </p>
    </>,
  ],
  [
    'Who we share it with',
    <>
      <p>We don&apos;t sell your data or use it for advertising. Atlassian processes it, because the app runs there.</p>
      <p>
        If a site admin lets coding agents use Lore, the answers go to the agent each person connects. The company behind that
        agent then handles them under its own policy. This is off until an admin turns it on.
      </p>
    </>,
  ],
  [
    'What Lore writes',
    <p key="p">
      Lore adds a comment to a page, or creates the sample content, only when someone asks it to. Both appear under that
      person&apos;s name. It never edits your existing pages.
    </p>,
  ],
  [
    'How to delete it',
    <>
      <p>
        If you delete a page or ticket, Lore stops showing the decisions that came only from it, but they stay saved until the
        app is uninstalled. Lore has no button yet for deleting a single decision.
      </p>
      <p>
        To delete everything, uninstall Lore. Atlassian keeps the data for 28 days in case the app was removed by mistake, and
        after that it is no longer available to us.
      </p>
    </>,
  ],
  [
    'This website',
    <p key="p">
      This website sets no cookies and has no analytics. What you type in the playground stays in your browser. The company
      that hosts the website may log your IP address and browser type, as most web hosts do.
    </p>,
  ],
  [
    'Changes to this policy',
    <p key="p">If we change what Lore does with your data, we will update this page and the date at the top.</p>,
  ],
  ['Questions and requests', <Contact key="c" />],
];

export default function Privacy() {
  return (
    <DocumentPage
      title="What Lore does with your data."
      intro="This is the privacy policy for the Lore app and this website. It says what we read, what we save and how you can delete it."
      updated="18 December 2026"
      entries={ENTRIES}
      other={{ href: '/terms', label: 'Read the terms and conditions' }}
    />
  );
}
