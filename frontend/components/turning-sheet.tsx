'use client';
// Two sheets of paper, one on top of the other. Pull the bottom-right corner to
// turn the top one. The sheets then swap places, so the same corner always
// brings the other one back.
import { animate, useMotionValue, useMotionValueEvent, useReducedMotion } from 'framer-motion';
import { useCallback, useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { cssPolygon, fitBlur, foldSheet, hold, svgPoints, type Point } from '@/lib/fold';

const SHADE_BLUR = 14;

interface Props {
  first: ReactNode;
  second: ReactNode;
  turnLabel: string;
  backLabel: string;
  className?: string;
}

export function TurningSheet({ first, second, turnLabel, backLabel, className = '' }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const drawing = useRef<SVGSVGElement>(null);
  const flap = useRef<SVGPolygonElement>(null);
  const shade = useRef<SVGPolygonElement>(null);
  const soft = useRef<SVGFilterElement>(null);
  const gradient = useRef<SVGLinearGradientElement>(null);
  const grip = useRef<HTMLDivElement>(null);
  const size = useRef({ w: 0, h: 0 });
  const held = useRef<Point | null>(null);
  const runs = useRef<Array<{ stop: () => void }>>([]);
  const turning = useRef(false);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const still = useReducedMotion();
  const [turned, setTurned] = useState(false);
  const id = useId();

  const draw = useCallback(() => {
    const { w, h } = size.current;
    if (!w || !sheet.current || !drawing.current || !flap.current || !shade.current) return;
    if (!soft.current || !gradient.current || !grip.current) return;
    const p = hold(w, h, { x: Math.max(x.get(), -w), y: y.get() });
    // Past the left edge the sheet is fully turned over, so it slides away whole.
    drawing.current.style.transform = `translateX(${Math.min(0, x.get() + w)}px)`;
    // A sheet being turned passes over the menu bar; a resting corner scrolls under it.
    drawing.current.style.zIndex = held.current || turning.current ? '60' : '';
    const fold = foldSheet(w, h, p);
    sheet.current.style.clipPath = fold ? cssPolygon(fold.keep) : '';
    const points = fold ? svgPoints(fold.flap) : '';
    flap.current.setAttribute('points', points);
    shade.current.setAttribute('points', points);
    if (fold) {
      fitBlur(soft.current, fold.flap, SHADE_BLUR);
      gradient.current.setAttribute('x1', String(fold.mid.x));
      gradient.current.setAttribute('y1', String(fold.mid.y));
      gradient.current.setAttribute('x2', String(p.x));
      gradient.current.setAttribute('y2', String(p.y));
    }
    // The grip covers the turned corner, so the paper itself is what you hold.
    const reach = Math.min(Math.max(84, Math.max(w - p.x, h - p.y) + 16), h * 0.7);
    grip.current.style.width = grip.current.style.height = `${reach}px`;
  }, [x, y]);

  useMotionValueEvent(x, 'change', draw);
  useMotionValueEvent(y, 'change', draw);

  /** Where the corner lies when nobody holds it: slightly lifted. */
  const resting = useCallback((scale = 1): Point => {
    const { w, h } = size.current;
    const reach = Math.min(Math.max(w * 0.16, 84), h * 0.4) * scale;
    return { x: w - reach * 1.25, y: h - reach };
  }, []);

  const go = useCallback(
    (to: Point, how: 'spring' | 'turn', done?: () => void) => {
      runs.current.forEach((r) => r.stop());
      const options = still
        ? { duration: 0 }
        : how === 'spring'
          ? { type: 'spring' as const, stiffness: 170, damping: 16 }
          : { duration: 1.15, ease: [0.45, 0.05, 0.5, 0.95] as const };
      runs.current = [animate(x, to.x, { ...options, onComplete: done }), animate(y, to.y, options)];
    },
    [still, x, y],
  );

  /** The turned sheet is out of sight: put it underneath and lift the next corner. */
  const swap = useCallback(() => {
    if (!turning.current) return;
    turning.current = false;
    runs.current.forEach((r) => r.stop());
    flushSync(() => setTurned((now) => !now));
    x.jump(size.current.w);
    y.jump(size.current.h);
    draw();
    go(resting(), 'spring');
  }, [draw, go, resting, x, y]);

  const turn = () => {
    if (turning.current) return;
    turning.current = true;
    // Far enough for the turned sheet to leave the window in one piece.
    const left = box.current?.getBoundingClientRect().left ?? 0;
    go({ x: -size.current.w - left - 40, y: size.current.h }, 'turn', swap);
  };

  useEffect(() => {
    const node = box.current;
    if (!node) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watch = new ResizeObserver(() => {
      const first = size.current.w === 0;
      size.current = { w: node.clientWidth, h: node.clientHeight };
      const { w, h } = size.current;
      if (turning.current) return swap();
      const to = first ? { x: w, y: h } : resting();
      runs.current.forEach((r) => r.stop());
      x.jump(to.x);
      y.jump(to.y);
      draw();
      if (first) timer = setTimeout(() => go(resting(), 'spring'), 450);
    });
    watch.observe(node);
    return () => {
      clearTimeout(timer);
      watch.disconnect();
      size.current = { w: 0, h: 0 };
    };
  }, [draw, go, resting, swap, x, y]);

  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (turning.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    runs.current.forEach((r) => r.stop());
    held.current = { x: event.clientX - x.get(), y: event.clientY - y.get() };
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!held.current) return;
    const { w, h } = size.current;
    const p = hold(w, h, { x: event.clientX - held.current.x, y: event.clientY - held.current.y });
    x.set(p.x);
    y.set(p.y);
  };
  const up = () => {
    if (!held.current) return;
    held.current = null;
    if (x.get() < size.current.w * 0.55) turn();
    else go(resting(), 'spring');
  };
  const hover = (scale: number) => {
    if (!held.current && !turning.current) go(resting(scale), 'spring');
  };

  return (
    <div className={`flex flex-col ${className}`}>
      <div ref={box} className="relative grow select-none">
        <div className={`absolute inset-0 overflow-hidden rounded-[14px] ${turned ? 'bg-white' : 'bg-lilac'}`} aria-hidden="true">
          {turned ? first : second}
        </div>
        <div
          ref={sheet}
          className={`absolute inset-0 overflow-hidden rounded-[14px] ${turned ? 'bg-lilac' : 'bg-white'}`}
          aria-live="polite"
        >
          {turned ? second : first}
        </div>
        <svg
          ref={drawing}
          className="pointer-events-none absolute inset-0 z-20 h-full w-full overflow-visible"
          aria-hidden="true"
        >
          <defs>
            <linearGradient ref={gradient} id={id} gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="#a09fdf" />
              <stop offset="0.14" stopColor="#cfcff5" />
              <stop offset="0.5" stopColor="#f3f3fe" />
              <stop offset="1" stopColor="#dadaf8" />
            </linearGradient>
            <filter ref={soft} id={`${id}-soft`} filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
              <feGaussianBlur stdDeviation={SHADE_BLUR} />
            </filter>
          </defs>
          <polygon ref={shade} fill="#2b2a63" opacity="0.28" filter={`url(#${id}-soft)`} transform="translate(8 12)" />
          <polygon ref={flap} fill={`url(#${id})`} />
        </svg>
        <div
          ref={grip}
          className="absolute right-0 bottom-0 z-30 cursor-grab touch-none active:cursor-grabbing"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onPointerEnter={() => hover(1.25)}
          onPointerLeave={() => hover(1)}
        />
      </div>
      <button type="button" className="link mt-4 self-start font-display font-medium sm:self-end" onClick={turn}>
        {turned ? backLabel : turnLabel}
      </button>
    </div>
  );
}
