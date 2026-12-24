import type { TimelineEntry } from '../types';
import { diffDays } from './days';

/** The overdue visits, longest overdue first. */
export function overdueVisits(entries: TimelineEntry[], today: string) {
  return entries
    .filter((e) => e.state === 'OVERDUE' || (!!e.window_end && e.window_end < today))
    .map((entry) => ({ entry, daysSince: diffDays(entry.window_end ?? entry.planned_date, today) }))
    .sort((a, b) => b.daysSince - a.daysSince);
}
