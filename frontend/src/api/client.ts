import axios from 'axios';
import type {
  Patient,
  PatientDetail,
  PatientPublic,
  Exercise,
  Completeness,
  RecordingSession,
  Center,
  PlannableVisitType,
  StartVisitType,
  Timeline,
} from '../types';
import type { RecordingDeviceInfo } from '../utils/deviceInfo';
import type { RecordingAttempts } from '../utils/audioCapture';

const api = axios.create({
  baseURL: '/api',
});

// ---------------------------------------------------------------------------
// JWT helpers
// ---------------------------------------------------------------------------

let accessToken: string | null = localStorage.getItem('access_token');

export function setTokens(access: string, refresh: string) {
  accessToken = access;
  localStorage.setItem('access_token', access);
  localStorage.setItem('refresh_token', refresh);
}

export function clearTokens() {
  accessToken = null;
  localStorage.removeItem('access_token');
  localStorage.removeItem('refresh_token');
}

export function isLoggedIn(): boolean {
  return !!accessToken;
}

// Single-flight refresh: concurrent 401s share one refresh request instead of
// each firing their own (which races and can spam the backend / corrupt state).
let refreshPromise: Promise<string | null> | null = null;

export async function refreshAccessToken(): Promise<string | null> {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    const refresh = localStorage.getItem('refresh_token');
    if (!refresh) return null;
    try {
      const { data } = await axios.post('/api/auth/token/refresh/', { refresh });
      accessToken = data.access;
      localStorage.setItem('access_token', data.access);
      return data.access;
    } catch {
      clearTokens();
      return null;
    }
  })();

  try {
    return await refreshPromise;
  } finally {
    refreshPromise = null;
  }
}

// Attach JWT to admin requests & handle 401 refresh
api.interceptors.request.use((config) => {
  if (accessToken) {
    config.headers.Authorization = `Bearer ${accessToken}`;
  }
  return config;
});

api.interceptors.response.use(
  (res) => res,
  async (error) => {
    const original = error.config;
    if (error.response?.status === 401 && !original._retry) {
      original._retry = true;
      const newToken = await refreshAccessToken();
      if (newToken) {
        original.headers.Authorization = `Bearer ${newToken}`;
        return api(original);
      }
    }
    return Promise.reject(error);
  },
);

// ---------------------------------------------------------------------------
// Role helpers — decode JWT payload without a library
// ---------------------------------------------------------------------------

export type UserRole = 'SUPER_ADMIN' | 'CENTER_USER';

export type MeResponse = {
  username: string;
  /** `null`: the account has no role and may not use the dashboard. */
  role: UserRole | null;
  center_id: string | null;
  center_name: string | null;
  center_code: string | null;
};

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join(''),
    );
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

// Token claims can be stale; the dashboard takes the role from `getMe()`.
export function getUserRole(): UserRole | null {
  const token = localStorage.getItem('access_token');
  if (!token) return null;
  const role = decodeJwtPayload(token)?.role;
  return role === 'SUPER_ADMIN' || role === 'CENTER_USER' ? role : null;
}

