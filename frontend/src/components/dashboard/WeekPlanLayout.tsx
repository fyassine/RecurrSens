import { useState } from 'react';
import { Alert, Loader, Select } from '@mantine/core';
import { useCenterTimeline } from '../../hooks/useCenterTimeline';
import { buildWeekPlan, type ReleasePlanCard } from '../../lib/weekPlan';
import type { Timeline } from '../../types';
import ReleasePostOpDialog from '../ReleasePostOpDialog';
import FilteredTable from './FilteredTable';
import type { LayoutProps } from './types';
import LaterList from './weekPlan/LaterList';
import TimelineBoard from './weekPlan/TimelineBoard';

/** The coming two weeks as a board, above the patient table. */
export default function WeekPlanLayout(props: LayoutProps) {
  return (
    <>
      <WeekPlan {...props} />
      <FilteredTable {...props} />
    </>
  );
}

function WeekPlan({ patients, loading, refreshKey, onChanged }: LayoutProps) {
  // Held here so that reloading the board does not unmount the dialog.
  const [releaseFor, setReleaseFor] = useState<ReleasePlanCard | null>(null);
  const { userRole, isSuperAdmin, options, centersError, center, setCenter, key, resolving, current } =
    useCenterTimeline(patients, refreshKey, { ready: !loading });

  if (!userRole) return null;

  let body: React.ReactNode;
  if (resolving || (key && !current)) {
    body = (
      <div className="section flex justify-center py-4" role="status" aria-label="Termine werden geladen">
        <Loader size="sm" />
      </div>
    );
  } else if (!key) {
    body = (
      <p className="section m-0 px-3 py-3 text-[13px] text-[var(--app-text-secondary)]">
        Bitte wählen Sie ein Zentrum, um die Termine zu sehen.
      </p>
    );
  } else if (!current?.data) {
    body = <Alert color="red">{current?.error}</Alert>;
  } else {
    // Keyed so that another center starts collapsed.
    body = (
      <Board key={key} timeline={current.data} onRelease={setReleaseFor} />
    );
  }

  return (
    <div className="@container mb-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-title m-0">Wochenplan</h2>
        {isSuperAdmin && (
          <Select
            size="sm"
            aria-label="Zentrum für die Terminübersicht"
            placeholder="Zentrum wählen"
            data={options}
            value={center}
            onChange={setCenter}
            allowDeselect={false}
          />
        )}
      </div>
      {centersError && isSuperAdmin && (
        <Alert color="red" mb="xs">
          Zentren konnten nicht geladen werden.
        </Alert>
      )}
      {body}
      {releaseFor && (
        <ReleasePostOpDialog
          patient={{ id: releaseFor.patient, patient_id: releaseFor.patientId }}
          onClose={() => setReleaseFor(null)}
          onDone={onChanged}
        />
      )}
    </div>
  );
}

function Board({ timeline, onRelease }: { timeline: Timeline; onRelease: (card: ReleasePlanCard) => void }) {
  const plan = buildWeekPlan(timeline);
  return (
    <div className="@container min-w-0">
      <TimelineBoard plan={plan} onRelease={onRelease} />
      <LaterList cards={plan.later} onRelease={onRelease} />
    </div>
  );
}
