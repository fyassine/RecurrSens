import { useEffect, useState } from 'react';
import { BrowserRouter, Route, Routes, useNavigate } from 'react-router-dom';
import AppShell from '../components/layout/AppShell';
import { AppDataContext } from '../context/AppDataContext';
import { useTailwindDarkMirror } from '../lib/colorScheme';
import DashboardPage from '../pages/DashboardPage';
import type { Patient } from '../types';

function BackButton() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      Zurück
    </button>
  );
}

export default function PreviewApp({ scheme }: { scheme?: 'light' | 'dark' }) {
  useTailwindDarkMirror();
  // After the mirror, so a forced scheme wins.
  useEffect(() => {
    if (scheme) document.documentElement.classList.toggle('dark', scheme === 'dark');
  });
  const [patients, setPatients] = useState<Patient[]>([]);
  const [notificationCount, setNotificationCount] = useState(0);

  return (
    <AppDataContext.Provider
      value={{
        notificationCount,
        setNotificationCount,
        patients,
        setPatients,
        userRole: 'SUPER_ADMIN',
        setUserRole: () => {},
        roleStatus: 'loaded',
        setRoleStatus: () => {},
        centerName: null,
        setCenterName: () => {},
        centerCode: null,
        setCenterCode: () => {},
      }}
    >
      <BrowserRouter basename="/preview.html">
        <Routes>
          <Route
            path="/details/:token"
            element={
              <AppShell>
                <p>Die Detailansicht ist in der Vorschau nicht enthalten.</p>
                <BackButton />
              </AppShell>
            }
          />
          <Route
            path="*"
            element={
              <AppShell>
                <DashboardPage />
              </AppShell>
            }
          />
        </Routes>
      </BrowserRouter>
    </AppDataContext.Provider>
  );
}