export function isSuperAdmin(): boolean {
  return getUserRole() === 'SUPER_ADMIN';
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export async function login(username: string, password: string) {
  const { data } = await axios.post('/api/auth/token/', { username, password });
  setTokens(data.access, data.refresh);
  return data;
}

export async function getMe(): Promise<MeResponse> {
  const { data } = await api.get('/me/');
  return data as MeResponse;
}

export type DeviceInfo = {
  browser: string | null;
  browser_version: string | null;
  os: string | null;
  os_version: string | null;
  device_type: 'Desktop' | 'Mobil' | 'Tablet' | 'Unbekannt';
  device_family: string | null;
};

export type CurrentSessionInfo = DeviceInfo & {
  ip_address: string | null;
  user_agent: string;
};

export type LoginHistoryEntry = DeviceInfo & {
  created_at: string;
  ip_address: string | null;
};

export type AccountInfo = {
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  date_joined: string;
  role: UserRole | null;
  center_id: string | null;
  center_name: string | null;
  center_code: string | null;
  last_login: string | null;
  current_session: CurrentSessionInfo;
  login_history: LoginHistoryEntry[];
};

export async function getAccountInfo(): Promise<AccountInfo> {
  const { data } = await api.get('/me/account/');
  return data as AccountInfo;
}

// ---------------------------------------------------------------------------
// Admin — Patients
// ---------------------------------------------------------------------------

export async function getPatients(): Promise<Patient[]> {
  const { data } = await api.get('/patients/');
  return data;
}

export async function getPatient(id: string): Promise<PatientDetail> {
  const { data } = await api.get(`/patients/${id}/`);
  return data;
}

export async function getCenters(): Promise<Center[]> {
  const { data } = await api.get('/centers/');
  return data;
}

/** `center` is required for super admins and ignored for everyone else. */
export async function createPatient(
  patientId: string,
  startPostOp = false,
  center?: string,
  startVisit?: StartVisitType,
): Promise<{ id: string; patient_id: string; center: string }> {
  const { data } = await api.post('/patients/', {
    patient_id: patientId,
    start_post_op: startPostOp,
    ...(center ? { center } : {}),
    ...(startPostOp && startVisit ? { start_visit: startVisit } : {}),
  });
  return data;
}

export async function updatePatient(
  id: string,
  payload: Record<string, unknown>,
): Promise<PatientDetail> {
  const { data } = await api.patch(`/patients/${id}/`, payload);
  return data;
}

export async function deletePatient(id: string): Promise<void> {
  await api.delete(`/patients/${id}/`);
}

export type VisitDates = {
  planned_date?: string;
  days_before?: number;
  days_after?: number;
};

export async function createSession(
  patientId: string,
  payload: VisitDates & { visit_type: PlannableVisitType },
): Promise<RecordingSession> {
  const { data } = await api.post(`/patients/${patientId}/sessions/`, payload);
  return data;
}

/** Today becomes POD 1; the server plans POD 2 and POD 7 from it. */
export async function releasePostOp(patientId: string): Promise<PatientDetail> {
  const { data } = await api.post(`/patients/${patientId}/release-post-op/`);
  return data;
}

/** Off the timeline for good: the given visits, or without them the release suggestion. */
export async function hideFromTimeline(patientId: string, sessionIds?: string[]): Promise<void> {
  await api.post(`/patients/${patientId}/hide-from-timeline/`, sessionIds && { session_ids: sessionIds });
}

export async function rescheduleSession(
  patientId: string,
  sessionId: string,
  payload: VisitDates & { planned_date: string },
): Promise<RecordingSession> {
  const { data } = await api.post(`/patients/${patientId}/sessions/${sessionId}/reschedule/`, payload);
  return data;
}

export async function skipSession(patientId: string, sessionId: string): Promise<RecordingSession> {
  const { data } = await api.post(`/patients/${patientId}/sessions/${sessionId}/skip/`);
  return data;
}

export async function completeSession(patientId: string, sessionId: string): Promise<RecordingSession> {
  const { data } = await api.post(`/patients/${patientId}/sessions/${sessionId}/complete/`);
  return data;
}

/** `center` (an id or `none`) is required for super admins and ignored for everyone else. */
export async function getTimeline(center?: string): Promise<Timeline> {
  const { data } = await api.get('/timeline/', { params: center ? { center } : {} });
  return data;
}

export async function updateSessionVisitDate(
  patientId: string,
  sessionId: string,
  visitDate: string,
): Promise<RecordingSession> {
  const { data } = await api.patch(`/patients/${patientId}/sessions/${sessionId}/`, { visit_date: visitDate });
  return data;
}

export async function getCompleteness(id: string): Promise<Completeness> {
  const { data } = await api.get(`/patients/${id}/completeness/`);
  return data;
}

export async function downloadPatientPdf(id: string): Promise<void> {
  const { data } = await api.get(`/patients/${id}/pdf/`, { responseType: 'blob' });
  const url = URL.createObjectURL(data);
  window.open(url, '_blank', 'noopener,noreferrer');
  // Revoke after a short delay to allow the new tab to load
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------------------------------------------------------------------------
// Public — Patient-facing
// ---------------------------------------------------------------------------

const publicApi = axios.create({ baseURL: '/api' });

export async function getPublicPatient(token: string): Promise<PatientPublic> {
  const { data } = await publicApi.get(`/p/${token}/`);
  return data;
}

export async function resolveAccessCode(code: string): Promise<string> {
  const { data } = await publicApi.get(`/p/code/${encodeURIComponent(code)}/`);
  return data.token;
}

export async function advancePublicPatient(token: string): Promise<PatientPublic> {
  const { data } = await publicApi.post(`/p/${token}/advance/`);
  return data;
}

export const ALLOWED_AUDIO_EXTENSIONS = [
  'webm',
  'mp4',
  'm4a',
  'aac',
  'wav',
  'mp3',
  'ogg',
  'oga',
  'flac',
  '3gp',
  '3gpp',
  'amr',
  'caf',
  'aiff',
  'aif',
  'nsp',
] as const;

export const AUDIO_ACCEPT_ATTR = [
  ...ALLOWED_AUDIO_EXTENSIONS.map((ext) => `.${ext}`),
  'audio/webm',
  'audio/mp4',
  'audio/aac',
  'audio/x-m4a',
  'audio/wav',
  'audio/x-wav',
  'audio/mpeg',
  'audio/ogg',
  'audio/flac',
  'audio/3gpp',
  'audio/amr',
  'audio/x-caf',
  'audio/aiff',
  'audio/x-aiff',
].join(',');

export function isAllowedAudioFile(filename: string): boolean {
  const idx = filename.lastIndexOf('.');
  if (idx < 0) return false;
  const ext = filename.slice(idx + 1).toLowerCase();
  return (ALLOWED_AUDIO_EXTENSIONS as readonly string[]).includes(ext);
}

// Maps a recording's MIME type to a filename extension the backend whitelist
// accepts. Keep aligned with `_MIME_TO_EXT` in backend audio_validation.py.
// Critical on iOS, where WebKit's MediaRecorder produces audio/mp4 (not webm):
// the backend picks its magic-byte check from the filename extension, so a
// hardcoded `.webm` name on MP4 bytes is rejected with a 400.
const AUDIO_MIME_TO_EXT: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/aac': 'aac',
  'audio/x-m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/3gpp': '3gp',
  'audio/amr': 'amr',
  'audio/x-caf': 'caf',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
};

// Picks a filename whose extension matches the blob's actual MIME type, so the
// backend's magic-byte check agrees with the name it was given.
function audioFilename(file: Blob, stem = 'recording'): string {
  if (file instanceof File) return file.name;
  const baseType = file.type.split(';')[0].trim().toLowerCase();
  const ext = AUDIO_MIME_TO_EXT[baseType] ?? 'webm';
  return `${stem}.${ext}`;
}

function audioUploadForm(
  file: Blob,
  exerciseId: string,
  sessionId?: string,
  deviceInfo?: RecordingDeviceInfo,
  attempts?: RecordingAttempts,
): FormData {
  const formData = new FormData();
  const filename = audioFilename(file);
  formData.append('file', file, filename);
  formData.append('exercise_id', exerciseId);
  if (sessionId) {
    formData.append('session_id', sessionId);
  }
  if (deviceInfo) {
    formData.append('device_info', JSON.stringify(deviceInfo));
  }
  if (attempts) {
    formData.append('recording_attempts', JSON.stringify(attempts));
  }
  return formData;
}

/** Patient-link upload. Must never carry a JWT. */
export async function uploadAudio(
  token: string,
  file: Blob,
  exerciseId: string,
  sessionId?: string,
  deviceInfo?: RecordingDeviceInfo,
  attempts?: RecordingAttempts,
): Promise<void> {
  const formData = audioUploadForm(file, exerciseId, sessionId, deviceInfo, attempts);
  await publicApi.post(`/p/${token}/audio/upload/`, formData);
}

/** Manual upload from the dashboard: the JWT is what tells the server it is staff. */
export async function uploadAudioAsStaff(
  token: string,
  file: Blob,
  exerciseId: string,
  sessionId?: string,
  deviceInfo?: RecordingDeviceInfo,
): Promise<void> {
  // Without a token the request would silently count as the patient's.
  if (!accessToken) throw new Error('Not logged in');
  const formData = audioUploadForm(file, exerciseId, sessionId, deviceInfo);
  await api.post(`/p/${token}/audio/upload/`, formData);
}

/** 409: the patient link's state is outdated and has to be reloaded. */
export function isConflict(err: unknown): boolean {
  return (err as { response?: { status?: number } } | null)?.response?.status === 409;
}

/** Error text of a refused staff action: `{error}` or the first field error. */
export function getActionError(err: unknown, fallback: string): string {
  const data = (err as { response?: { data?: unknown } } | null)?.response?.data;
  const fieldError =
    data && typeof data === 'object'
      ? Object.values(data).find((v): v is string[] => Array.isArray(v) && typeof v[0] === 'string')
      : undefined;
  return getApiError(err) ?? fieldError?.[0] ?? fallback;
}

/** The server's own error text (`{error: …}`), e.g. for a 409 on a filled slot. */
export function getApiError(err: unknown): string | undefined {
  const message = (err as { response?: { data?: { error?: unknown } } } | null)?.response?.data?.error;
  return typeof message === 'string' ? message : undefined;
}

// ---------------------------------------------------------------------------
// Live demo (QR-code booth flow)
//
// PRIVACY EXCEPTION — unlike `uploadAudio` above, this does NOT store anything.
// The blob is posted, classified in memory on the backend, and discarded; no
// patient record, no S3 object, no database row is created. `token` is an
// opaque booth id from the QR code, not a patient UUID.
// See docs/research/live-demo-qr-flow.md before changing this.
// ---------------------------------------------------------------------------

export type DemoAnalysis = {
  prediction: string;
  confidence: number;
  favorable: boolean;
  gradcam: { prediction: string; confidence: number } | null;
  backend: string;
  /** Number of recordings the verdict was averaged over (one per vowel). */
  recordings: number;
  /** Always false — the endpoint has no branch that persists. */
  stored: boolean;
};

// One vowel's recording, tagged so the filename sent to the backend stays
// legible ("demo_i_n.webm" rather than "demo_0.webm") without ever containing
// "phrase" — the inference service treats that word specially.
export type DemoRecording = { exerciseId: string; blob: Blob };

// The real model is FiLM-conditioned on sex/age; the demo UI collects both via
// two quick chip selections before recording starts (see LiveDemo.tsx).
export type DemoDemographics = { gender: 'M' | 'F'; age: number };

export async function analyzeDemoRecording(
  token: string,
  recordings: DemoRecording[],
  demographics?: DemoDemographics,
): Promise<DemoAnalysis> {
  const formData = new FormData();
  for (const { exerciseId, blob } of recordings) {
    formData.append('file', blob, audioFilename(blob, `demo_${exerciseId}`));
  }
  if (demographics) {
    formData.append('gender', demographics.gender);
    formData.append('age', String(demographics.age));
  }
  const { data } = await publicApi.post(`/demo/${token}/analyze/`, formData);
  return data;
}

export type FeedbackPayload = {
  phase: 'PRE_OP' | 'POST_OP';
  rating?: number | null;
  comment?: string;
  skipped?: boolean;
};

export async function submitFeedback(
  token: string,
  payload: FeedbackPayload,
): Promise<void> {
  await publicApi.post(`/p/${token}/feedback/`, payload);
}

export type ExerciseSkipPayload = {
  phase: 'PRE_OP' | 'POST_OP';
  exercise_id: string;
  session_id?: string;
  recording_attempts?: RecordingAttempts;
};

export async function skipExercise(
  token: string,
  payload: ExerciseSkipPayload,
): Promise<void> {
  await publicApi.post(`/p/${token}/skips/`, payload);
}

// ---------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------

// Fetch a short-lived signed stream URL (JWT + center-scoped on the backend).
// Native <audio> elements can't send the auth header, so playback uses this
// signed URL rather than a static path.
export async function getAudioStreamUrl(fileId: string): Promise<string> {
  const { data } = await api.get(`/audio/${fileId}/stream-url/`);
  return data.url;
}

export async function reassignAudioFile(
  fileId: string,
  phase: 'PRE_OP' | 'POST_OP',
  sessionId: string | null,
): Promise<void> {
  await api.patch(`/audio/${fileId}/reassign/`, { phase, session: sessionId });
}

// ---------------------------------------------------------------------------
// Exercises
// ---------------------------------------------------------------------------

export async function getExercises(): Promise<Exercise[]> {
  const { data } = await publicApi.get('/exercises/');
  return data;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export type ExportResult =
  | { status: 'empty' }
  /** `failed`: recordings missing from the ZIP; they are listed in its errors.txt. */
  | { status: 'ok'; failed: number };

// With `responseType: 'blob'` the error body arrives as a Blob too.
async function exportError(err: unknown): Promise<Error> {
  const data = (err as { response?: { data?: unknown } } | null)?.response?.data;
  if (data instanceof Blob) {
    try {
      const body = JSON.parse(await data.text()) as { error?: string; detail?: string };
      const message = body.error ?? body.detail;
      if (message) return new Error(message);
    } catch {
      // not JSON (e.g. a proxy's HTML error page)
    }
  }
  return new Error('Der Export ist fehlgeschlagen. Bitte versuchen Sie es erneut.');
}

/**
 * Downloads the ZIP of all patients in the caller's scope, or of `ids`.
 * `onlyNew` limits it to recordings the caller's center has not downloaded yet.
 */
export async function exportPatients(ids?: string[], onlyNew = false): Promise<ExportResult> {
  const today = new Date().toISOString().slice(0, 10);
  const params = {
    ...(ids && ids.length > 0 ? { ids: ids.join(',') } : {}),
    ...(onlyNew ? { new: 1 } : {}),
  };
  let response;
  try {
    response = await api.get('/export/', { responseType: 'blob', params });
  } catch (err) {
    throw await exportError(err);
  }
  if (response.status === 204) return { status: 'empty' };

  const filename =
    response.headers['x-export-filename'] ?? `patienten_export_${today}.zip`;
  const url = URL.createObjectURL(response.data);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return { status: 'ok', failed: Number(response.headers['x-export-failed'] ?? 0) };
}

// ---------------------------------------------------------------------------
// Activity Timeline
// ---------------------------------------------------------------------------

export async function getPatientActivity(id: string): Promise<import('../types').PatientActivityEvent[]> {
  const { data } = await api.get(`/patients/${id}/activity/`);
  return data;
}
