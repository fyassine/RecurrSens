import { useEffect, useState } from 'react';
import { Alert, Button, Group, Modal, NumberInput, Select, Stack, TextInput } from '@mantine/core';
import {
  createSession,
  getActionError,
  getPatient,
  rescheduleSession,
} from '../api/client';
import type { PlannableVisitType, RecordingSession } from '../types';
import { diffDays, todayInBerlin } from '../lib/days';
import {
  DEFAULT_BUFFER,
  VISIT_TYPE_LABEL,
  defaultType,
  plannableTypes,
} from '../lib/visits';

function DateAndBuffer({
  date,
  before,
  after,
  onDate,
  onBefore,
  onAfter,
}: {
  date: string;
  before: number;
  after: number;
  onDate: (value: string) => void;
  onBefore: (value: number) => void;
  onAfter: (value: number) => void;
}) {
  return (
    <>
      <TextInput
        type="date"
        label="Geplantes Datum"
        required
        min={todayInBerlin()}
        value={date}
        onChange={(e) => onDate(e.currentTarget.value)}
      />
      <Group grow>
        <NumberInput
          label="Puffer davor (Tage)"
          min={0}
          max={14}
          allowDecimal={false}
          clampBehavior="strict"
          value={before}
          onChange={(v) => onBefore(Number(v) || 0)}
        />
        <NumberInput
          label="Puffer danach (Tage)"
          min={0}
          max={14}
          allowDecimal={false}
          clampBehavior="strict"
          value={after}
          onChange={(v) => onAfter(Number(v) || 0)}
        />
      </Group>
    </>
  );
}

/** "Termin planen". Mount it only while open; loads the visits if not given. */
export function ScheduleVisitDialog({
  patientId,
  sessions: given,
  onClose,
  onDone,
}: {
  patientId: string;
  sessions?: RecordingSession[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [loaded, setLoaded] = useState<RecordingSession[] | null>(null);
  const [chosen, setChosen] = useState<PlannableVisitType | null>(null);
  const [date, setDate] = useState(todayInBerlin);
  const [buffer, setBuffer] = useState<{ before: number; after: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const sessions = given ?? loaded;

  useEffect(() => {
    if (given) return;
    let cancelled = false;
    getPatient(patientId)
      .then((patient) => {
        if (!cancelled) setLoaded(patient.sessions);
      })
      .catch((err) => {
        if (!cancelled) setError(getActionError(err, 'Die Termine konnten nicht geladen werden.'));
      });
    return () => {
      cancelled = true;
    };
  }, [patientId, given]);

  const type = chosen ?? (sessions ? defaultType(sessions) : null);
  const { before, after } = buffer ?? DEFAULT_BUFFER[type ?? 'FURTHER'];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!type) return;
    setSaving(true);
    setError('');
    try {
      await createSession(patientId, {
        visit_type: type,
        planned_date: date,
        days_before: before,
        days_after: after,
      });
      onDone();
      onClose();
    } catch (err) {
      setError(getActionError(err, 'Der Termin konnte nicht geplant werden.'));
      setSaving(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title="Termin planen" size="sm" centered>
      <form onSubmit={handleSubmit}>
        <Stack gap="md">
          <Select
            label="Art des Termins"
            allowDeselect={false}
            disabled={!sessions}
            data={(sessions ? plannableTypes(sessions) : []).map((t) => ({
              value: t,
              label: VISIT_TYPE_LABEL[t],
            }))}
            value={type}
            onChange={(v) => {
              setChosen(v as PlannableVisitType);
              setBuffer(null);
            }}
          />
          <DateAndBuffer
            date={date}
            before={before}
            after={after}
            onDate={setDate}
            onBefore={(v) => setBuffer({ before: v, after })}
            onAfter={(v) => setBuffer({ before, after: v })}
          />
          {error && <Alert color="red">{error}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose} disabled={saving}>Abbrechen</Button>
            <Button type="submit" loading={saving} disabled={!type || !date}>Planen</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

/** "Verschieben". Mount it only while open. */
export function RescheduleDialog({
  patientId,
  session,
  onClose,
  onDone,
}: {
  patientId: string;
  session: RecordingSession;
  onClose: () => void;
  onDone: () => void;
}) {
  const planned = session.planned_date!;
  const [date, setDate] = useState(() => {
    const today = todayInBerlin();
    return planned > today ? planned : today;
  });
  const [before, setBefore] = useState(
    session.window_start ? diffDays(session.window_start, planned) : 0,
  );
  const [after, setAfter] = useState(
    session.window_end ? diffDays(planned, session.window_end) : 0,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await rescheduleSession(patientId, session.id, {
        planned_date: date,
        days_before: before,
        days_after: after,
      });
      onDone();
      onClose();
    } catch (err) {
      setError(getActionError(err, 'Der Termin konnte nicht verschoben werden.'));
      setSaving(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={`${session.label} verschieben`} size="sm" centered>
      <form onSubmit={handleSubmit}>
        <Stack gap="md">
          <DateAndBuffer
            date={date}
            before={before}
            after={after}
            onDate={setDate}
            onBefore={setBefore}
            onAfter={setAfter}
          />
          {error && <Alert color="red">{error}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose} disabled={saving}>Abbrechen</Button>
            <Button type="submit" loading={saving} disabled={!date}>Verschieben</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
