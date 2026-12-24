import { describe, it, expect } from 'vitest';
import { patient, currentVisit } from '../test/patients';
import { buildWorklist, deriveTask, preOpDay } from './worklist';

const ids = (list: ReturnType<typeof buildWorklist>) => list.map((t) => t.patient.patient_id);

describe('deriveTask', () => {
  it('derives each kind', () => {
    const kind = (extra: Parameters<typeof patient>[0]) => deriveTask(patient(extra))?.kind;
    expect(kind({ current_visit: currentVisit({ state: 'OVERDUE' }) })).toBe('overdue');
    expect(kind({ current_visit: currentVisit({ state: 'OPEN' }) })).toBe('open');
    expect(kind({ current_visit: currentVisit({ state: 'PLANNED' }) })).toBe('planned');
    expect(kind({ can_release_post_op: true })).toBe('release');
  });

  it('has no task for finished visits, new patients and deleted patients', () => {
    expect(deriveTask(patient({ current_visit: currentVisit({ state: 'COMPLETED' }) }))).toBeNull();
    expect(deriveTask(patient({ current_visit: currentVisit({ state: 'SKIPPED' }) }))).toBeNull();
    expect(deriveTask(patient({ status: 'NEW' }))).toBeNull();
    expect(deriveTask(patient({ status: 'CONSENT_GIVEN' }))).toBeNull();
    expect(deriveTask(patient({ deleted_at: '2026-12-01T00:00:00Z', can_release_post_op: true }))).toBeNull();
  });

  it('ranks a release above an open visit, but below an overdue one', () => {
    const kind = (state: 'OPEN' | 'OVERDUE') =>
      deriveTask(patient({ can_release_post_op: true, current_visit: currentVisit({ state }) }))?.kind;
    expect(kind('OPEN')).toBe('release');
    expect(kind('OVERDUE')).toBe('overdue');
  });

  it('takes the Berlin day of the pre-op', () => {
    // 23:30 UTC is already the next day in Berlin.
    expect(preOpDay(patient({ pre_op_date: '2026-12-23T23:30:00Z' }))).toBe('2026-12-24');
    expect(preOpDay(patient({ pre_op_date: '2026-12-23T22:30:00Z' }))).toBe('2026-12-23');
    expect(preOpDay(patient())).toBeNull();
  });
});

describe('buildWorklist', () => {
  it('orders by kind, then date with unknown ones last, then patient_id', () => {
    const visit = (patient_id: string, state: 'OVERDUE' | 'OPEN' | 'PLANNED', date: string | null) =>
      patient({
        patient_id,
        current_visit: currentVisit({ state, window_end: date, planned_date: state === 'PLANNED' ? date : null }),
      });
    const release = (patient_id: string, pre_op_date: string | null) =>
      patient({ patient_id, can_release_post_op: true, pre_op_date });

    const list = buildWorklist([
      visit('PLAN_B', 'PLANNED', '2026-12-30'),
      visit('PLAN_A', 'PLANNED', '2026-12-26'),
      release('REL_UNKNOWN', null),
      release('REL_SHORT', '2026-12-20T10:00:00Z'),
      release('REL_LONG', '2026-09-01T10:00:00Z'),
      visit('OPEN_B', 'OPEN', '2026-12-27'),
      visit('OPEN_A', 'OPEN', '2026-12-25'),
      visit('OVER_UNKNOWN', 'OVERDUE', null),
      visit('OVER_TIE_B', 'OVERDUE', '2026-12-20'),
      visit('OVER_TIE_A', 'OVERDUE', '2026-12-20'),
      visit('OVER_OLD', 'OVERDUE', '2026-12-10'),
    ]);

    expect(ids(list)).toEqual([
      'OVER_OLD', 'OVER_TIE_A', 'OVER_TIE_B', 'OVER_UNKNOWN',
      'OPEN_A', 'OPEN_B',
      'REL_LONG', 'REL_SHORT', 'REL_UNKNOWN',
      'PLAN_A', 'PLAN_B',
    ]);
  });
});
