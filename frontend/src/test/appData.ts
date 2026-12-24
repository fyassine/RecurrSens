import type { ContextType } from 'react';
import type { AppDataContext } from '../context/AppDataContext';
import type { UserRole } from '../api/client';

/** Context value for a signed-in user whose role `/me/` has confirmed. */
export function appData(
  userRole: UserRole | null,
  extra: Partial<ContextType<typeof AppDataContext>> = {},
): ContextType<typeof AppDataContext> {
  return {
    notificationCount: 0,
    setNotificationCount: () => {},
    patients: [],
    setPatients: () => {},
    userRole,
    setUserRole: () => {},
    roleStatus: 'loaded',
    setRoleStatus: () => {},
    centerName: null,
    setCenterName: () => {},
    centerCode: null,
    setCenterCode: () => {},
    ...extra,
  };
}
