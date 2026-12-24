import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Loader, Select, Tooltip } from '@mantine/core';
import { AlertTriangle, LockOpen } from 'lucide-react';
import { getActionError, getCenters, getTimeline } from '../api/client';
import { useAppData } from '../context/AppDataContext';
import type { Center, Patient, ReleaseEntry, Timeline, TimelineEntry } from '../types';
import { diffDays, formatDay, formatShortDay, formatWeekday, formatWindow } from '../lib/days';
import { layoutTimeline } from '../lib/timelineLayout';
import { VISIT_STATE } from '../lib/visits';
import ReleasePostOpDialog from './ReleasePostOpDialog';

const DAY_WIDTH = 96;
const GAP_WIDTH = 96;
const NO_CENTER = 'none';
// Inline: the unlayered global button font beats Tailwind's layered utilities.
const CHIP_FONT = { fontSize: 12 };

const shortName = (e: TimelineEntry | ReleaseEntry) => e.patient_number ?? e.patient_id;

function preOpAge(preOp: string, today: string): string {
  const days = diffDays(preOp, today);
  if (days === 0) return 'Prä-OP heute';
  return `Prä-OP vor ${days} ${days === 1 ? 'Tag' : 'Tagen'}`;
}

function details(e: TimelineEntry): string {
  const window = formatWindow(e.window_start, e.window_end);
  return `Patient ${e.patient_id}, geplant ${formatDay(e.planned_date)}${window ? `, Zeitfenster ${window}` : ''}`;
}

