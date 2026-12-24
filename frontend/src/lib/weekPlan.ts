// The two-week board of the dashboard: what goes in which column, in which order.
import type { Timeline, TimelineEntry } from '../types';
import { addDays, diffDays, formatShortDay, formatWindow } from './days';
import { overdueVisits } from './timelineLayout';
import { VISIT_STATE } from './visits';

export const PLAN_DAYS = 14;

export interface VisitPlanCard {
  kind: 'visit';
  key: string;
  patient: string;
  patientId: string;
  label: string;
  /** The planned day, also when the card sits in today. */
  date: string;
  state: 'open' | 'planned' | 'overdue';
  entry: TimelineEntry;
  daysSince: number;
  /** Further overdue visits of the same patient, oldest first. */
  more: { entry: TimelineEntry; daysSince: number }[];
}

/** A patient whose post-op can be released. */
export interface ReleasePlanCard {
  kind: 'release';
  key: string;
  patient: string;
  patientId: string;
  label: 'Prä-OP';
  date: string | null;
}

export type PlanCard = VisitPlanCard | ReleasePlanCard;

export interface WeekPlan {
  today: string;
  days: string[];
  /** One card per patient, most overdue first. */
  overdue: VisitPlanCard[];
  /** Parallel to `days`. */
  byDay: PlanCard[][];
  later: VisitPlanCard[];
}

const byPatient = (a: { patientId: string }, b: { patientId: string }) => a.patientId.localeCompare(b.patientId);

function visitCard(entry: TimelineEntry, daysSince?: number): VisitPlanCard {
  return {
    kind: 'visit',
    key: entry.session_id,
    patient: entry.patient,
    patientId: entry.patient_id,
    label: entry.label,
    date: entry.planned_date,
    state: daysSince !== undefined ? 'overdue' : entry.state === 'PLANNED' ? 'planned' : 'open',
    entry,
    daysSince: daysSince ?? 0,
    more: [],
  };
}

export function buildWeekPlan({ today, entries, to_release }: Timeline): WeekPlan {
  const overdue = overdueVisits(entries, today);

  // Already sorted most overdue first, so a patient's first visit is the oldest.
  const grouped = new Map<string, VisitPlanCard>();
  for (const { entry, daysSince } of overdue) {
    const card = grouped.get(entry.patient);
    if (card) card.more.push({ entry, daysSince });
    else grouped.set(entry.patient, visitCard(entry, daysSince));
  }

  const late = new Set(overdue.map((o) => o.entry.session_id));
  const days = Array.from({ length: PLAN_DAYS }, (_, i) => addDays(today, i));
  const byDay: PlanCard[][] = days.map(() => []);
  const later: VisitPlanCard[] = [];
  const upcoming = entries
    .filter((e) => !late.has(e.session_id))
    .map((e) => visitCard(e))
    .sort((a, b) => a.date.localeCompare(b.date) || byPatient(a, b));
  for (const card of upcoming) {
    // A visit planned before today that is not overdue is still to be done today.
    const index = Math.max(0, diffDays(today, card.date));
    if (index < PLAN_DAYS) byDay[index].push(card);
    else later.push(card);
  }
  byDay[0].sort(byPatient);

  // Longest waiting first, unknown dates last; after today's visits.
  const releases = to_release
    .map(
      (r): ReleasePlanCard => ({
        kind: 'release',
        key: `release-${r.patient}`,
        patient: r.patient,
        patientId: r.patient_id,
        label: 'Prä-OP',
        date: r.pre_op_date,
      }),
    )
    .sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999') || byPatient(a, b));
  byDay[0].push(...releases);

  return { today, days, overdue: [...grouped.values()], byDay, later };
}

/** The first cards; the rest is behind a button that names their number. */
export function stackCards<T>(cards: T[], full: number) {
  return { full: cards.slice(0, full), hidden: Math.max(0, cards.length - full) };
}

function visitText(entry: TimelineEntry, daysSince: number | null): string {
  const window = formatWindow(entry.window_start, entry.window_end);
  const state =
    daysSince === null
      ? VISIT_STATE[entry.state].text
      : `überfällig seit ${daysSince} ${daysSince === 1 ? 'Tag' : 'Tagen'}`;
  return [
    entry.label,
    `geplant am ${formatShortDay(entry.planned_date)}`,
    state,
    window && `Zeitfenster ${window}`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** Everything the card leaves out, for the accessible name. */
export function cardDetails(card: PlanCard): string {
  if (card.kind === 'release') {
    const date = card.date ? ` vom ${formatShortDay(card.date)}` : '';
    return `Prä-OP${date}, wartet auf die Freischaltung`;
  }
  const overdue = card.state === 'overdue';
  return [
    visitText(card.entry, overdue ? card.daysSince : null),
    ...card.more.map((m) => `außerdem ${visitText(m.entry, m.daysSince)}`),
  ].join('; ');
}
