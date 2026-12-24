import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AppDataContext, type RoleStatus } from './context/AppDataContext';
import type { Patient } from './types';
import { useTailwindDarkMirror } from './lib/colorScheme';
import LoginPage from './pages/LoginPage';
import DashboardPage from './pages/DashboardPage';
import PatientDetailsPage from './pages/PatientDetailsPage';
import PatientWizardPage from './pages/PatientWizardPage';
import AccessCodePage from './pages/AccessCodePage';
import LiveDemo from './pages/LiveDemo';
import AnalytikPage from './pages/AnalytikPage';
import EinstellungenPage from './pages/EinstellungenPage';
import AppShell from './components/layout/AppShell';
import { isLoggedIn, getMe, type UserRole } from './api/client';

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  if (!isLoggedIn()) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

export default function App() {
  useTailwindDarkMirror();

  const [notificationCount, setNotificationCount] = useState(0);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [userRole, setUserRole] = useState<UserRole | null>(null);
  const [roleStatus, setRoleStatus] = useState<RoleStatus>('loading');
  const [centerName, setCenterName] = useState<string | null>(null);
  const [centerCode, setCenterCode] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;

    const loadMe = async () => {
      if (!isLoggedIn()) {
        setCenterName(null);
        setCenterCode(null);
        return;
      }
      try {
        const data = await getMe();
        if (cancelled) return;
        setUserRole(data.role);
        setRoleStatus('loaded');
        setCenterName(data.center_name);
        setCenterCode(data.center_code);
      } catch {
        if (cancelled) return;
        setUserRole(null);
        setRoleStatus('error');
        setCenterName(null);
        setCenterCode(null);
      }
    };

    loadMe();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <AppDataContext.Provider
      value={{
        notificationCount,
        setNotificationCount,
        patients,
        setPatients,
        userRole,
        setUserRole,
        roleStatus,
        setRoleStatus,
        centerName,
        setCenterName,
        centerCode,
        setCenterCode,
      }}
    >
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/code" element={<AccessCodePage />} />
          <Route path="/p/:token" element={<PatientWizardPage />} />
          {/* Live demo (QR-code booth flow). Separate from /p/:token on
              purpose: that route means "a real patient record", this one is
              tied to no record and stores nothing. See LiveDemo.tsx. */}
          <Route path="/demo" element={<LiveDemo />} />
          <Route path="/demo/:token" element={<LiveDemo />} />
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <AppShell>
                  <DashboardPage />
                </AppShell>
              </ProtectedRoute>
            }
          />
          <Route
            path="/details/:token"
            element={
              <ProtectedRoute>
                <AppShell>
                  <PatientDetailsPage />
                </AppShell>
              </ProtectedRoute>
            }
          />
          <Route
            path="/analytik"
            element={
              <ProtectedRoute>
                <AppShell>
                  <AnalytikPage />
                </AppShell>
              </ProtectedRoute>
            }
          />
          <Route
            path="/einstellungen"
            element={
              <ProtectedRoute>
                <AppShell>
                  <EinstellungenPage />
                </AppShell>
              </ProtectedRoute>
            }
          />
        </Routes>
      </BrowserRouter>
    </AppDataContext.Provider>
  );
}
