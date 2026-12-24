import { describe, it, expect } from 'vitest';
import { entry } from '../test/visits';
import type { ReleaseEntry, TimelineEntry } from '../types';
import { addDays } from './days';
import { buildWeekPlan, collapse, dueText, sinceText, waitingText } from './weekPlan';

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
  it('keeps today apart from the days after it, in date order', () => {
    const result = plan([visit('B', 20), visit('A', 1), visit('C', 0)]);
    expect(ids(result.todays)).toEqual(['C']);
    expect(ids(result.future)).toEqual(['A', 'B']);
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
    expect([...result.todays, ...result.future]).toHaveLength(0);
  });

  it('keeps a past planned visit that is not overdue in today, with its own date', () => {
    const result = plan([
      visit('A', -1, 'OPEN', { window_end: at(1) }),
      visit('B', -1, 'PLANNED', { window_end: at(0) }),
    ]);
    expect(ids(result.todays)).toEqual(['A', 'B']);
    expect(result.todays.map((c) => c.date)).toEqual([at(-1), at(-1)]);
    expect(result.overdue).toHaveLength(0);
  });

  it('keeps releasable patients apart from today, longest waiting first', () => {
    const result = plan(
      [visit('Z', 0, 'OPEN')],
      [release('A', at(-1)), release('B', null), release('C', at(-30))],
    );
    expect(ids(result.todays)).toEqual(['Z']);
    expect(ids(result.releases)).toEqual(['C', 'A', 'B']);
  });
});

describe('collapse', () => {
  it('counts what it hides', () => {
    expect(collapse([1, 2, 3, 4, 5, 6], 4)).toEqual({ shown: [1, 2, 3, 4], hidden: 2 });
    expect(collapse([1, 2], 4)).toEqual({ shown: [1, 2], hidden: 0 });
  });

  it('never hides a single item', () => {
    expect(collapse([1, 2, 3, 4, 5], 4)).toEqual({ shown: [1, 2, 3, 4, 5], hidden: 0 });
    expect(collapse([1, 2, 3, 4], 3)).toEqual({ shown: [1, 2, 3, 4], hidden: 0 });
  });
});

describe('relative days', () => {
  it('says since when something is overdue', () => {
    expect(sinceText(1)).toBe('seit 1 Tag');
    expect(sinceText(4)).toBe('seit 4 Tagen');
  });

  it('says how long ago the pre-op was', () => {
    expect(waitingText(at(0), today)).toBe('wartet seit heute');
    expect(waitingText(at(-1), today)).toBe('wartet 1 Tag');
    expect(waitingText(at(-11), today)).toBe('wartet 11 Tage');
    expect(waitingText(null, today)).toBe('Prä-OP-Datum unbekannt');
  });

  it("says until when today's visit can be recorded", () => {
    const due = (state: TimelineEntry['state'], end: string | null) =>
      dueText(plan([visit('A', 0, state, { window_end: end })]).todays[0], today);
    expect(due('OPEN', at(0))).toBe('bis heute');
    expect(due('OPEN', at(2))).toBe('bis 26.12.');
    expect(due('OPEN', null)).toBe('');
    expect(due('PLANNED', at(2))).toBe('geplant');
  });
});
