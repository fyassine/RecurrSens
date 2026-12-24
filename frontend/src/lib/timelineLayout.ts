import type { TimelineEntry } from '../types';
import { addDays, diffDays } from './days';

/** Longest run of empty days still drawn day by day. */
const MAX_EMPTY_DAYS = 3;

export type TimelineColumn = { kind: 'day'; date: string } | { kind: 'gap'; days: number };

export interface TimelineItem {
  entry: TimelineEntry;
  /** Where the chip sits: the planned day, or today if that has passed. */
  column: number;
  /** Columns covered by the remaining window, both inclusive. */
  from: number;
  to: number;
  lane: number;
}

export interface TimelineLayout {
  columns: TimelineColumn[];
  items: TimelineItem[];
  lanes: number;
  overdue: { entry: TimelineEntry; daysSince: number }[];
}

const later = (a: string, b: string) => (a > b ? a : b);
const earlier = (a: string, b: string) => (a < b ? a : b);

export function layoutTimeline(entries: TimelineEntry[], today: string): TimelineLayout {
  const isOverdue = (e: TimelineEntry) =>
    e.state === 'OVERDUE' || (!!e.window_end && e.window_end < today);

  const overdue = entries
    .filter(isOverdue)
    .map((entry) => ({ entry, daysSince: diffDays(entry.window_end ?? entry.planned_date, today) }))
    .sort((a, b) => b.daysSince - a.daysSince);

  const spans = entries
    .filter((e) => !isOverdue(e))
    .map((entry) => {
      const day = later(entry.planned_date, today);
      return {
        entry,
        day,
        from: earlier(later(entry.window_start ?? day, today), day),
        to: later(entry.window_end ?? day, day),
      };
    })
    .sort(
      (a, b) =>
        a.from.localeCompare(b.from) ||
        a.day.localeCompare(b.day) ||
        a.entry.patient_id.localeCompare(b.entry.patient_id),
    );

  const used = new Set([today]);
  for (const { from, to } of spans) {
    for (let d = from; d <= to; d = addDays(d, 1)) used.add(d);
  }

  const columns: TimelineColumn[] = [];
  const columnOf = new Map<string, number>();
  let previous: string | null = null;
  for (const date of [...used].sort()) {
    if (previous) {
      const empty = diffDays(previous, date) - 1;
      if (empty > MAX_EMPTY_DAYS) {
        columns.push({ kind: 'gap', days: empty });
      } else {
        for (let i = 1; i <= empty; i += 1) {
          columns.push({ kind: 'day', date: addDays(previous, i) });
        }
      }
    }
    columnOf.set(date, columns.length);
    columns.push({ kind: 'day', date });
    previous = date;
  }

  // Greedy: the first lane that is free again where this window begins.
  const laneEnds: number[] = [];
  const items = spans.map(({ entry, day, from, to }) => {
    const first = columnOf.get(from)!;
    const last = columnOf.get(to)!;
    let lane = laneEnds.findIndex((end) => end < first);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = last;
    return { entry, column: columnOf.get(day)!, from: first, to: last, lane };
  });

  return { columns, items, lanes: laneEnds.length, overdue };
}
