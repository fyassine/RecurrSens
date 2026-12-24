import { describe, it, expect } from 'vitest';
import { entry } from '../test/visits';
import type { ReleaseEntry, TimelineEntry } from '../types';
import { addDays } from './days';
import { buildWeekPlan, stackCards } from './weekPlan';

const today = '2026-12-24';
const at = (offset: number) => addDays(today, offset);

function visit(id: string, offset: number, state: TimelineEntry['state'] = 'PLANNED', extra: Partial<TimelineEntry> = {}) {
  return entry({
    session_id: `${id}-${offset}`,
    patient: id,
    patient_id: id,
    planned_date: at(offset),
    state,
    ...extra,
  });
}

const release = (id: string, day: string | null): ReleaseEntry => ({
  patient: id,
  patient_id: id,
  patient_number: null,
  pre_op_date: day,
});

const plan = (entries: TimelineEntry[], to_release: ReleaseEntry[] = []) =>
  buildWeekPlan({ today, center: null, entries, to_release });

const ids = (cards: { patientId: string }[]) => cards.map((c) => c.patientId);

describe('buildWeekPlan', () => {
  it('has today and 13 days; later visits are kept apart', () => {
    const result = plan([visit('A', 13), visit('B', 14)]);
    expect(result.days).toHaveLength(14);
    expect(result.days[13]).toBe(at(13));
    expect(ids(result.byDay[13])).toEqual(['A']);
    expect(ids(result.later)).toEqual(['B']);
  });

  it('groups overdue visits per patient, most overdue first', () => {
    const result = plan([
      visit('A', -2, 'OVERDUE'),
      visit('B', -5, 'OVERDUE'),
      visit('B', -9, 'OVERDUE'),
      // Overdue by its window alone.
      visit('C', -7, 'OPEN'),
    ]);
    expect(ids(result.overdue)).toEqual(['B', 'C', 'A']);
    expect(result.overdue[0]).toMatchObject({ date: at(-9), daysSince: 9, state: 'overdue' });
    expect(result.overdue[0].more.map((m) => m.daysSince)).toEqual([5]);
    expect(result.byDay.flat()).toHaveLength(0);
  });

  it('keeps a past planned visit that is not overdue in today, with its own date', () => {
    const result = plan([
      visit('A', -1, 'OPEN', { window_end: at(1) }),
      visit('B', -1, 'PLANNED', { window_end: at(0) }),
    ]);
    expect(ids(result.byDay[0])).toEqual(['A', 'B']);
    expect(result.byDay[0].map((c) => c.date)).toEqual([at(-1), at(-1)]);
    expect(result.overdue).toHaveLength(0);
  });

  it('puts releasable patients in today after the visits, longest waiting first', () => {
    const result = plan(
      [visit('Z', 0, 'OPEN')],
      [release('A', at(-1)), release('B', null), release('C', at(-30))],
    );
    expect(ids(result.byDay[0])).toEqual(['Z', 'C', 'A', 'B']);
  });
});

describe('stackCards', () => {
  it('counts what it hides', () => {
    expect(stackCards([1, 2, 3], 2)).toEqual({ full: [1, 2], hidden: 1 });
    expect(stackCards([1, 2], 2)).toEqual({ full: [1, 2], hidden: 0 });
  });
});