export default function VisitTimeline({
  patients,
  refreshKey = 0,
  onChanged,
}: {
  patients: Patient[];
  /** Change it to reload, e.g. after a patient was created or changed. */
  refreshKey?: number;
  /** Called after a release; should reload the patients and change `refreshKey`. */
  onChanged: () => void;
}) {
  // Held here so that reloading the body does not unmount the dialog.
  const [releaseFor, setReleaseFor] = useState<ReleaseEntry | null>(null);
  const { userRole } = useAppData();
  const isSuperAdmin = userRole === 'SUPER_ADMIN';
  const [centers, setCenters] = useState<Center[]>([]);
  const [centersError, setCentersError] = useState(false);
  const [center, setCenter] = useState<string | null>(null);
  // Tagged with its center, so another center's answer is never shown.
  const [result, setResult] = useState<{ key: string; data?: Timeline; error?: string } | null>(null);

  const key = isSuperAdmin ? center : userRole ? 'own' : null;

  useEffect(() => {
    if (!isSuperAdmin) return;
    let cancelled = false;
    getCenters()
      .then((data) => {
        if (cancelled) return;
        setCenters(data);
        setCentersError(false);
      })
      .catch(() => {
        if (!cancelled) setCentersError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [isSuperAdmin, refreshKey]);

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    getTimeline(key === 'own' ? undefined : key)
      .then((data) => {
        if (!cancelled) setResult({ key, data });
      })
      .catch((err) => {
        if (!cancelled) {
          setResult({ key, error: getActionError(err, 'Die Termine konnten nicht geladen werden.') });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [key, refreshKey]);

  if (!userRole) return null;

  const current = result && result.key === key ? result : null;
  const options = [
    ...centers.map((c) => ({ value: c.id, label: c.name })),
    ...(patients.some((p) => p.center === null) ? [{ value: NO_CENTER, label: 'Ohne Zentrum' }] : []),
  ];

  let body: React.ReactNode;
  if (!key) {
    body = <Note>Bitte wählen Sie ein Zentrum, um die Termine zu sehen.</Note>;
  } else if (!current) {
    body = (
      <div className="flex justify-center py-4" role="status" aria-label="Termine werden geladen">
        <Loader size="sm" />
      </div>
    );
  } else if (current.error || !current.data) {
    body = <Alert color="red" m="xs">{current.error}</Alert>;
  } else {
    body = <TimelineBody timeline={current.data} onRelease={setReleaseFor} />;
  }

  return (
    <section className="section mb-3 min-w-0" aria-label="Terminübersicht">
      <div className="section-header flex-wrap justify-between border-t-0">
        <h2 className="section-title m-0">Termine</h2>
        {isSuperAdmin && (
          <Select
            size="xs"
            aria-label="Zentrum für die Terminübersicht"
            placeholder="Zentrum wählen"
            data={options}
            value={center}
            onChange={setCenter}
            allowDeselect={false}
          />
        )}
      </div>
      {centersError && isSuperAdmin && (
        <Alert color="red" m="xs">Zentren konnten nicht geladen werden.</Alert>
      )}
      {body}
      {releaseFor && (
        <ReleasePostOpDialog
          patient={{ id: releaseFor.patient, patient_id: releaseFor.patient_id }}
          onClose={() => setReleaseFor(null)}
          onDone={onChanged}
        />
      )}
    </section>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="m-0 px-3 py-3 text-[13px] text-[var(--app-text-secondary)]">{children}</p>;
}

function TimelineBody({
  timeline,
  onRelease,
}: {
  timeline: Timeline;
  onRelease: (entry: ReleaseEntry) => void;
}) {
  const navigate = useNavigate();
  const { today, entries, to_release: toRelease } = timeline;
  const layout = useMemo(() => layoutTimeline(entries, today), [entries, today]);
  const open = (e: TimelineEntry | ReleaseEntry) =>
    navigate(`/details/${e.patient}`, { state: { patientLabel: e.patient_id } });

  if (entries.length === 0 && toRelease.length === 0) return <Note>Keine offenen Termine geplant.</Note>;

  const template = layout.columns
    .map((c) => `${c.kind === 'day' ? DAY_WIDTH : GAP_WIDTH}px`)
    .join(' ');

  return (
    <>
      {toRelease.length > 0 && (
        <div className="border-b border-[var(--app-primary)] px-3 py-2" role="group" aria-label="Freizuschaltende Patienten">
          <h3 className="m-0 mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-[var(--app-primary)]">
            <LockOpen size={14} aria-hidden />
            Freizuschalten ({toRelease.length})
          </h3>
          <ul className="m-0 flex max-h-40 list-none flex-wrap gap-2 overflow-y-auto p-0">
            {toRelease.map((entry) => (
              <li
                key={entry.patient}
                className="flex overflow-hidden rounded border border-solid border-[var(--app-primary)]"
              >
                <button
                  type="button"
                  onClick={() => open(entry)}
                  className="cursor-pointer border-0 bg-[var(--app-surface)] px-2 py-1 text-[var(--app-text)]"
                  style={CHIP_FONT}
                >
                  <strong>{shortName(entry)}</strong>
                  {entry.pre_op_date && ` · ${preOpAge(entry.pre_op_date, today)}`}
                </button>
                <button
                  type="button"
                  onClick={() => onRelease(entry)}
                  aria-label={`Post-OP für ${entry.patient_id} freischalten`}
                  className="cursor-pointer border-0 border-l border-solid border-[var(--app-primary)] bg-[var(--app-surface)] px-2 py-1 font-semibold text-[var(--app-primary)]"
                  style={CHIP_FONT}
                >
                  Freischalten
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {layout.overdue.length > 0 && (
        <div className="border-b border-[var(--app-danger)] px-3 py-2" role="group" aria-label="Überfällige Termine">
          <h3 className="m-0 mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-[var(--app-danger)]">
            <AlertTriangle size={14} aria-hidden />
            Überfällig ({layout.overdue.length})
          </h3>
          <ul className="m-0 flex max-h-40 list-none flex-wrap gap-2 overflow-y-auto p-0">
            {layout.overdue.map(({ entry, daysSince }) => (
              <li key={entry.session_id}>
                <Tooltip label={details(entry)} events={{ hover: true, focus: true, touch: false }}>
                  <button
                    type="button"
                    onClick={() => open(entry)}
                    className="cursor-pointer rounded border border-solid border-[var(--app-danger)] bg-[var(--app-surface)] px-2 py-1 text-[var(--app-text)]"
                    style={CHIP_FONT}
                  >
                    <strong>{entry.label} {shortName(entry)}</strong>
                    {` · seit ${daysSince} ${daysSince === 1 ? 'Tag' : 'Tagen'}`}
                  </button>
                </Tooltip>
              </li>
            ))}
          </ul>
        </div>
      )}

      {entries.length > 0 && (
        <div className="max-h-[320px] overflow-auto px-3 pb-2">
          <div
            className="grid w-max gap-y-1.5"
            style={{ gridTemplateColumns: template, gridAutoRows: 'min-content' }}
          >
            {layout.columns.map((c, i) => (
              <div
                key={i}
                className="sticky top-0 z-20 whitespace-nowrap border-0 border-b-2 border-solid border-[var(--app-border)] bg-[var(--app-surface)] px-1 pb-1 pt-2 text-center text-[11px] tabular-nums text-[var(--app-text-secondary)]"
                style={{ gridColumn: i + 1, gridRow: 1 }}
              >
                {c.kind === 'gap' ? (
                  `… ${c.days} Tage …`
                ) : c.date === today ? (
                  <strong className="text-[var(--app-primary)]">heute {formatShortDay(c.date)}</strong>
                ) : (
                  `${formatWeekday(c.date)} ${formatShortDay(c.date)}`
                )}
              </div>
            ))}
            {layout.items.map(({ entry, column, from, to, lane }) => (
              <div key={entry.session_id} className="contents">
                <div
                  aria-hidden
                  data-testid="timeline-buffer"
                  className="rounded bg-[var(--app-primary)] opacity-15"
                  style={{ gridColumn: `${from + 1} / ${to + 2}`, gridRow: lane + 2 }}
                />
                <Tooltip label={details(entry)} events={{ hover: true, focus: true, touch: false }}>
                  <button
                    type="button"
                    onClick={() => open(entry)}
                    aria-label={`${entry.label} ${shortName(entry)}, ${VISIT_STATE[entry.state].text}, ${details(entry)}`}
                    className={`z-10 m-0.5 min-w-0 cursor-pointer rounded border border-[var(--app-primary)] bg-[var(--app-surface)] px-1 py-1 leading-tight text-[var(--app-text)] [overflow-wrap:anywhere] ${entry.state === 'PLANNED' ? 'border-dashed' : 'border-solid font-semibold'}`}
                    style={{ ...CHIP_FONT, gridColumn: column + 1, gridRow: lane + 2 }}
                  >
                    {entry.label} {shortName(entry)}
                  </button>
                </Tooltip>
              </div>
            ))}
          </div>
        </div>
      )}
      {layout.items.length > 0 && (
        <p className="m-0 px-3 pb-2 text-[11px] text-[var(--app-text-secondary)]">
          Durchgezogener Rahmen: offen · gestrichelt: geplant · hinterlegt: Zeitfenster
        </p>
      )}
    </>
  );
}
