// The dashboard's week calendar: what goes where, in which order.
import type { Timeline, TimelineEntry } from '../types';
import { diffDays, formatShortDay, formatWindow } from './days';
import { overdueVisits } from './timelineLayout';
import { VISIT_STATE } from './visits';

export interface VisitPlanCard {
  kind: 'visit';
  key: string;
  patient: string;
  patientId: string;
  label: string;
  /** The planned day, also when the visit is listed under today. */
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
  /** One card per patient, most overdue first. */
  overdue: VisitPlanCard[];
  /** Still to be done today. */
  todays: VisitPlanCard[];
  /** After today, by day. */
  future: VisitPlanCard[];
  /** Longest waiting first, unknown dates last. */
  releases: ReleasePlanCard[];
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
  const upcoming = entries
    .filter((e) => !late.has(e.session_id))
    .map((e) => visitCard(e))
    .sort((a, b) => a.date.localeCompare(b.date) || byPatient(a, b));
  // A visit planned before today that is not overdue is still to be done today.
  const todays = upcoming.filter((c) => c.date <= today).sort(byPatient);
  const future = upcoming.filter((c) => c.date > today);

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

  return { today, overdue: [...grouped.values()], todays, future, releases };
}

/** The first items; the rest is behind a button. A single item is never hidden, as the button takes its space. */
export function collapse<T>(items: T[], max: number) {
  const shown = items.length > max + 1 ? items.slice(0, max) : items;
  return { shown, hidden: items.length - shown.length };
}

const dayCount = (days: number) => (days === 1 ? '1 Tag' : `${days} Tagen`);

export const sinceText = (days: number) => `seit ${dayCount(days)}`;

/** Counted from the pre-op recording. */
export function waitingText(date: string | null, today: string): string {
  if (!date) return 'Prä-OP-Datum unbekannt';
  const days = diffDays(date, today);
  return days <= 0 ? 'wartet seit heute' : `wartet ${days} ${days === 1 ? 'Tag' : 'Tage'}`;
}

/** How long a visit of today can still be recorded. */
export function dueText({ state, entry }: VisitPlanCard, today: string): string {
  if (state === 'planned') return 'geplant';
  if (!entry.window_end) return '';
  return entry.window_end === today ? 'bis heute' : `bis ${formatShortDay(entry.window_end)}`;
}

function visitText(entry: TimelineEntry, daysSince: number | null): string {
  const window = formatWindow(entry.window_start, entry.window_end);
  const state =
    daysSince === null
      ? VISIT_STATE[entry.state].text
      : `überfällig ${sinceText(daysSince)}`;
  return [
    entry.label,
    `geplant am ${formatShortDay(entry.planned_date)}`,
    state,
    window && `Zeitfenster ${window}`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** Everything a row leaves out, for the accessible name. */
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
