import type { RecordingDeviceInfo } from './utils/deviceInfo';
import type { RejectedAttempt } from './utils/audioCapture';

export interface Patient {
  id: string;
  patient_id: string;
  center: string | null;
  center_name: string | null;
  center_code: string | null;
  status: PatientStatus;
  prediction_pre: PredictionStatus;
  prediction_post: PredictionStatus;
  /** Latest valid result of the phase (visits first, then legacy); FAILED only if there is none. */
  current_prediction_pre: PredictionStatus;
  current_prediction_post: PredictionStatus;
  audio_count_pre: number;
  audio_count_post: number;
  current_visit: CurrentVisit | null;
  /** Pre-op is done and nothing was recorded after the operation yet. */
  can_release_post_op: boolean;
  waiting_for_surgery: boolean;
  pre_op_date: string | null;
  post_op_date: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  last_activity: string;
}

export interface Center {
  id: string;
  name: string;
  code: string | null;
}

export interface PatientDetail extends Patient {
  ai_percentage_rp_pre: number | null;
  gradcam_prediction_pre: string | null;
  gradcam_percentage_pre: number | null;
  ai_reasoning_pre: string | null;
  ai_percentage_rp_post: number | null;
  gradcam_prediction_post: string | null;
  gradcam_percentage_post: number | null;
  ai_reasoning_post: string | null;
  audio_files: AudioFile[];
  audio_files_pre: AudioFile[];
  audio_files_post: AudioFile[];
  /** Derived from the first POD visit. */
  surgery_date: string | null;
  sessions: RecordingSession[];
}

export type VisitType = 'PRE_OP' | 'POD_1' | 'POD_2' | 'POD_7' | 'FURTHER' | 'LEGACY';

/** Visit types staff can plan; POD visits can also be the start of a post-op patient. */
export type PlannableVisitType = 'POD_1' | 'POD_2' | 'POD_7' | 'FURTHER';
export type StartVisitType = Exclude<PlannableVisitType, 'FURTHER'>;

export type VisitState = 'PLANNED' | 'OPEN' | 'OVERDUE' | 'COMPLETED' | 'SKIPPED';

/** Calendar days (planned date, window) are `YYYY-MM-DD` strings. */
export interface CurrentVisit {
  id: string;
  visit_type: VisitType;
  label: string;
  state: VisitState;
  planned_date: string | null;
  window_start: string | null;
  window_end: string | null;
  is_late: boolean;
}

/** The visit the patient link is about. */
export interface PublicVisit {
  id: string;
  label: string;
  phase: 'PRE_OP' | 'POST_OP';
  visit_type: VisitType;
  state: 'TOO_EARLY' | 'OPEN' | 'LATE';
  started: boolean;
  planned_date: string | null;
  window_start: string | null;
  window_end: string | null;
}

export interface PatientPublic {
  status: PatientStatus;
  patient_id: string;
  completed_exercise_ids: string[];
  skipped_exercise_ids: string[];
  visit: PublicVisit | null;
  waiting_for_surgery: boolean;
  feedback_due: boolean;
  created_at: string;
}

export interface RecordingSession extends CurrentVisit {
  phase: 'PRE_OP' | 'POST_OP';
  session_number: number;
  created_at: string;
  visit_date: string | null;
  started_at: string | null;
  completed_at: string | null;
  skipped_at: string | null;
  prediction: PredictionStatus;
  ai_percentage_rp: number | null;
  gradcam_prediction: string;
  gradcam_percentage: number | null;
  ai_reasoning: string;
  ai_analyzed_at: string | null;
}

export interface TimelineEntry {
  session_id: string;
  patient: string;
  patient_id: string;
  patient_number: string | null;
  visit_type: VisitType;
  label: string;
  planned_date: string;
  window_start: string | null;
  window_end: string | null;
  state: 'PLANNED' | 'OPEN' | 'OVERDUE';
}

export interface ReleaseEntry {
  patient: string;
  patient_id: string;
  patient_number: string | null;
  pre_op_date: string | null;
}

export interface Timeline {
  today: string;
  center: Center | null;
  entries: TimelineEntry[];
  to_release: ReleaseEntry[];
}

export interface AudioFile {
  id: string;
  exercise_id: string;
  phase: 'PRE_OP' | 'POST_OP';
  session: string | null;
  device_info?: RecordingDeviceInfo;
  attempt_count?: number | null;
  rejected_attempts?: RejectedAttempt[];
  created_at: string;
}

export interface Exercise {
  id: number;
  exercise_id: string;
  title: string;
  description: string;
  example_audio_url: string;
  order: number;
  is_active: boolean;
}

export interface Completeness {
  complete: boolean;
  missing: string[];
  warnings: string[];
}

export type PatientStatus =
  | 'NEW'
  | 'CONSENT_GIVEN'
  | 'PRE_OP_DONE'
  | 'POST_OP_STARTED'
  | 'POST_OP_DONE';

export type PredictionStatus = 'TODO' | 'INFECTED' | 'HEALTHY' | 'FAILED';

export type ActivityEventType = 'create' | 'upload' | 'export' | 'delete' | 'edit' | 'view';

export interface PatientActivityEvent {
  id: string;
  type: ActivityEventType;
  event: string;
  detail?: string;
  files?: string[];
  actor: 'admin' | 'patient' | 'system';
  actor_name: string;
  timestamp: string;
}
