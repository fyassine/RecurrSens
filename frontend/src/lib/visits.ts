import type { PatientStatus, PlannableVisitType, RecordingSession, VisitState } from '../types';

export const VISIT_STATE: Record<VisitState, { text: string; tone: 'neutral' | 'success' | 'info' | 'danger' }> = {
  PLANNED: { text: 'geplant', tone: 'neutral' },
  OPEN: { text: 'offen', tone: 'info' },
  OVERDUE: { text: 'überfällig', tone: 'danger' },
  COMPLETED: { text: 'abgeschlossen', tone: 'success' },
  SKIPPED: { text: 'übersprungen', tone: 'neutral' },
};

export function isOpenState(state: VisitState): boolean {
  return state === 'PLANNED' || state === 'OPEN' || state === 'OVERDUE';
}

export function isPreOpDone(status: PatientStatus): boolean {
  return status !== 'NEW' && status !== 'CONSENT_GIVEN';
}

const PODS = ['POD_1', 'POD_2', 'POD_7'] as const;

export const VISIT_TYPE_LABEL: Record<PlannableVisitType, string> = {
  POD_1: 'POD 1',
  POD_2: 'POD 2',
  POD_7: 'POD 7',
  FURTHER: 'Weitere Aufnahme',
};

/** Days before and after the planned day. */
export const DEFAULT_BUFFER: Record<PlannableVisitType, { before: number; after: number }> = {
  POD_1: { before: 0, after: 1 },
  POD_2: { before: 0, after: 1 },
  POD_7: { before: 1, after: 2 },
  FURTHER: { before: 1, after: 2 },
};

/** Mirrors the server's rules for planning a visit; the server has the last word. */
export function plannableTypes(sessions: RecordingSession[]): PlannableVisitType[] {
  const pods = sessions.filter((s) => (PODS as readonly string[]).includes(s.visit_type));
  const anyOpen = pods.some((s) => isOpenState(s.state));
  const latest = Math.max(-1, ...pods.map((s) => PODS.indexOf(s.visit_type as (typeof PODS)[number])));
  const possible: PlannableVisitType[] = anyOpen ? [] : PODS.filter((_, i) => i > latest);
  return [...possible, 'FURTHER'];
}

export function defaultType(sessions: RecordingSession[]): PlannableVisitType {
  // Someone with older post-op recordings but no POD visit is past the POD chain.
  const pastChain =
    !sessions.some((s) => (PODS as readonly string[]).includes(s.visit_type)) &&
    sessions.some((s) => s.phase === 'POST_OP');
  return pastChain ? 'FURTHER' : plannableTypes(sessions)[0];
}
