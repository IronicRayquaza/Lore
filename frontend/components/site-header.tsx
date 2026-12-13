'use client';
import { motion, useMotionValueEvent, useScroll } from 'framer-motion';
import { Menu, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { REPO_URL } from '@/lib/site';
import { Logo } from './logo';

const LINKS = [
  ['/how-it-works', 'How Precedent works'],
  ['/playground', 'Try the playground'],
] as const;

export function SiteHeader() {
  const path = usePathname();
  const { scrollY } = useScroll();
  const [away, setAway] = useState(false);
  const [open, setOpen] = useState(false);

  // Out of the way while reading down, back as soon as you scroll up.
  useMotionValueEvent(scrollY, 'change', (now) => {
    const before = scrollY.getPrevious() ?? 0;
    if (Math.abs(now - before) > 4) setAway(now > before && now > 240);
  });

  const links = (
    <>
      {LINKS.map(([href, label]) => (
        <Link
          key={href}
          href={href}
          aria-current={path === href ? 'page' : undefined}
          onClick={() => setOpen(false)}
          className={path === href ? 'link' : 'decoration-lilac-deep decoration-2 underline-offset-[0.28em] hover:underline'}
        >
          {label}
        </Link>
      ))}
      {REPO_URL && (
        <a href={REPO_URL} className="decoration-lilac-deep decoration-2 underline-offset-[0.28em] hover:underline">
          Read the code on GitHub
        </a>
      )}
    </>
  );

  return (
    <motion.header
      className="sticky top-0 z-50 bg-ground"
      animate={{ y: away && !open ? '-102%' : '0%' }}
      transition={{ duration: 0.35, ease: [0.22, 0.8, 0.24, 1] }}
      onFocus={() => setAway(false)}
    >
      <div className="gutter flex h-[72px] items-center justify-between">
        <Link href="/" aria-label="Precedent, home page" onClick={() => setOpen(false)}>
          <Logo />
        </Link>
        <nav aria-label="Main" className="hidden gap-9 font-display font-medium md:flex">
          {links}
        </nav>
        <button
          type="button"
          className="-mr-2 p-2 md:hidden"
          aria-expanded={open}
          aria-controls="small-menu"
          aria-label={open ? 'Close the menu' : 'Open the menu'}
          onClick={() => setOpen(!open)}
        >
          {open ? <X /> : <Menu />}
        </button>
      </div>
      {open && (
        <nav id="small-menu" aria-label="Main" className="gutter flex flex-col gap-5 pt-3 pb-8 font-display text-2xl font-medium md:hidden">
          {links}
        </nav>
      )}
    </motion.header>
  );
}
