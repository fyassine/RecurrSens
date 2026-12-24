import { Link } from 'react-router-dom';

/** The full patient ID as a keyboard-reachable link; numbers repeat across centers. */
export default function PatientLink({ id, patientId }: { id: string; patientId: string }) {
  return (
    <Link
      to={`/details/${id}`}
      state={{ patientLabel: patientId }}
      onClick={(e) => e.stopPropagation()}
      className="id-text inline-flex min-h-8 items-center whitespace-nowrap text-[13px] font-semibold text-[var(--app-primary)] no-underline hover:underline"
    >
      {patientId}
    </Link>
  );
}
