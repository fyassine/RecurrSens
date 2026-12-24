// Made-up data for the backend-free preview. No real patients.
import { addDays, diffDays, todayInBerlin } from '../lib/days';
import type { Center, CurrentVisit, Patient, Timeline, TimelineEntry, VisitState } from '../types';

const today = todayInBerlin();
const day = (offset: number) => addDays(today, offset);
const moment = (offset: number) => `${day(offset)}T09:30:00Z`;

export const centers: Center[] = [
  { id: 'c-mri', name: 'Klinikum MRI', code: 'MRI' },
  { id: 'c-tum', name: 'Klinikum TUM', code: 'TUM' },
];

function visit(label: string, state: VisitState, planned: number, before = 0, after = 1): CurrentVisit {
  return {
    id: `v-${label}-${state}-${planned}`,
    visit_type: label === 'POD 1' ? 'POD_1' : label === 'POD 2' ? 'POD_2' : 'POD_7',
    label,
    state,
    planned_date: day(planned),
    window_start: day(planned - before),
    window_end: day(planned + after),
    is_late: state === 'OVERDUE',
  };
}

function make(code: 'MRI' | 'TUM', number: string, extra: Partial<Patient>): Patient {
  const center = centers.find((c) => c.code === code)!;
  return {
    id: `demo-${code}-${number}`,
    patient_id: `${code}_${number}`,
    center: center.id,
    center_name: center.name,
    center_code: code,
    status: 'POST_OP_STARTED',
    prediction_pre: 'TODO',
    prediction_post: 'TODO',
    current_prediction_pre: 'TODO',
    current_prediction_post: 'TODO',
    audio_count_pre: 8,
    audio_count_post: 0,
    current_visit: null,
    can_release_post_op: false,
    waiting_for_surgery: false,
    pre_op_date: moment(-20),
    post_op_date: null,
    deleted_at: null,
    created_at: moment(-30),
    updated_at: moment(-3),
    last_activity: moment(-3),
    ...extra,
  };
}

const releasable = (age: number): Partial<Patient> => ({
  status: 'PRE_OP_DONE',
  can_release_post_op: true,
  waiting_for_surgery: true,
  pre_op_date: moment(-age),
  created_at: moment(-age - 2),
  updated_at: moment(-age),
  last_activity: moment(-age),
});

