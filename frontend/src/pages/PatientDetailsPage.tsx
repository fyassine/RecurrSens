import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ActionIcon,
  Alert,
  Button,
  Checkbox,
  Group,
  Loader,
  Modal,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import {
  ArrowLeft,
  Check,
  Download,
  Pencil,
  Upload,
  ArrowLeftRight,
  CalendarPlus,
  LockOpen,
  X,
} from 'lucide-react';
import { DateInput } from '@mantine/dates';
import type { PatientDetail, PatientStatus, RecordingSession } from '../types';
import {
  getPatient,
  updatePatient,
  updateSessionVisitDate,
  completeSession,
  uploadAudioAsStaff,
  getApiError,
  getExercises,
  reassignAudioFile,
  createSession,
  AUDIO_ACCEPT_ATTR,
  isAllowedAudioFile,
} from '../api/client';
import { PatientVisitBadge } from '../components/Badges';
import VisitBar from '../components/VisitBar';
import { ScheduleVisitDialog } from '../components/VisitDialogs';
import ReleasePostOpDialog from '../components/ReleasePostOpDialog';
import { formatDay, todayInBerlin } from '../lib/days';
import { isOpenState, isPreOpDone } from '../lib/visits';
import ConfirmDialog from '../components/ConfirmDialog';
import { AudioPlayer } from '../components/AudioPlayer';
import AudioDeviceInfoBadge from '../components/AudioDeviceInfoBadge';
import RecordingAttemptsBadge from '../components/RecordingAttemptsBadge';
import { getRecordingDeviceInfo } from '../utils/deviceInfo';
import { formatDate, formatDateTime, NO_RECORDING_DATE } from '../utils';
import type { Exercise, AudioFile as AudioFileType } from '../types';
import PatientHistorySidebar from '../components/PatientHistorySidebar';
import { AiResultPanel, LegacyAiResults } from '../components/AiResultPanel';
import { useAppData } from '../context/AppDataContext';
import NoRoleAlert from '../components/NoRoleAlert';
import { runExport } from '../utils/runExport';

export default function PatientDetailsPage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const [patient, setPatient] = useState<PatientDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const { userRole, roleStatus } = useAppData();

  const fetchPatient = useCallback(async () => {
    if (!token) return;
    try {
      const data = await getPatient(token);
      setPatient(data);
    } catch {
      setError('Patient nicht gefunden.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    fetchPatient();
  }, [fetchPatient]);

  const sections = useMemo(() => (patient ? buildSections(patient) : []), [patient]);

  if (roleStatus === 'loaded' && !userRole) {
    return (
      <div className="p-4">
        <NoRoleAlert />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Loader />
      </div>
    );
  }

  if (error || !patient) {
    return (
      <div className="p-4">
        <Alert color="red">{error || 'Unbekannter Fehler'}</Alert>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1600px]">
      <PatientHeader patient={patient} onUpdated={fetchPatient} onBack={() => navigate('/')} />

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_440px] xl:grid-cols-[minmax(0,1fr)_520px]">
        <div className="min-w-0">
          <LegacyAiResults patient={patient} />
          <RecordingTabs
            tabs={sections.map((sec) => ({
              key: sec.key,
              label: sec.label,
              count: sec.audioFiles.length,
              content: (
                <AudioSection
                  section={sec}
                  sessions={patient.sessions}
                  patientId={patient.id}
                  patientStatus={patient.status}
                  onUploaded={fetchPatient}
                />
              ),
            }))}
          />
        </div>
        <PatientHistorySidebar patientId={patient.id} refreshTrigger={patient.last_activity} />
      </div>
    </div>
  );
}

