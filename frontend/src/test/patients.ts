import type { CurrentVisit, Patient } from '../types';

export function currentVisit(extra: Partial<CurrentVisit> = {}): CurrentVisit {
  return {
    id: 'v1',
    visit_type: 'POD_1',
    label: 'POD 1',
    state: 'OPEN',
    planned_date: null,
    window_start: null,
    window_end: null,
    is_late: false,
    ...extra,
  };
}

export function patient(extra: Partial<Patient> = {}): Patient {
  return {
    id: extra.patient_id ?? 'p1',
    patient_id: 'MRI_0001',
    center: 'c1',
    center_name: 'Klinikum',
    center_code: 'MRI',
    status: 'PRE_OP_DONE',
    prediction_pre: 'TODO',
    prediction_post: 'TODO',
    current_prediction_pre: 'TODO',
    current_prediction_post: 'TODO',
    audio_count_pre: 0,
    audio_count_post: 0,
    current_visit: null,
    can_release_post_op: false,
    waiting_for_surgery: false,
    pre_op_date: null,
    post_op_date: null,
    deleted_at: null,
    created_at: '2026-01-01T10:00:00Z',
    updated_at: '2026-01-01T10:00:00Z',
    last_activity: '2026-01-01T10:00:00Z',
    ...extra,
  };
}
