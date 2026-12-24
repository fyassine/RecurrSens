import { useState } from 'react';
import { Alert, Button } from '@mantine/core';
import { completeSession, getActionError, skipSession } from '../api/client';
import type { RecordingSession } from '../types';
import { formatDay, formatWindow } from '../lib/days';
import { isOpenState } from '../lib/visits';
import { VisitBadge } from './Badges';
import ConfirmDialog from './ConfirmDialog';
import { RescheduleDialog } from './VisitDialogs';

/** State, dates and staff actions of one visit. */
export default function VisitBar({
  patientId,
  session,
  hasRecordings,
  onChanged,
}: {
  patientId: string;
  session: RecordingSession;
  hasRecordings: boolean;
  onChanged: () => void;
}) {
  const [moving, setMoving] = useState(false);
  const [skipOpen, setSkipOpen] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [skipError, setSkipError] = useState('');
  const [error, setError] = useState('');
  const open = isOpenState(session.state);
  const postOp = session.phase === 'POST_OP';
  const window = formatWindow(session.window_start, session.window_end);

  // Pre-op has no schedule; its bar only carries the completion button.
  if (!postOp && !(open && hasRecordings)) return null;

  const handleSkip = async () => {
    setSkipError('');
    try {
      await skipSession(patientId, session.id);
      setSkipOpen(false);
      onChanged();
    } catch (err) {
      setSkipError(getActionError(err, 'Der Termin konnte nicht übersprungen werden.'));
    }
  };

  const handleComplete = async () => {
    setCompleting(true);
    setError('');
    try {
      await completeSession(patientId, session.id);
      onChanged();
    } catch (err) {
      setError(getActionError(err, 'Der Besuch konnte nicht abgeschlossen werden.'));
    } finally {
      setCompleting(false);
    }
  };

  return (
    <div className="border-b border-[var(--app-border)] px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {postOp && <VisitBadge state={session.state} />}
        {session.planned_date && (
          <span className="text-xs tabular-nums text-[var(--app-text-secondary)]">
            Geplant: {formatDay(session.planned_date)}
            {window && ` · Zeitfenster: ${window}`}
          </span>
        )}
        {session.state === 'COMPLETED' && session.is_late && (
          <span className="text-xs font-semibold text-[var(--app-danger)]">verspätet</span>
        )}
        {open && (
          <div className="ml-auto flex flex-wrap gap-1">
            {postOp && session.planned_date && (
              <Button size="compact-xs" variant="default" onClick={() => setMoving(true)}>
                Verschieben
              </Button>
            )}
            {postOp && (
              <Button
                size="compact-xs"
                variant="default"
                onClick={() => {
                  setSkipError('');
                  setSkipOpen(true);
                }}
              >
                Überspringen
              </Button>
            )}
            {hasRecordings && (
              <Button size="compact-xs" onClick={handleComplete} loading={completing}>
                Besuch abschließen
              </Button>
            )}
          </div>
        )}
      </div>
      {error && <Alert color="red" mt="xs">{error}</Alert>}
      {moving && (
        <RescheduleDialog
          patientId={patientId}
          session={session}
          onClose={() => setMoving(false)}
          onDone={onChanged}
        />
      )}
      <ConfirmDialog
        open={skipOpen}
        title={`${session.label} überspringen?`}
        message={
          <>
            Der Termin wird als übersprungen markiert. Folgt darauf ein weiterer Termin, wird er vom
            geplanten Datum aus geplant, nicht von heute.
            {skipError && <span role="alert" className="mt-2 block text-[var(--app-danger)]">{skipError}</span>}
          </>
        }
        confirmLabel="Überspringen"
        confirmColor="yellow"
        onConfirm={handleSkip}
        onCancel={() => setSkipOpen(false)}
      />
    </div>
  );
}
