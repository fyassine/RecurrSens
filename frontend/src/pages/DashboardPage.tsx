import { useEffect, useState, useCallback, useMemo } from 'react';
import axios from 'axios';
import { Alert, Button, Title, Tooltip } from '@mantine/core';
import { Download } from 'lucide-react';
import { getPatients } from '../api/client';
import { runExport } from '../utils/runExport';
import type { Patient } from '../types';
import PatientList, { type DashboardFilter } from '../components/PatientList';
import CreatePatientDialog from '../components/CreatePatientDialog';
import VisitTimeline from '../components/VisitTimeline';
import { useAppData } from '../context/AppDataContext';
import NoRoleAlert from '../components/NoRoleAlert';

const FILTER_LABELS: Record<DashboardFilter, string> = {
  ALL: 'Alle Patienten',
  PRE_OP: 'Prä-OP',
  POST_OP: 'Post-OP',
  RP: 'RP Vorhersagen',
};

function SummarySegment({
  title,
  value,
  active = false,
  tooltip,
  onClick,
}: {
  title: string;
  value: number;
  active?: boolean;
  tooltip?: string;
  onClick: () => void;
}) {
  const btn = (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="flex min-w-0 flex-1 cursor-pointer items-baseline justify-between gap-3 border-0 border-b-2 border-r border-solid bg-transparent px-3 py-2 text-left last:border-r-0 hover:bg-[var(--app-header-bg)]"
      style={{
        borderBottomColor: active ? 'var(--app-primary)' : 'transparent',
        borderRightColor: 'var(--app-border)',
        font: 'inherit',
      }}
    >
      <span
        className="truncate text-[13px]"
        style={{ color: active ? 'var(--app-primary)' : 'var(--app-text-secondary)', fontWeight: active ? 600 : 400 }}
      >
        {title}
      </span>
      <span
        className="text-base font-semibold tabular-nums"
        style={{ color: 'var(--app-text)' }}
      >
        {value}
      </span>
    </button>
  );
  return tooltip ? (
    <Tooltip label={tooltip} position="bottom" withArrow openDelay={400}>
      {btn}
    </Tooltip>
  ) : (
    btn
  );
}