export const patients: Patient[] = [
  make('MRI', '0041', { current_visit: visit('POD 1', 'OVERDUE', -3) }),
  make('TUM', '0012', { current_visit: visit('POD 2', 'OVERDUE', -7) }),
  make('MRI', '0042', { current_visit: visit('POD 2', 'OPEN', -1, 0, 2) }),
  make('TUM', '0044', { current_visit: visit('POD 7', 'OPEN', 0, 1, 2) }),
  make('MRI', '0031', releasable(136)),
  make('TUM', '0007', releasable(119)),
  make('MRI', '0036', releasable(30)),
  // A post-op recording from before visits were planned: no dates.
  make('MRI', '0044', {
    ...releasable(12),
    current_visit: {
      id: 'v-legacy',
      visit_type: 'LEGACY',
      label: 'Post-OP 1',
      state: 'OPEN',
      planned_date: null,
      window_start: null,
      window_end: null,
      is_late: false,
    },
  }),
  make('MRI', '0033', { current_visit: visit('POD 7', 'OVERDUE', -9) }),
  make('MRI', '0034', { current_visit: visit('POD 2', 'OVERDUE', -5) }),
  make('MRI', '0035', { current_visit: visit('POD 1', 'OVERDUE', -4) }),
  make('MRI', '0037', { current_visit: visit('POD 7', 'OVERDUE', -6) }),
  make('MRI', '0038', releasable(9)),
  make('MRI', '0039', releasable(3)),
  make('MRI', '0048', { current_visit: visit('POD 7', 'PLANNED', 3, 1, 2) }),
  make('MRI', '0049', { current_visit: visit('POD 7', 'PLANNED', 3, 1, 2) }),
  make('MRI', '0051', { current_visit: visit('POD 7', 'PLANNED', 3, 1, 2) }),
  make('MRI', '0052', { current_visit: visit('POD 7', 'PLANNED', 9, 1, 2) }),
  make('MRI', '0053', { current_visit: visit('POD 7', 'PLANNED', 20, 1, 2) }),
  make('TUM', '0019', releasable(1)),
  make('MRI', '0047', releasable(0)),
  // Enough for today, and for one future day, to collapse.
  make('MRI', '0054', { current_visit: visit('POD 7', 'OPEN', 0, 1, 0) }),
  make('MRI', '0055', { current_visit: visit('POD 7', 'OPEN', 0, 1, 2) }),
  make('MRI', '0056', { current_visit: visit('POD 7', 'OPEN', 0, 1, 2) }),
  make('MRI', '0057', { current_visit: visit('POD 7', 'PLANNED', 0, 0, 1) }),
  make('MRI', '0058', { current_visit: visit('POD 7', 'OPEN', 0, 1, 1) }),
  make('MRI', '0059', { current_visit: visit('POD 7', 'PLANNED', 3, 1, 2) }),
  // Tomorrow's visit, its window already open.
  make('MRI', '0060', { current_visit: visit('POD 7', 'OPEN', 1, 1, 2) }),
  make('MRI', '0045', { current_visit: visit('POD 7', 'PLANNED', 2, 1, 2) }),
  make('TUM', '0021', { current_visit: visit('POD 7', 'PLANNED', 12, 1, 2) }),
  make('MRI', '0029', {
    status: 'POST_OP_DONE',
    current_visit: visit('POD 7', 'COMPLETED', -4),
    current_prediction_pre: 'HEALTHY',
    current_prediction_post: 'INFECTED',
  }),
  make('TUM', '0050', {
    status: 'NEW',
    pre_op_date: null,
    audio_count_pre: 0,
    created_at: moment(0),
    updated_at: moment(0),
    last_activity: moment(0),
  }),
];

/** Visits besides the current one. */
const moreVisits: Record<string, CurrentVisit[]> = {
  'demo-MRI-0041': [visit('POD 2', 'OVERDUE', -2)],
};

export function release(id: string): Patient | undefined {
  const patient = patients.find((p) => p.id === id);
  if (!patient) return undefined;
  Object.assign(patient, {
    status: 'POST_OP_STARTED',
    can_release_post_op: false,
    waiting_for_surgery: false,
    current_visit: visit('POD 1', 'OPEN', 0),
    updated_at: new Date().toISOString(),
    last_activity: new Date().toISOString(),
  } satisfies Partial<Patient>);
  return patient;
}

export function timeline(centerId: string): Timeline {
  const own = patients.filter((p) => p.center === centerId && !p.deleted_at);
  const entry = (p: Patient, v: CurrentVisit): TimelineEntry => ({
    session_id: `${p.id}-${v.id}`,
    patient: p.id,
    patient_id: p.patient_id,
    patient_number: p.patient_id.split('_')[1],
    visit_type: v.visit_type,
    label: v.label,
    planned_date: v.planned_date!,
    window_start: v.window_start,
    window_end: v.window_end,
    state: v.state as TimelineEntry['state'],
  });
  return {
    today,
    center: centers.find((c) => c.id === centerId) ?? null,
    entries: own.flatMap((p) => {
      const v = p.current_visit;
      if (!v || !v.planned_date || v.state === 'COMPLETED' || v.state === 'SKIPPED') return [];
      // Like the server, also show the visits planned after the current one.
      const followUp =
        v.label === 'POD 1' || v.label === 'POD 2'
          ? [entry(p, visit('POD 7', 'PLANNED', diffDays(today, v.planned_date!) + 6, 1, 2))]
          : [];
      return [entry(p, v), ...(moreVisits[p.id] ?? []).map((m) => entry(p, m)), ...followUp];
    }),
    to_release: own
      .filter((p) => p.can_release_post_op)
      .map((p) => ({
        patient: p.id,
        patient_id: p.patient_id,
        patient_number: p.patient_id.split('_')[1],
        pre_op_date: p.pre_op_date ? todayInBerlin(new Date(p.pre_op_date)) : null,
      })),
  };
}
