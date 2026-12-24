import { describe, it, expect } from 'vitest';
import { entry } from '../test/visits';
import { addDays, diffDays, todayInBerlin } from './days';
import { overdueVisits } from './timelineLayout';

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

describe('overdueVisits', () => {
  it('lists overdue visits, longest first', () => {
    const overdue = overdueVisits(
      [
        entry({ session_id: 'a', planned_date: '2026-12-22', window_end: '2026-12-23', state: 'OVERDUE' }),
        entry({ session_id: 'b', planned_date: '2026-12-14', window_end: '2026-12-14', state: 'OVERDUE' }),
        entry({ session_id: 'c', planned_date: '2026-12-22', window_end: '2026-12-26', state: 'OPEN' }),
      ],
      '2026-12-24',
    );
    expect(overdue.map((o) => [o.entry.session_id, o.daysSince])).toEqual([['b', 10], ['a', 1]]);
  });
});
