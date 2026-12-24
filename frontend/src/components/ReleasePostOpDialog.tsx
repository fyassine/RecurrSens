import { useState } from 'react';
import { getActionError, releasePostOp } from '../api/client';
import ConfirmDialog from './ConfirmDialog';

/** "Post-OP freischalten". Mount it only while open. */
export default function ReleasePostOpDialog({
  patient,
  onClose,
  onDone,
}: {
  patient: { id: string; patient_id: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const [error, setError] = useState('');

  const handleConfirm = async () => {
    setError('');
    try {
      await releasePostOp(patient.id);
      onDone();
      onClose();
    } catch (err) {
      setError(getActionError(err, 'Die Post-OP-Aufnahmen konnten nicht freigeschaltet werden.'));
    }
  };

  return (
    <ConfirmDialog
      open
      title={`Post-OP für ${patient.patient_id} freischalten?`}
      message={
        <>
          Heute zählt als POD 1, der erste Tag nach der OP. Der Patient kann ab sofort aufnehmen.
          POD 2 und POD 7 werden automatisch geplant.
          {error && <span role="alert" className="mt-2 block text-[var(--app-danger)]">{error}</span>}
        </>
      }
      confirmLabel="Freischalten"
      onConfirm={handleConfirm}
      onCancel={onClose}
    />
  );
}