export default function DashboardPage() {
  const { userRole, roleStatus, setNotificationCount, setPatients: setGlobalPatients } = useAppData();
  const [patients, setPatients] = useState<Patient[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportingNew, setExportingNew] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeFilter, setActiveFilter] = useState<DashboardFilter | null>(null);

  const handleExport = async () => {
    setExporting(true);
    try {
      const ids = selectedIds.size > 0 ? [...selectedIds] : undefined;
      if (await runExport(ids) && ids) setSelectedIds(new Set());
    } finally {
      setExporting(false);
    }
  };

  // Always everything new in the caller's scope, whatever is filtered or selected.
  const handleExportNew = async () => {
    setExportingNew(true);
    try {
      await runExport(undefined, true);
    } finally {
      setExportingNew(false);
    }
  };

  const fetchPatients = useCallback(async () => {
    setFetchError('');
    try {
      const data = await getPatients();
      setPatients(data);
      setGlobalPatients(data);
    } catch (err) {
      // 401 is handled by the interceptor (refresh / redirect); surface anything
      // else so the user isn't shown a silently-empty dashboard.
      if (!(axios.isAxiosError(err) && err.response?.status === 401)) {
        setFetchError('Patienten konnten nicht geladen werden. Bitte laden Sie die Seite neu.');
      }
    } finally {
      setLoading(false);
    }
  }, [setGlobalPatients]);

  useEffect(() => {
    fetchPatients();
  }, [fetchPatients]);

  const [timelineVersion, setTimelineVersion] = useState(0);
  const handleChanged = useCallback(() => {
    fetchPatients();
    setTimelineVersion((v) => v + 1);
  }, [fetchPatients]);

  const handleCardClick = (filter: DashboardFilter) => {
    setActiveFilter((prev) => (prev === filter ? null : filter));
  };

  const stats = useMemo(() => {
    return {
      total: patients.length,
      waitingPre: patients.filter(
        (p) => p.status === 'NEW' || p.status === 'CONSENT_GIVEN' || p.status === 'PRE_OP_DONE',
      ).length,
      waitingPost: patients.filter(
        (p) => p.status === 'POST_OP_STARTED' || p.status === 'POST_OP_DONE',
      ).length,
    };
  }, [patients]);

  const todayNotifications = useMemo(() => {
    const todayMs = new Date().setHours(0, 0, 0, 0);
    const notifiedIds = new Set<string>();
    for (const p of patients) {
      const updatedMs = new Date(p.updated_at).getTime();
      const hasEvent =
        (p.status === 'POST_OP_DONE' && updatedMs >= todayMs) ||
        (p.current_prediction_pre !== 'TODO' && p.current_prediction_pre !== 'FAILED' && updatedMs >= todayMs) ||
        (!!p.deleted_at && new Date(p.deleted_at).getTime() >= todayMs) ||
        (new Date(p.created_at).getTime() >= todayMs);
      if (hasEvent) notifiedIds.add(p.id);
    }
    return notifiedIds.size;
  }, [patients]);

  useEffect(() => {
    setNotificationCount(todayNotifications);
  }, [todayNotifications, setNotificationCount]);

  if (roleStatus === 'loaded' && !userRole) {
    return (
      <div>
        <Title order={3} fz={20} fw={600} mb="md">
          Patienten
        </Title>
        <NoRoleAlert />
      </div>
    );
  }

  return (
    <div>
      {/* Page header */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
        <Title order={3} fz={20} fw={600}>
          Patienten
        </Title>
        {userRole && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="light"
              leftSection={<Download size={16} />}
              onClick={handleExportNew}
              loading={exportingNew}
            >
              Alle neuen Sprachproben herunterladen
            </Button>
            <CreatePatientDialog onCreated={handleChanged} buttonSize="sm" />
          </div>
        )}
      </div>

      {roleStatus === 'error' && (
        <Alert color="red" mb="md">
          Ihre Benutzerrolle konnte nicht geladen werden. Bitte laden Sie die Seite neu.
        </Alert>
      )}

      {fetchError && (
        <Alert color="red" mb="md" withCloseButton onClose={() => setFetchError('')}>
          {fetchError}
        </Alert>
      )}

      <VisitTimeline patients={patients} refreshKey={timelineVersion} onChanged={handleChanged} />

      {/* Compact summary strip (also acts as filter) */}
      <div className="section mb-3 flex flex-wrap" role="group" aria-label="Filter nach Status">
        <SummarySegment
          title="Alle Patienten"
          value={stats.total}
          active={activeFilter === 'ALL'}
          tooltip="Alle aktiven Patienten in der Datenbank"
          onClick={() => handleCardClick('ALL')}
        />
        <SummarySegment
          title="Prä-OP"
          value={stats.waitingPre}
          active={activeFilter === 'PRE_OP'}
          tooltip="Patienten ohne begonnene Post-OP-Aufnahme"
          onClick={() => handleCardClick('PRE_OP')}
        />
        <SummarySegment
          title="Post-OP"
          value={stats.waitingPost}
          active={activeFilter === 'POST_OP'}
          tooltip="Patienten mit begonnener oder abgeschlossener Post-OP-Aufnahme"
          onClick={() => handleCardClick('POST_OP')}
        />
      </div>

      {activeFilter && (
        <div className="mb-3 flex items-center gap-2 text-[13px] text-[var(--app-text-secondary)]">
          Filter: <strong className="font-semibold text-[var(--app-text)]">{FILTER_LABELS[activeFilter]}</strong>
          <button
            type="button"
            onClick={() => setActiveFilter(null)}
            className="cursor-pointer border-0 bg-transparent p-0 text-[13px] text-[var(--app-primary)] underline"
          >
            zurücksetzen
          </button>
        </div>
      )}

      <PatientList
        patients={patients}
        loading={loading}
        onRefresh={handleChanged}
        selectedIds={selectedIds}
        onSelectionChange={setSelectedIds}
        activeFilter={activeFilter}
        onExport={handleExport}
        exporting={exporting}
        exportCount={selectedIds.size}
      />
    </div>
  );
}
