import { useState } from 'react';
import { countByStatus, type StatusFilter } from '../../lib/worklist';
import PatientList from '../PatientList';
import SegmentFilter from './SegmentFilter';
import type { LayoutProps } from './types';

/** The patient table under the week plan; post-op is released on the board. */
export default function FilteredTable({ patients, loading, onChanged, table }: LayoutProps) {
  const [filter, setFilter] = useState<StatusFilter>('ALL');
  const counts = countByStatus(patients);
  return (
    <PatientList
      {...table}
      patients={patients}
      loading={loading}
      onRefresh={onChanged}
      activeFilter={filter === 'ALL' ? null : filter}
      toolbar={
        <SegmentFilter
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'ALL', label: 'Alle', count: counts.ALL },
            { value: 'PRE_OP', label: 'Prä-OP', count: counts.PRE_OP },
            { value: 'POST_OP', label: 'Post-OP', count: counts.POST_OP },
          ]}
        />
      }
    />
  );
}
