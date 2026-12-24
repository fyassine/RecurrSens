import { createContext, useContext } from 'react';
import type { Patient } from '../types';
import type { UserRole } from '../api/client';

export type RoleStatus = 'loading' | 'loaded' | 'error';

interface AppDataContextValue {
  notificationCount: number;
  setNotificationCount: (count: number) => void;
  patients: Patient[];
  setPatients: (patients: Patient[]) => void;
  /** As confirmed by `/me/`; `null` until then and for accounts without a role. */
  userRole: UserRole | null;
  setUserRole: (role: UserRole | null) => void;
  roleStatus: RoleStatus;
  setRoleStatus: (status: RoleStatus) => void;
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
  userRole: null,
  setUserRole: () => {},
  roleStatus: 'loading',
  setRoleStatus: () => {},
  centerName: null,
  setCenterName: () => {},
  centerCode: null,
  setCenterCode: () => {},
});

export function useAppData() {
  return useContext(AppDataContext);
}