function PatientHeader({
  patient,
  onUpdated,
  onBack,
}: {
  patient: PatientDetail;
  onUpdated: () => void;
  onBack: () => void;
}) {
  const { userRole } = useAppData();
  const showCenter = userRole === 'SUPER_ADMIN';
  const canEdit = userRole === 'SUPER_ADMIN';
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [pid, setPid] = useState(patient.patient_id);
  const [createdAt, setCreatedAt] = useState(patient.created_at.slice(0, 10));
  const [scheduling, setScheduling] = useState(false);
  const [releasing, setReleasing] = useState(false);

  useEffect(() => {
    setPid(patient.patient_id);
    setCreatedAt(patient.created_at.slice(0, 10));
  }, [patient]);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await runExport([patient.id]);
    } finally {
      setDownloading(false);
    }
  };

  const resetEdit = () => {
    setEditing(false);
    setPid(patient.patient_id);
    setCreatedAt(patient.created_at.slice(0, 10));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await updatePatient(patient.id, {
        patient_id: pid,
        created_at: createdAt,
      });
      setEditing(false);
      onUpdated();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="section mb-4">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pb-3 pt-2">
        <div className="min-w-0">
          <Button
            variant="subtle"
            size="compact-xs"
            leftSection={<ArrowLeft size={14} />}
            onClick={onBack}
            ml={-8}
          >
            Zurück zur Übersicht
          </Button>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2">
            {editing ? (
              <TextInput
                value={pid}
                onChange={(e) => setPid(e.currentTarget.value)}
                size="sm"
                aria-label="Patienten-ID"
                classNames={{ input: 'id-text' }}
                styles={{ input: { fontWeight: 600 } }}
              />
            ) : (
              <h1 className="id-text m-0 text-[22px] font-semibold leading-tight">{patient.patient_id}</h1>
            )}
            <PatientVisitBadge patient={patient} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {!editing && patient.can_release_post_op && (
            <Button size="xs" leftSection={<LockOpen size={14} />} onClick={() => setReleasing(true)}>
              Post-OP freischalten
            </Button>
          )}
          {!editing && !patient.deleted_at && isPreOpDone(patient.status) && (
            <Button size="xs" variant="default" leftSection={<CalendarPlus size={14} />} onClick={() => setScheduling(true)}>
              Termin planen
            </Button>
          )}
          {editing ? (
            <>
              <Button size="xs" variant="default" onClick={resetEdit}>Abbrechen</Button>
              <Button size="xs" onClick={handleSave} loading={saving}>Speichern</Button>
            </>
          ) : canEdit && (
            <Button size="xs" variant="default" leftSection={<Pencil size={14} />} onClick={() => setEditing(true)}>
              Bearbeiten
            </Button>
          )}
          <Button
            size="xs"
            variant="default"
            leftSection={<Download size={14} />}
            onClick={handleDownload}
            loading={downloading}
          >
            Herunterladen
          </Button>
        </div>
      </div>

      {patient.deleted_at && (
        <div className="border-t border-[var(--app-danger)] bg-[var(--app-header-bg)] px-4 py-1.5 text-[13px] font-medium text-[var(--app-danger)]">
          Gelöscht am {formatDateTime(patient.deleted_at)}
        </div>
      )}

      {releasing && (
        <ReleasePostOpDialog patient={patient} onClose={() => setReleasing(false)} onDone={onUpdated} />
      )}

      {scheduling && (
        <ScheduleVisitDialog
          patientId={patient.id}
          sessions={patient.sessions}
          onClose={() => setScheduling(false)}
          onDone={onUpdated}
        />
      )}

      <dl className={`m-0 grid grid-cols-2 gap-x-6 gap-y-2 border-t border-[var(--app-border)] bg-[var(--app-header-bg)] px-4 py-2 ${showCenter ? 'md:grid-cols-5' : 'md:grid-cols-4'}`}>
        {showCenter && (
          <HeaderField label="Zentrum">{patient.center_name ?? patient.center_code ?? '–'}</HeaderField>
        )}
        <HeaderField label="Erstellt am">
          {editing ? (
            <DateInput
              value={createdAt ? new Date(createdAt) : null}
              onChange={(val) => setCreatedAt(val ? val.toISOString().slice(0, 10) : createdAt)}
              valueFormat="DD.MM.YYYY"
              size="xs"
              clearable={false}
              aria-label="Erstellt am"
            />
          ) : (
            formatDate(patient.created_at)
          )}
        </HeaderField>
        <HeaderField label="OP (berechnet)">
          {patient.surgery_date ? formatDay(patient.surgery_date) : '–'}
        </HeaderField>
        <HeaderField label="Gelöscht am">{patient.deleted_at ? formatDateTime(patient.deleted_at) : '–'}</HeaderField>
        <HeaderField label="Letzte Aktivität">{formatDateTime(patient.last_activity)}</HeaderField>
      </dl>
    </div>
  );
}

