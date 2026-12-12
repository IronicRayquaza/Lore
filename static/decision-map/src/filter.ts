import type { MapSubject } from '../../../src/ui/map-types';

export type Filter = 'all' | 'changed' | 'contested';

export const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'changed', label: 'Changed' },
  { key: 'contested', label: 'Contested' },
];

const KEEP: Record<Filter, (s: MapSubject) => boolean> = {
  all: () => true,
  changed: (s) => s.changed,
  contested: (s) => s.contested,
};

/** Matches the subject's name, its other names and what stands today. */
export function filterSubjects(subjects: MapSubject[], query: string, filter: Filter): MapSubject[] {
  const wanted = query.trim().toLowerCase();
  return subjects
    .filter(KEEP[filter])
    .filter((s) => [s.name, ...s.aliases, ...s.current].some((text) => text.toLowerCase().includes(wanted)));
}
