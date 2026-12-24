import { describe, it, expect } from 'vitest';
import { entry } from '../test/visits';
import { addDays, diffDays, todayInBerlin } from './days';
import { layoutTimeline, type TimelineColumn } from './timelineLayout';

const dates = (columns: TimelineColumn[]) =>
  columns.map((c) => (c.kind === 'day' ? c.date : `gap ${c.days}`));

describe('days', () => {
  it('is not shifted by DST or the year end', () => {
    expect(addDays('2026-03-28', 1)).toBe('2026-03-29');
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30');
    expect(addDays('2026-10-25', 1)).toBe('2026-10-26');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(diffDays('2026-03-28', '2026-03-30')).toBe(2);
  });

  it('takes today from Berlin, not UTC', () => {
    expect(todayInBerlin(new Date('2026-12-24T23:30:00Z'))).toBe('2026-12-25');
  });
});

describe('layoutTimeline', () => {
  it('starts at today and stacks visits of one day in lanes', () => {
    const { columns, items, lanes } = layoutTimeline(
      ['a', 'b', 'c'].map((id) => entry({ session_id: id, planned_date: '2026-12-26' })),
      '2026-12-24',
    );
    expect(dates(columns)).toEqual(['2026-12-24', '2026-12-25', '2026-12-26']);
    expect(items.map((i) => [i.column, i.lane])).toEqual([[2, 0], [2, 1], [2, 2]]);
    expect(lanes).toBe(3);
  });

  it('reuses a lane only when the windows do not touch', () => {
    const { items } = layoutTimeline(
      [
        entry({ session_id: 'a', planned_date: '2026-12-24', window_end: '2026-12-25' }),
        entry({ session_id: 'b', planned_date: '2026-12-25' }),
        entry({ session_id: 'c', planned_date: '2026-12-26' }),
      ],
      '2026-12-24',
    );
    expect(items.map((i) => i.lane)).toEqual([0, 1, 0]);
  });

  it('collapses long gaps', () => {
    const { columns, items } = layoutTimeline(
      [entry({ planned_date: '2027-03-24' })],
      '2026-12-24',
    );
    expect(dates(columns)).toEqual(['2026-12-24', 'gap 89', '2027-03-24']);
    expect(items[0].column).toBe(2);
  });

  it('keeps every day across a DST change', () => {
    const { columns } = layoutTimeline(
      [entry({ planned_date: '2027-03-29', window_start: '2027-03-27' })],
      '2027-03-27',
    );
    expect(dates(columns)).toEqual(['2027-03-27', '2027-03-28', '2027-03-29']);
  });

  it('keeps a past planned day with a running window at today', () => {
    const { columns, items, overdue } = layoutTimeline(
      [
        entry({
          planned_date: '2026-12-22',
          window_start: '2026-12-21',
          window_end: '2026-12-26',
          state: 'OPEN',
        }),
      ],
      '2026-12-24',
    );
    expect(overdue).toEqual([]);
    expect(items[0]).toMatchObject({ column: 0, from: 0, to: 2 });
    expect(columns[0]).toEqual({ kind: 'day', date: '2026-12-24' });
  });

  it('takes overdue visits off the line, longest first', () => {
    const { items, overdue } = layoutTimeline(
      [
        entry({ session_id: 'a', planned_date: '2026-12-22', window_end: '2026-12-23', state: 'OVERDUE' }),
        entry({ session_id: 'b', planned_date: '2026-12-14', window_end: '2026-12-14', state: 'OVERDUE' }),
      ],
      '2026-12-24',
    );
    expect(items).toEqual([]);
    expect(overdue.map((o) => [o.entry.session_id, o.daysSince])).toEqual([['b', 10], ['a', 1]]);
  });
});
