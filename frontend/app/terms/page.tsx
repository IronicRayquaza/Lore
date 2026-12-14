import type { Metadata } from 'next';
import Link from 'next/link';
import { Contact, DocumentPage, type Entry } from '@/components/document-page';

export const metadata: Metadata = {
  title: 'Terms and conditions',
  description: 'What you agree to when you install or use Lore.',
};

const ENTRIES: readonly Entry[] = [
  [
    'Who these terms are between',
    <p key="p">
      They are between you and the makers of Lore, Satyam Singh and Pratham Singh. If you install Lore for an organization, you
      confirm that you are allowed to accept them for it. Atlassian is not part of this agreement and doesn&apos;t provide
      support for Lore.
    </p>,
  ],
  [
    'What you can do',
    <p key="p">
      You can install Lore on your Atlassian site and use it for your team&apos;s work, free of charge. If we ever start to
      charge, you won&apos;t pay anything unless you agree to it first.
    </p>,
  ],
  [
    'What you must not do',
    <p key="p">
      Don&apos;t use Lore to break the law, to get at content you aren&apos;t allowed to see, or to disrupt the app for other
      people. Atlassian&apos;s own terms still apply to your Atlassian site.
    </p>,
  ],
  [
    'Lore can be wrong',
    <p key="p">
      Lore uses an AI model to find and compare decisions. It can miss a decision, misread one, or mark the wrong one as
      replaced. Open the source and check it before you rely on an answer for anything important.
    </p>,
  ],
  [
    'Your content stays yours',
    <p key="p">
      You keep all rights to your pages, comments and decisions. You let Lore read and save them only so that it can do its
      job. The{' '}
      <Link href="/privacy" className="link">
        privacy policy
      </Link>{' '}
      says what that involves.
    </p>,
  ],
  [
    'No promises about availability',
    <p key="p">
      Lore was made for Codegeist 2026 and is provided as it is. We don&apos;t promise that it will always work, be free of
      errors or stay available, and we may change it or stop offering it.
    </p>,
  ],
  [
    'Our responsibility',
    <p key="p">
      As far as the law allows, we are not responsible for losses that come from using Lore or from not being able to use it.
      Nothing here limits rights or responsibilities that the law doesn&apos;t let us limit.
    </p>,
  ],
  [
    'Ending this agreement',
    <p key="p">
      You can stop at any time by uninstalling Lore. We can stop offering the app to anyone who breaks these terms.
    </p>,
  ],
  [
    'Changes to these terms',
    <p key="p">
      If we change these terms, we will update this page and the date at the top. If you don&apos;t agree with a change,
      uninstall Lore.
    </p>,
  ],
  ['Questions', <Contact key="c" />],
];

export default function Terms() {
  return (
    <DocumentPage
      title="Terms for using Lore."
      intro="By installing or using Lore, you agree to these terms. We kept them short so that you can read them."
      updated="14 December 2026"
      entries={ENTRIES}
      other={{ href: '/privacy', label: 'Read the privacy policy' }}
    />
  );
}
