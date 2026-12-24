import { useEffect, useState, useCallback, useMemo } from 'react';
import axios from 'axios';
import { Alert, Button, Title } from '@mantine/core';
import { Download } from 'lucide-react';
import { getPatients } from '../api/client';
import { runExport } from '../utils/runExport';
import type { Patient } from '../types';
import CreatePatientDialog from '../components/CreatePatientDialog';
import { useAppData } from '../context/AppDataContext';
import NoRoleAlert from '../components/NoRoleAlert';
import WeekPlanLayout from '../components/dashboard/WeekPlanLayout';

export default function DashboardPage() {
  const { userRole, roleStatus, setNotificationCount, setPatients: setGlobalPatients } = useAppData();
  const [patients, setPatients] = useState<Patient[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportingNew, setExportingNew] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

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
    <div className="dashboard min-w-0">
      {/* Page header */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
        <Title order={3} fz={20} fw={600}>
          Patienten
        </Title>
        {userRole && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="default"
              leftSection={<Download size={16} />}
              onClick={handleExportNew}
              loading={exportingNew}
            >
              Neue Sprachproben herunterladen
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

      <WeekPlanLayout
        patients={patients}
        loading={loading}
        refreshKey={timelineVersion}
        onChanged={handleChanged}
        table={{
          selectedIds,
          onSelectionChange: setSelectedIds,
          onExport: handleExport,
          exporting,
          exportCount: selectedIds.size,
        }}
      />
    </div>
  );
}
