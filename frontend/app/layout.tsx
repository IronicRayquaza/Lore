import type { Metadata, Viewport } from 'next';
import { Geist, Roboto, Roboto_Serif } from 'next/font/google';
import type { ReactNode } from 'react';
import { SiteFooter } from '@/components/site-footer';
import { SiteHeader } from '@/components/site-header';
import './globals.css';

const geist = Geist({ subsets: ['latin'], variable: '--font-geist' });
const roboto = Roboto({ subsets: ['latin'], variable: '--font-roboto' });
const slant = Roboto_Serif({ subsets: ['latin'], style: 'italic', weight: '300', variable: '--font-roboto-serif' });

const description =
  'Lore finds the decisions in your Confluence pages and Jira comments, and shows when a newer one has replaced the one you are reading.';

export const metadata: Metadata = {
  metadataBase: new URL('https://lore-decisions.vercel.app'),
  title: { default: 'Lore: know which team decision still stands', template: '%s | Lore' },
  description,
  openGraph: { title: 'Lore: know which team decision still stands', description, type: 'website', siteName: 'Lore', images: ['/og-image.png'] },
  twitter: { card: 'summary_large_image', images: ['/og-image.png'] },
  icons: { icon: [{ url: '/favicon.ico', sizes: '48x48' }, { url: '/favicon.svg', type: 'image/svg+xml' }], apple: '/apple-touch-icon.png' },
};
export const viewport: Viewport = { themeColor: '#eaf2fb' };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${roboto.variable} ${slant.variable}`} data-scroll-behavior="smooth">
      <body className="font-sans" suppressHydrationWarning>
        <a href="#main" className="sr-only z-[60] bg-ink p-4 text-white focus:not-sr-only focus:fixed focus:top-3 focus:left-3">
          Skip to the content
        </a>
        <SiteHeader />
        <main id="main">{children}</main>
        <SiteFooter />
      </body>
    </html>
  );
}
