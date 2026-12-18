// The geometry of a turned page corner. The bottom-right corner of a sheet is
// held at a point P, and the paper folds along the line halfway between them.
export interface Point {
  x: number;
  y: number;
}
export interface Fold {
  /** What is left of the sheet. */
  keep: Point[];
  /** The turned part, seen from the back. */
  flap: Point[];
  /** Middle of the fold line. */
  mid: Point;
}

/** Keeps P where paper could be: the sheet stays attached along its left edge. */
export function hold(w: number, h: number, p: Point): Point {
  let { x, y } = p;
  for (const [pinY, radius] of [
    [h, w],
    [0, Math.hypot(w, h)],
  ] as const) {
    const length = Math.hypot(x, y - pinY);
    if (length > radius) {
      x = (x / length) * radius;
      y = pinY + ((y - pinY) / length) * radius;
    }
  }
  return { x, y };
}

export function foldSheet(w: number, h: number, p: Point): Fold | null {
  const nx = w - p.x;
  const ny = h - p.y;
  const square = nx * nx + ny * ny;
  if (square < 1) return null;
  const mid = { x: (w + p.x) / 2, y: (h + p.y) / 2 };
  const side = (q: Point) => (q.x - mid.x) * nx + (q.y - mid.y) * ny;
  const mirror = (q: Point): Point => {
    const k = (2 * side(q)) / square;
    return { x: q.x - k * nx, y: q.y - k * ny };
  };

  const corners = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
  const keep: Point[] = [];
  const gone: Point[] = [];
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % 4] as Point;
    const sa = side(a);
    const sb = side(b);
    (sa <= 0 ? keep : gone).push(a);
    if (sa <= 0 !== sb <= 0) {
      const t = sa / (sa - sb);
      const cut = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      keep.push(cut);
      gone.push(cut);
    }
  });
  return { keep, flap: gone.map(mirror), mid };
}

export const svgPoints = (points: Point[]) => points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

/**
 * Fits an SVG blur filter around a shape, with room for the soft edge. Shadows use
 * SVG filters because Safari ignores CSS ones, such as blur(), on shapes inside an SVG.
 */
export function fitBlur(filter: SVGFilterElement, points: Point[], blur: number) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const room = blur * 3;
  const left = Math.min(...xs) - room;
  const top = Math.min(...ys) - room;
  filter.setAttribute('x', left.toFixed(1));
  filter.setAttribute('y', top.toFixed(1));
  filter.setAttribute('width', (Math.max(...xs) + room - left).toFixed(1));
  filter.setAttribute('height', (Math.max(...ys) + room - top).toFixed(1));
}

export const cssPolygon = (points: Point[]) =>
  `polygon(${points.map((p) => `${p.x.toFixed(1)}px ${p.y.toFixed(1)}px`).join(', ') || '0 0'})`;
