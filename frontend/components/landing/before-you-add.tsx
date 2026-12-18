import Link from 'next/link';
import { SectionHead } from '../section-head';

const FACTS = [
  [
    'It starts with what your team writes next',
    'Lore reads new and edited Confluence pages and new Jira comments after you install it. It doesn’t read older pages until someone edits them, so the Decision Map is empty at first.',
  ],
  [
    'It runs on Atlassian’s platform',
    'Lore has no server of its own. The app and its database run there, and it uses the AI model that Atlassian provides to apps. Decisions go to a coding agent only if a site admin turns that on.',
  ],
  [
    'It never edits your pages',
    'When Lore isn’t sure about a decision, or two of them disagree, it asks a person.',
  ],
  ['It’s free', 'You need an Atlassian Cloud site with Confluence and Jira, and permission to install apps on it.'],
] as const;

export function BeforeYouAdd() {
  return (
    <section className="gutter section pb-24 md:pb-32">
      <SectionHead title="What to know before you add it to your site." />
      <dl className="mt-10 border-b border-line md:mt-14">
        {FACTS.map(([fact, detail]) => (
          <div key={fact} className="grid gap-x-8 gap-y-2 border-t border-line py-6 md:grid-cols-12 md:py-7">
            <dt className="display title-md md:col-span-7 md:pr-6">{fact}</dt>
            <dd className="md:col-span-5">{detail}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-8 md:text-right">
        <Link href="/how-it-works" className="link title-sm">
          Read how it works and how to set it up
        </Link>
      </p>
    </section>
  );
}
