'use client';
// The page itself is the last sheet: its corner turns as you reach the footer.
import { useMotionValueEvent, useReducedMotion, useScroll } from 'framer-motion';
import Link from 'next/link';
import { useCallback, useEffect, useId, useRef } from 'react';
import { fitBlur, foldSheet, svgPoints } from '@/lib/fold';
import { ADD_LABEL, ADD_URL, HELP_URL, REPO_URL, VIDEO_URL } from '@/lib/site';
import { Arrow } from './arrow';
import { Logo } from './logo';

const SHADE_BLUR = 22;

function TurningEdge() {
  const box = useRef<HTMLDivElement>(null);
  const paper = useRef<SVGPolygonElement>(null);
  const flap = useRef<SVGPolygonElement>(null);
  const shade = useRef<SVGPolygonElement>(null);
  const soft = useRef<SVGFilterElement>(null);
  const id = useId();
  const still = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: box, offset: ['start end', 'end 45%'] });

  const draw = useCallback(
    (progress: number) => {
      const node = box.current;
      if (!node) return;
      const w = node.clientWidth;
      const h = node.clientHeight;
      const t = still ? 1 : progress;
      // Kept just small enough that the fold ends below the top edge and is never cut off.
      const fold = foldSheet(w, h, { x: w - t * Math.min(w * 0.55, h * 0.95), y: h - t * h * 0.82 });
      const whole = [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ];
      paper.current?.setAttribute('points', svgPoints(fold?.keep ?? whole));
      const points = fold ? svgPoints(fold.flap) : '';
      flap.current?.setAttribute('points', points);
      shade.current?.setAttribute('points', points);
      if (fold && soft.current) fitBlur(soft.current, fold.flap, SHADE_BLUR);
    },
    [still],
  );

  useMotionValueEvent(scrollYProgress, 'change', draw);
  useEffect(() => {
    const redraw = () => draw(scrollYProgress.get());
    redraw();
    window.addEventListener('resize', redraw);
    return () => window.removeEventListener('resize', redraw);
  }, [draw, scrollYProgress]);

  return (
    <div ref={box} className="h-[22vw] max-h-[340px] min-h-[150px]" aria-hidden="true">
      <svg className="h-full w-full overflow-visible">
        <defs>
          <filter ref={soft} id={`${id}-soft`} filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
            <feGaussianBlur stdDeviation={SHADE_BLUR} />
          </filter>
        </defs>
        <polygon ref={paper} fill="#eaf2fb" />
        <polygon ref={shade} fill="#2b2a63" opacity="0.25" filter={`url(#${id}-soft)`} transform="translate(0 14)" />
        <polygon ref={flap} fill="#f7f7ff" />
      </svg>
    </div>
  );
}

export function SiteFooter() {
  return (
    <footer className="overflow-hidden bg-lilac">
      <TurningEdge />
      <div className="gutter grid gap-x-8 gap-y-12 pt-12 pb-10 md:grid-cols-12 md:pt-14">
        <div className="md:col-span-7 md:pr-6">
          <Logo />
          <p className="display title-lg mt-8 max-w-[24ch]">
            Find out which of your decisions <em className="font-slant font-light tracking-[-0.05em]">still stand.</em>
          </p>
          <Link href={ADD_URL} className="btn mt-8">
            <span>{ADD_LABEL}</span>
            <Arrow />
          </Link>
        </div>
        <nav aria-label="Footer" className="title-sm flex flex-col items-start gap-3 md:col-span-5 md:justify-self-end md:pt-1.5">
          <Link className="hover:underline" href="/playground">
            Try the playground
          </Link>
          <Link className="hover:underline" href="/how-it-works">
            How Lore works
          </Link>
          <Link className="hover:underline" href="/how-it-works#set-up">
            Set it up on your site
          </Link>
          {VIDEO_URL && (
            <a className="hover:underline" href={VIDEO_URL}>
              Watch the demo video
            </a>
          )}
          {REPO_URL && (
            <a className="hover:underline" href={REPO_URL}>
              Read the code on GitHub
            </a>
          )}
          {HELP_URL && (
            <a className="hover:underline" href={HELP_URL}>
              Get help or report a problem
            </a>
          )}
        </nav>
        <div className="flex flex-col gap-x-8 gap-y-4 border-t border-ink/25 pt-5 text-[0.95rem] md:col-span-12 md:mt-6 md:flex-row md:justify-between">
          <p>
            Made by Team Last Word for Codegeist 2026. Lumen Market and everyone in it are made up. Lore
            is not an Atlassian product.
          </p>
          <p className="flex shrink-0 gap-x-6">
            <Link className="hover:underline" href="/privacy">
              Privacy policy
            </Link>
            <Link className="hover:underline" href="/terms">
              Terms and conditions
            </Link>
          </p>
        </div>
      </div>
    </footer>
  );
}
