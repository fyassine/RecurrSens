import type { RecordingSession, TimelineEntry } from '../types';

export function visit(extra: Partial<RecordingSession> = {}): RecordingSession {
  return {
    id: 's1',
    phase: 'POST_OP',
    session_number: 1,
    created_at: '2026-01-01T10:00:00Z',
    visit_date: null,
    visit_type: 'POD_1',
    label: 'POD 1',
    state: 'OPEN',
    planned_date: null,
    window_start: null,
    window_end: null,
    is_late: false,
    started_at: null,
    completed_at: null,
    skipped_at: null,
    prediction: 'TODO',
    ai_percentage_rp: null,
    gradcam_prediction: '',
    gradcam_percentage: null,
    ai_reasoning: '',
    ai_analyzed_at: null,
    ...extra,
  };
}

export function entry(extra: Partial<TimelineEntry> = {}): TimelineEntry {
  const planned = extra.planned_date ?? '2026-12-25';
  return {
    session_id: 's1',
    patient: 'p1',
    patient_id: 'MRI_001',
    patient_number: '001',
    visit_type: 'POD_1',
    label: 'POD 1',
    planned_date: planned,
    window_start: planned,
    window_end: planned,
    state: 'PLANNED',
    ...extra,
  };
}
