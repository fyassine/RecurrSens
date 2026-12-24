import type { CurrentVisit, Patient } from '../types';
import { todayInBerlin } from './days';

/** In order of priority. */
const TASK_KINDS = ['overdue', 'open', 'release', 'planned'] as const;

/** The one next thing to do for a patient. */
export interface WorkTask {
  patient: Patient;
  kind: (typeof TASK_KINDS)[number];
  /** The unfinished visit, also when `kind` is `release`. */
  visit: CurrentVisit | null;
}

export function deriveTask(patient: Patient): WorkTask | null {
  if (patient.deleted_at) return null;
  const current = patient.current_visit;
  const visit =
    current && (current.state === 'OVERDUE' || current.state === 'OPEN' || current.state === 'PLANNED')
      ? current
      : null;
  let kind: WorkTask['kind'];
  if (visit?.state === 'OVERDUE') kind = 'overdue';
  else if (patient.can_release_post_op) kind = 'release';
  else if (visit?.state === 'OPEN') kind = 'open';
  else if (visit?.state === 'PLANNED') kind = 'planned';
  else return null;
  return { patient, kind, visit };
}

/** The Berlin calendar day of the pre-op recording (an ISO datetime). */
export function preOpDay(patient: Patient): string | null {
  return patient.pre_op_date ? todayInBerlin(new Date(patient.pre_op_date)) : null;
}

function sortDay({ kind, visit, patient }: WorkTask): string | null {
  if (kind === 'release') return preOpDay(patient);
  if (!visit) return null;
  if (kind === 'overdue') return visit.window_end ?? visit.planned_date;
  return kind === 'open' ? visit.window_end : visit.planned_date;
}

/** Ascending days, unknown ones last. */
function compareDays(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a < b ? -1 : 1;
}

function compareTasks(a: WorkTask, b: WorkTask): number {
  return (
    TASK_KINDS.indexOf(a.kind) - TASK_KINDS.indexOf(b.kind) ||
    compareDays(sortDay(a), sortDay(b)) ||
    a.patient.patient_id.localeCompare(b.patient.patient_id)
  );
}

export function buildWorklist(patients: Patient[]): WorkTask[] {
  return patients
    .map(deriveTask)
    .filter((t): t is WorkTask => t !== null)
    .sort(compareTasks);
}

export type StatusFilter = 'ALL' | 'PRE_OP' | 'POST_OP';

export function countByStatus(patients: Patient[]): Record<StatusFilter, number> {
  return {
    ALL: patients.length,
    PRE_OP: patients.filter((p) => ['NEW', 'CONSENT_GIVEN', 'PRE_OP_DONE'].includes(p.status)).length,
    POST_OP: patients.filter((p) => ['POST_OP_STARTED', 'POST_OP_DONE'].includes(p.status)).length,
  };
}
