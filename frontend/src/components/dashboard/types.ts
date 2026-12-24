import type { Patient } from '../../types';

export interface LayoutProps {
  patients: Patient[];
  loading: boolean;
  refreshKey: number;
  onChanged: () => void;
  table: {
    selectedIds: Set<string>;
    onSelectionChange: (ids: Set<string>) => void;
    onExport: () => void;
    exporting: boolean;
    exportCount: number;
  };
}