function HeaderField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-[var(--app-text-secondary)]">{label}</dt>
      <dd className="m-0 mt-0.5 text-[13px] font-medium tabular-nums">{children}</dd>
    </div>
  );
}

interface RecordingTab {
  key: string;
  label: string;
  count: number;
  content: React.ReactNode;
}

/** One panel with a tab per recording phase (Prä-OP, Post-OP 1, 2, …). */
function RecordingTabs({ tabs }: { tabs: RecordingTab[] }) {
  const [activeKey, setActiveKey] = useState(tabs[0]?.key);
  const active = tabs.find((t) => t.key === activeKey) ?? tabs[0];
  if (!active) return null;

  return (
    <div className="section min-w-0">
      <div role="tablist" aria-label="Aufnahmephase" className="flex gap-0.5 overflow-x-auto border-b border-[var(--app-border)] bg-[var(--app-header-bg)] px-2">
        {tabs.map((t) => {
          const isActive = t.key === active.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              id={`rec-tab-${t.key}`}
              aria-selected={isActive}
              aria-controls={`rec-panel-${t.key}`}
              onClick={() => setActiveKey(t.key)}
              className="cursor-pointer whitespace-nowrap border-0 border-b-2 border-solid bg-transparent px-3 pb-[7px] pt-[9px]"
              style={{
                borderBottomColor: isActive ? 'var(--app-primary)' : 'transparent',
                color: isActive ? 'var(--app-primary)' : 'var(--app-text-secondary)',
                fontWeight: isActive ? 600 : 400,
                font: 'inherit',
                fontSize: 13,
              }}
            >
              {t.label}
              <span className="ml-1.5 text-[11px] font-normal text-[var(--app-text-secondary)]">{t.count}</span>
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={`rec-panel-${active.key}`} aria-labelledby={`rec-tab-${active.key}`} key={active.key}>
        {active.content}
      </div>
    </div>
  );
}

function AudioSection({
  section,
  sessions,
  patientId,
  patientStatus,
  onUploaded,
}: {
  section: AudioSectionData;
  sessions: RecordingSession[];
  patientId: string;
  patientStatus: PatientStatus;
  onUploaded: () => void;
}) {
  const { label, phase, audioFiles, date, session, onSaveDate } = section;
  const title = `${label} Aufnahmen`;
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [editingDate, setEditingDate] = useState(false);
  const [dateValue, setDateValue] = useState(toDatetimeLocal(date));
  const [savingDate, setSavingDate] = useState(false);

  const allSelected = audioFiles.length > 0 && selectedIds.size === audioFiles.length;
  const toggleAll = () => setSelectedIds(allSelected ? new Set() : new Set(audioFiles.map((f) => f.id)));

  const toggleSelect = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const handleDone = () => {
    setSelectedIds(new Set());
    setBulkOpen(false);
    onUploaded();
  };

  const handleSaveDate = async () => {
    setSavingDate(true);
    try {
      const iso = dateValue ? new Date(dateValue).toISOString() : new Date().toISOString();
      await onSaveDate(iso);
      setEditingDate(false);
      onUploaded();
    } finally {
      setSavingDate(false);
    }
  };

  return (
    <section aria-label={title}>
      <div className="section-header flex-wrap justify-between border-t-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="section-title m-0">{title}</h2>
          {editingDate ? (
            <div className="flex items-center gap-1">
              <TextInput
                type="datetime-local"
                value={dateValue}
                onChange={(e) => setDateValue(e.currentTarget.value)}
                size="xs"
                aria-label="Aufnahmedatum"
                style={{ width: 200 }}
              />
              <ActionIcon size="sm" variant="subtle" color="green" loading={savingDate} onClick={handleSaveDate} aria-label="Datum speichern">
                <Check size={14} />
              </ActionIcon>
              <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => setEditingDate(false)} aria-label="Abbrechen">
                <X size={14} />
              </ActionIcon>
            </div>
          ) : (
            <div className="flex items-center gap-1">
              <span className="text-xs tabular-nums text-[var(--app-text-secondary)]">
                {date ? formatDateTime(date) : NO_RECORDING_DATE}
              </span>
              <ActionIcon
                size="sm"
                variant="subtle"
                color="gray"
                aria-label="Datum bearbeiten"
                onClick={() => {
                  setDateValue(toDatetimeLocal(date) || toDatetimeLocal(new Date().toISOString()));
                  setEditingDate(true);
                }}
              >
                <Pencil size={12} />
              </ActionIcon>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {audioFiles.length > 0 && (
            <>
              <Checkbox
                size="xs"
                checked={allSelected}
                indeterminate={selectedIds.size > 0 && !allSelected}
                onChange={toggleAll}
                aria-label="Alle Aufnahmen auswählen"
                mr={4}
              />
              <Button size="compact-xs" variant="subtle" onClick={toggleAll}>
                {allSelected ? 'Auswahl aufheben' : 'Alle auswählen'}
              </Button>
              {selectedIds.size > 0 && (
                <Button
                  size="compact-xs"
                  variant="default"
                  leftSection={<ArrowLeftRight size={12} />}
                  onClick={() => setBulkOpen(true)}
                >
                  Zuordnung ändern ({selectedIds.size})
                </Button>
              )}
            </>
          )}
          {section.canUpload && (
            <ManualUpload
              patientId={patientId}
              phase={phase}
              label={label}
              sessionId={session?.id}
              onDone={onUploaded}
              buttonLabel={audioFiles.length > 0 ? 'Hochladen' : 'Dateien hochladen'}
              existingFiles={audioFiles}
            />
          )}
        </div>
      </div>

      {session && (
        <VisitBar
          patientId={patientId}
          session={session}
          hasRecordings={audioFiles.some((f) => f.session === session.id)}
          onChanged={onUploaded}
        />
      )}

      {session && (
        // The first legacy visit also lists session-less recordings, which were never part of its analysis.
        <AiResultPanel session={session} hasRecordings={audioFiles.some((f) => f.session === session.id)} />
      )}

      {audioFiles.length === 0 ? (
        <div className="px-3 py-3 text-[13px] text-[var(--app-text-secondary)]">
          Keine Aufnahmen für {label} vorhanden.
        </div>
      ) : (
        <div className="grid gap-px bg-[var(--app-border)] sm:grid-cols-2">
          {audioFiles.map((f, i) => (
            <div key={f.id} className="bg-[var(--app-surface)] px-3 py-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Checkbox
                    size="xs"
                    checked={selectedIds.has(f.id)}
                    onChange={() => toggleSelect(f.id)}
                    aria-label={`Aufnahme ${i + 1} auswählen`}
                  />
                  <span className="text-[13px] font-medium">Aufnahme {i + 1}</span>
                  {f.exercise_id && (
                    <span className="truncate text-xs text-[var(--app-text-secondary)]">{f.exercise_id}</span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <RecordingAttemptsBadge attemptCount={f.attempt_count} rejected={f.rejected_attempts} />
                  <AudioDeviceInfoBadge info={f.device_info} />
                </div>
              </div>
              <AudioPlayer fileId={f.id} />
            </div>
          ))}
        </div>
      )}

      <BulkReassignDialog
        open={bulkOpen}
        fileIds={Array.from(selectedIds)}
        sessions={sessions}
        patientId={patientId}
        patientStatus={patientStatus}
        defaultPhase={phase}
        onClose={() => setBulkOpen(false)}
        onDone={handleDone}
        onPartlyDone={onUploaded}
      />
    </section>
  );
}

interface AudioSectionData {
  key: string;
  label: string;
  phase: 'PRE_OP' | 'POST_OP';
  audioFiles: AudioFileType[];
  date: string | null;
  session?: RecordingSession;
  onSaveDate: (isoDate: string) => Promise<unknown>;
  canUpload: boolean;
}

// One section per visit. Recordings without a session predate visits: they belong
// to the first pre-op visit and to the first legacy post-op visit (or, if there is
// none, to a section of their own).
function buildSections(patient: PatientDetail): AudioSectionData[] {
  const ofPhase = (phase: 'PRE_OP' | 'POST_OP') =>
    patient.sessions
      .filter((s) => s.phase === phase)
      .sort((a, b) => a.session_number - b.session_number);
  const preOp = ofPhase('PRE_OP');
  const postOp = ofPhase('POST_OP');
  const firstLegacy = postOp.find((s) => s.visit_type === 'LEGACY');
  const loosePost = patient.audio_files_post.filter((f) => f.session === null);
  const savePreDate = (iso: string) => updatePatient(patient.id, { pre_op_date: iso });
  const savePostDate = (iso: string) => updatePatient(patient.id, { post_op_date: iso });
  const saveVisitDate = (id: string) => (iso: string) => updateSessionVisitDate(patient.id, id, iso);
  const visitDate = (s: RecordingSession) => s.visit_date ?? s.completed_at;

  const sections: AudioSectionData[] = (preOp.length > 0 ? preOp : [undefined]).map((session, i) => ({
    // The first keeps its key when its row is created mid-upload, so the open dialog survives.
    key: i === 0 ? 'pre' : session!.id,
    label: session?.label ?? 'Prä-OP',
    phase: 'PRE_OP',
    audioFiles: patient.audio_files_pre.filter(
      (f) => f.session === (session?.id ?? null) || (i === 0 && f.session === null),
    ),
    date: i === 0 ? patient.pre_op_date : visitDate(session!),
    session,
    onSaveDate: i === 0 ? savePreDate : saveVisitDate(session!.id),
    canUpload: true,
  }));

  if (!firstLegacy && loosePost.length > 0) {
    sections.push({
      key: 'post-loose',
      label: 'Post-OP',
      phase: 'POST_OP',
      audioFiles: loosePost,
      date: patient.post_op_date,
      onSaveDate: savePostDate,
      // Without a visit the server would file a staff upload somewhere else.
      canUpload: false,
    });
  }

  for (const session of postOp) {
    const first = session === firstLegacy;
    sections.push({
      key: session.id,
      label: session.label,
      phase: 'POST_OP',
      audioFiles: [
        ...patient.audio_files_post.filter((f) => f.session === session.id),
        ...(first ? loosePost : []),
      ],
      date: first ? patient.post_op_date : visitDate(session),
      session,
      onSaveDate: first ? savePostDate : saveVisitDate(session.id),
      canUpload: true,
    });
  }

  return sections;
}

function BulkReassignDialog({
  open,
  fileIds,
  sessions,
  patientId,
  patientStatus,
  defaultPhase,
  onClose,
  onDone,
  onPartlyDone,
}: {
  open: boolean;
  fileIds: string[];
  sessions: RecordingSession[];
  patientId: string;
  patientStatus: PatientStatus;
  defaultPhase: 'PRE_OP' | 'POST_OP';
  onClose: () => void;
  onDone: () => void;
  /** Some files moved before a failure: reload the lists, keep the dialog open. */
  onPartlyDone: () => void;
}) {
  const [selectedPhase, setSelectedPhase] = useState<'PRE_OP' | 'POST_OP'>(
    defaultPhase === 'PRE_OP' ? 'POST_OP' : 'PRE_OP',
  );
  const [selectedSession, setSelectedSession] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  /** The visit this dialog created: a retry reuses it, and it is completed once all files are in. */
  const createdRef = useRef<string | null>(null);

  useEffect(() => {
    if (open) {
      createdRef.current = null;
      setSelectedPhase(defaultPhase === 'PRE_OP' ? 'POST_OP' : 'PRE_OP');
      setSelectedSession('');
      setError('');
    }
  }, [open, defaultPhase]);

  const filteredSessions = sessions.filter((s) => s.phase === selectedPhase);

  const isNewVisit = selectedSession === 'NEW_VISIT';
  const canCreate = selectedPhase === 'POST_OP' && isPreOpDone(patientStatus);
  const showSessionDropdown =
    selectedPhase === 'POST_OP'
      ? canCreate || filteredSessions.length > 0
      : filteredSessions.length > 1;

  const sessionOptions = [
    { value: '', label: 'Keine Sitzung' },
    ...filteredSessions.map((s) => ({ value: s.id, label: s.label })),
    ...(canCreate ? [{ value: 'NEW_VISIT', label: '+ Neue Post-OP Sitzung anlegen' }] : []),
  ];

  const handleSave = async () => {
    setSaving(true);
    setError('');
    let done = 0;
    try {
      let targetSessionId: string | null = null;
      if (isNewVisit) {
        const s = await createSession(patientId, {
          visit_type: 'FURTHER',
          planned_date: todayInBerlin(),
        });
        createdRef.current = s.id;
        setSelectedSession(s.id);
        targetSessionId = s.id;
      } else if (!showSessionDropdown) {
        targetSessionId = filteredSessions[0]?.id ?? null;
      } else {
        targetSessionId = selectedSession || null;
      }
      // Reassign sequentially, stopping at the first failure. There is no
      // backend batch endpoint, so a mid-loop failure leaves earlier files
      // already reassigned — tell the admin to re-check rather than silently
      // reporting a generic error.
      for (const fileId of fileIds) {
        await reassignAudioFile(fileId, selectedPhase, targetSessionId);
        done += 1;
      }
      if (targetSessionId && targetSessionId === createdRef.current) {
        await completeSession(patientId, targetSessionId);
      }
      onDone();
    } catch (err) {
      const message =
        done === fileIds.length
          ? 'Die Aufnahmen wurden zugeordnet, der Besuch konnte aber nicht abgeschlossen werden.'
          : done > 0
          ? `Zuordnung teilweise fehlgeschlagen (${done} von ${fileIds.length} übernommen). Bitte prüfen Sie die Zuordnung.`
          : 'Zuordnung konnte nicht gespeichert werden.';
      const serverText = getApiError(err);
      setError(serverText ? `${message} ${serverText}` : message);
      if (done > 0) onPartlyDone();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      opened={open}
      onClose={onClose}
      title={`Zuordnung ändern (${fileIds.length} ${fileIds.length === 1 ? 'Aufnahme' : 'Aufnahmen'})`}
      size="sm"
      centered
    >
      <Stack gap="md">
        <Text size="sm" c="dimmed">
          Wählen Sie die neue Phase und Sitzung für {fileIds.length === 1 ? 'diese Aufnahme' : 'alle ausgewählten Aufnahmen'}.
        </Text>
        <Select
          label="Phase"
          value={selectedPhase}
          onChange={(v) => {
            setSelectedPhase((v as 'PRE_OP' | 'POST_OP') || 'PRE_OP');
            setSelectedSession('');
          }}
          data={[
            { value: 'PRE_OP', label: 'Prä-OP' },
            { value: 'POST_OP', label: 'Post-OP' },
          ]}
          allowDeselect={false}
        />
        {showSessionDropdown && (
          <>
            <Select
              label="Sitzung"
              value={selectedSession}
              onChange={(v) => setSelectedSession(v ?? '')}
              data={sessionOptions}
            />
            {isNewVisit && (
              <Alert color="cyan">
                Es wird eine weitere Aufnahme für heute angelegt und nach dem Zuordnen abgeschlossen.
              </Alert>
            )}
          </>
        )}
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={saving}>Abbrechen</Button>
          <Button onClick={handleSave} loading={saving}>Speichern</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

const EXERCISE_GROUPS = [
  { label: 'Vokal I', prefix: 'i_' },
  { label: 'Vokal A', prefix: 'a_' },
  { label: 'Vokal U', prefix: 'u_' },
  { label: 'Sonstiges', ids: ['iau', 'phrase', 'happy_birthday'] as string[] },
] as const;

function shortExerciseLabel(title: string): string {
  return title.replace(/^Vokal [IiAaUu]\s*/i, '').replace(/^Vokalfolge\s*/i, '');
}

function ManualUpload({
  patientId,
  phase,
  label,
  onDone,
  buttonLabel = 'Hochladen',
  existingFiles = [],
  sessionId,
}: {
  patientId: string;
  phase: 'PRE_OP' | 'POST_OP';
  label: string;
  onDone: () => void;
  buttonLabel?: string;
  existingFiles?: AudioFileType[];
  sessionId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [files, setFiles] = useState<Record<string, File>>({});
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingConflicts, setPendingConflicts] = useState<Exercise[]>([]);
  const confirmedRef = useRef(false);
  const { userRole } = useAppData();
  // Only super admins may replace a recording; for everyone else a filled slot is closed.
  const canReplace = userRole === 'SUPER_ADMIN';
  const filledIds = new Set(
    existingFiles
      .filter((f) => !sessionId || f.session == null || f.session === sessionId)
      .map((f) => f.exercise_id),
  );
  const isBlocked = (exerciseId: string) => !canReplace && filledIds.has(exerciseId);

  const handleOpen = async () => {
    setOpen(true);
    setError('');
    setNotice('');
    const ex = await getExercises();
    setExercises(ex);
  };

  // Skipped exercises are not part of the staff data; such visits are completed by button.
  const completeIfAllRecorded = async () => {
    const fresh = await getPatient(patientId);
    const visit = fresh.sessions.find((s) =>
      sessionId ? s.id === sessionId : s.phase === phase && isOpenState(s.state),
    );
    if (!visit || !isOpenState(visit.state)) return;
    const recorded = new Set(
      fresh.audio_files.filter((f) => f.session === visit.id).map((f) => f.exercise_id),
    );
    if (exercises.every((ex) => ex.is_active === false || recorded.has(ex.exercise_id))) {
      await completeSession(patientId, visit.id);
    } else {
      setNotice('Der Besuch bleibt offen. Sie können ihn mit „Besuch abschließen“ abschließen.');
    }
  };

  const handleUpload = async () => {
    const queue = exercises.filter((ex) => files[ex.exercise_id] && !isBlocked(ex.exercise_id));
    const selected = queue.map((ex) => files[ex.exercise_id]);
    if (selected.length === 0) {
      setError('Bitte mindestens eine Datei auswählen.');
      return;
    }
    const invalid = selected.find((f) => !isAllowedAudioFile(f.name));
    if (invalid) {
      setError(`Nicht unterstütztes Audioformat: ${invalid.name}`);
      return;
    }

    if (canReplace && !confirmedRef.current) {
      const conflicts = exercises.filter(
        (ex) => files[ex.exercise_id] && existingFiles.some((f) => f.exercise_id === ex.exercise_id),
      );
      if (conflicts.length > 0) {
        setPendingConflicts(conflicts);
        setConfirmOpen(true);
        return;
      }
    }
    confirmedRef.current = false;

    setError('');
    setUploading(true);
    let done = 0;
    try {
      const adminDeviceInfo = getRecordingDeviceInfo(null);
      if (adminDeviceInfo.microphone) {
        adminDeviceInfo.microphone.label = 'Manuell hochgeladen (Admin)';
      }
      for (const { exercise_id } of queue) {
        await uploadAudioAsStaff(patientId, files[exercise_id], exercise_id, sessionId, adminDeviceInfo);
        done += 1;
        // Uploaded files leave the selection, so a retry only sends the rest.
        setFiles((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== exercise_id)));
      }
      await completeIfAllRecorded();
      setFiles({});
      setOpen(false);
      onDone();
    } catch (err) {
      let message = getApiError(err) ?? 'Hochladen fehlgeschlagen.';
      if (done === queue.length) {
        message += ' Alle Dateien wurden hochgeladen, der Besuch konnte aber nicht abgeschlossen werden.';
      } else if (done > 0) {
        message += ` ${done} von ${queue.length} Dateien wurden bereits hochgeladen und werden jetzt angezeigt.`;
      }
      setError(message);
      confirmedRef.current = false;
      onDone();
    } finally {
      setUploading(false);
    }
  };

  return (
    <>
      <Button size="compact-xs" variant="default" leftSection={<Upload size={12} />} onClick={handleOpen}>
        {buttonLabel}
      </Button>
      {notice && (
        <Text size="xs" c="dimmed" role="status" w="100%">{notice}</Text>
      )}
      <ConfirmDialog
        open={confirmOpen}
        title="Aufnahmen ersetzen?"
        message={
          <>
            <Text size="xs" c="dimmed" mb={4}>
              Für folgende Übungen existiert bereits eine Aufnahme:
            </Text>
            {pendingConflicts.map((e) => e.title).join(', ')}. Möchten Sie diese ersetzen?
          </>
        }
        confirmLabel="Ersetzen"
        confirmColor="yellow"
        onConfirm={() => {
          confirmedRef.current = true;
          setConfirmOpen(false);
          handleUpload();
        }}
        onCancel={() => setConfirmOpen(false)}
      />
      <Modal
        opened={open}
        onClose={() => setOpen(false)}
        title={`Hochladen (${label})`}
        size="xl"
        centered
      >
        <Text size="sm" c="dimmed" mb="md">
          Bitte wählen Sie für jede der folgenden Übungen die entsprechende Audiodatei aus.
        </Text>
        <div className="grid grid-cols-4 gap-3">
          {EXERCISE_GROUPS.map((group) => {
            const groupExercises = exercises.filter((ex) =>
              'prefix' in group
                ? ex.exercise_id.startsWith(group.prefix)
                : group.ids.includes(ex.exercise_id),
            );
            if (groupExercises.length === 0) return null;
            return (
              <div
                key={group.label}
                className="border-t-2 border-[var(--app-border)] pt-2"
              >
                <Text fw={600} size="xs" c="dimmed" mb="xs" tt="uppercase">{group.label}</Text>
                <Stack gap="xs">
                  {groupExercises.map((ex) => (
                    <div key={ex.exercise_id}>
                      <Text size="xs" fw={500} mb={4}>{shortExerciseLabel(ex.title)}</Text>
                      <Button
                        component="label"
                        size="xs"
                        disabled={isBlocked(ex.exercise_id)}
                        variant={files[ex.exercise_id] ? 'filled' : 'outline'}
                        color={files[ex.exercise_id] ? 'green' : 'brand'}
                        leftSection={<Upload size={10} />}
                        fullWidth
                      >
                        <Text size="xs" lineClamp={1}>
                          {isBlocked(ex.exercise_id)
                            ? 'Bereits vorhanden'
                            : (files[ex.exercise_id]?.name ?? 'Auswählen')}
                        </Text>
                        <input
                          type="file"
                          accept={AUDIO_ACCEPT_ATTR}
                          hidden
                          disabled={isBlocked(ex.exercise_id)}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) setFiles((prev) => ({ ...prev, [ex.exercise_id]: f }));
                          }}
                        />
                      </Button>
                    </div>
                  ))}
                </Stack>
              </div>
            );
          })}
        </div>
        {error && <Alert color="red" mt="md">{error}</Alert>}
        <Group justify="flex-end" mt="md">
          <Button variant="default" onClick={() => setOpen(false)} disabled={uploading}>
            Abbrechen
          </Button>
          <Button onClick={handleUpload} loading={uploading} px="xl">
            Alle Dateien hochladen
          </Button>
        </Group>
      </Modal>
    </>
  );
}

function toDatetimeLocal(iso: string | null): string {
  if (!iso) return '';
  return iso.slice(0, 16);
}
