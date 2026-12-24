import { Link } from 'react-router-dom';

/** The full patient ID as a keyboard-reachable link; numbers repeat across centers. */
export default function PatientLink({
  id,
  patientId,
  label,
  title,
  className = 'min-h-8',
}: {
  id: string;
  patientId: string;
  /** Accessible name, if the link stands for more than the ID. */
  label?: string;
  title?: string;
  className?: string;
}) {
  return (
    <Link
      to={`/details/${id}`}
      state={{ patientLabel: patientId }}
      onClick={(e) => e.stopPropagation()}
      aria-label={label}
      title={title}
      className={`id-text inline-flex items-center whitespace-nowrap text-[13px] font-semibold text-[var(--app-primary)] no-underline hover:underline ${className}`}
    >
      {patientId}
    </Link>
  );
}
