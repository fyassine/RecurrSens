import { LockOpen } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { formatShortDay } from '../../../lib/days';
import { cardDetails, type PlanCard as Card, type ReleasePlanCard } from '../../../lib/weekPlan';
import PatientLink from '../PatientLink';

const BORDER = {
  overdue: 'border-solid border-[var(--app-danger)]',
  open: 'border-solid border-[var(--app-primary)]',
  planned: 'border-dashed border-[var(--app-text-secondary)]',
  release: 'border-solid border-[var(--app-text-secondary)]',
};

/** Every card has the same height: an id row and two text lines, also without a date. */
export default function PlanCard({
  card,
  onRelease,
}: {
  card: Card;
  onRelease: (card: ReleasePlanCard) => void;
}) {
  const navigate = useNavigate();
  const release = card.kind === 'release';
  const details = cardDetails(card);
  const more = card.kind === 'visit' ? card.more.length : 0;

  return (
    <div
      role="group"
      aria-label={`${card.patientId}, ${details}`}
      className={`wp-card flex min-w-0 flex-col rounded border bg-[var(--app-surface)] px-1 py-0.5 text-xs leading-4 text-[var(--app-text)] ${
        BORDER[card.kind === 'release' ? 'release' : card.state]
      }`}
    >
      {release ? (
        <PatientLink id={card.patient} patientId={card.patientId} />
      ) : (
        <span className="id-text flex min-h-8 items-center whitespace-nowrap text-[13px] font-semibold">
          {card.patientId}
        </span>
      )}
      <div className="wp-meta relative flex h-8 flex-col">
        <div className="wp-blur min-w-0">
          <span className="flex h-4 items-center gap-1 whitespace-nowrap">
            {release && <LockOpen size={12} className="shrink-0" aria-hidden />}
            <span className="truncate">{card.label}</span>
            {more > 0 && <span>+{more}</span>}
          </span>
          <span className="block h-4 whitespace-nowrap tabular-nums text-[var(--app-text-secondary)]">
            {card.date && formatShortDay(card.date)}
          </span>
        </div>
        <button
          type="button"
          className="wp-action"
          aria-label={release ? `Post-OP für ${card.patientId} freischalten` : `${card.patientId} öffnen, ${details}`}
          onClick={() =>
            card.kind === 'release'
              ? onRelease(card)
              : navigate(`/details/${card.patient}`, { state: { patientLabel: card.patientId } })
          }
        >
          {release ? 'Freischalten' : 'Öffnen'}
        </button>
      </div>
    </div>
  );
}
