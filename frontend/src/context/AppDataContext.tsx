import { createContext, useContext } from 'react';
import type { Patient } from '../types';
import type { UserRole } from '../api/client';

interface AppDataContextValue {
  notificationCount: number;
  setNotificationCount: (count: number) => void;
  patients: Patient[];
  setPatients: (patients: Patient[]) => void;
  userRole: UserRole;
  setUserRole: (role: UserRole) => void;
  centerName: string | null;
  setCenterName: (name: string | null) => void;
  /** Code of the user's own center; patient IDs are numbered automatically with it. */
  centerCode: string | null;
  setCenterCode: (code: string | null) => void;
}

export const AppDataContext = createContext<AppDataContextValue>({
  notificationCount: 0,
  setNotificationCount: () => {},
  patients: [],
  setPatients: () => {},
  userRole: 'SUPER_ADMIN',
  setUserRole: () => {},
  centerName: null,
  setCenterName: () => {},
  centerCode: null,
  setCenterCode: () => {},
});

export function useAppData() {
  return useContext(AppDataContext);
}
