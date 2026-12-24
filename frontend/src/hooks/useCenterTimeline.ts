import { useEffect, useState } from 'react';
import { getActionError, getCenters, getTimeline } from '../api/client';
import { useAppData } from '../context/AppDataContext';
import { buildWorklist } from '../lib/worklist';
import type { Center, Patient, Timeline } from '../types';

const NO_CENTER = 'none';
const STORAGE_KEY = 'dashboard.timelineCenter';

function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * The timeline of one center: the user's own, or the one a super admin looks at.
 * A super admin starts on their last pick, else on the center with the most
 * urgent task, so there is always something to see. `ready` says that
 * `patients` is complete.
 */
export function useCenterTimeline(
  patients: Patient[],
  refreshKey: number,
  { ready = true }: { ready?: boolean } = {},
) {
  const { userRole } = useAppData();
  const isSuperAdmin = userRole === 'SUPER_ADMIN';
  const [centers, setCenters] = useState<Center[]>([]);
  const [centersLoaded, setCentersLoaded] = useState(false);
  const [centersError, setCentersError] = useState(false);
  const [picked, setPicked] = useState<string | null>(readStored);
  // Tagged with its center, so another center's answer is never shown.
  const [result, setResult] = useState<{ key: string; data?: Timeline; error?: string } | null>(null);

  const options = [
    ...centers.map((c) => ({ value: c.id, label: c.name })),
    ...(patients.some((p) => p.center === null) ? [{ value: NO_CENTER, label: 'Ohne Zentrum' }] : []),
  ];

  // The pick is only used once it is known to still exist.
  const resolving = isSuperAdmin && !centersError && !(centersLoaded && ready);
  const center = !resolving && options.some((o) => o.value === picked) ? picked : null;
  // Fixed once chosen, so that a release does not switch the center away.
  if (isSuperAdmin && !resolving && !center && options.length > 0) {
    const urgent = buildWorklist(patients)
      .map((task) => task.patient.center ?? NO_CENTER)
      .find((id) => options.some((o) => o.value === id));
    setPicked(urgent ?? options[0].value);
  }

  const setCenter = (value: string | null) => {
    setPicked(value);
    if (!value) return;
    try {
      localStorage.setItem(STORAGE_KEY, value);
    } catch {
      // Private mode or blocked storage: the pick just isn't remembered.
    }
  };

  const key = isSuperAdmin ? center : userRole ? 'own' : null;

  useEffect(() => {
    if (!isSuperAdmin) return;
    let cancelled = false;
    getCenters()
      .then((data) => {
        if (cancelled) return;
        setCenters(data);
        setCentersLoaded(true);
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

  return {
    userRole,
    isSuperAdmin,
    options,
    centersError,
    center,
    setCenter,
    key,
    resolving,
    current: result && result.key === key ? result : null,
  };
}
