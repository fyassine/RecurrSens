import { Lock, LockOpen, X } from 'lucide-react';
import {
  cardDetails,
  dueText,
  sinceText,
  waitingText,
  type PlanCard,
  type ReleasePlanCard,
} from '../../../lib/weekPlan';
import PatientLink from '../PatientLink';
import { UNDO_MS, type HideCards } from './useHideCards';

const TONE = {
  overdue: 'bg-[color-mix(in_srgb,var(--app-danger)_14%,var(--app-surface))]',
  open: 'bg-[color-mix(in_srgb,var(--app-primary)_16%,var(--app-surface))]',
  planned: 'bg-[color-mix(in_srgb,var(--app-text-secondary)_12%,var(--app-surface))]',
};

export default function Card({
  card,
  today,
  isToday,
  onRelease,
  hiding,
}: {
  card: PlanCard;
  today: string;
  isToday: boolean;
  onRelease: (card: ReleasePlanCard) => void;
  hiding: HideCards;
}) {
  const details = `${card.patientId}, ${cardDetails(card)}`;
  const release = card.kind === 'release';

  if (hiding.pending.has(card.key)) {
    return (
      <li className="relative min-w-0 overflow-hidden rounded-lg border border-dashed border-[var(--app-border)] px-2 py-1.5 text-xs leading-4">
        <span role="status" className="block text-[var(--app-text-secondary)]">
          {card.patientId} ausgeblendet
        </span>
        <button
          type="button"
          // The focused X is gone, so focus moves on to the way back.
          autoFocus
          onClick={() => hiding.undo(card)}
          aria-label={`${card.patientId} wieder anzeigen`}
          // Inline: the unlayered global button font beats Tailwind's layered utilities.
          style={{ fontSize: 12, fontWeight: 600, lineHeight: 1.3 }}
          className="min-h-7 cursor-pointer border-0 bg-transparent p-0 text-[var(--app-primary)] underline"
        >
          Rückgängig
        </button>
        <span aria-hidden className="wp-countdown" style={{ animationDuration: `${UNDO_MS}ms` }} />
      </li>
    );
  }

  return (
    <li
      className={`relative flex min-w-0 items-center gap-1 rounded-lg px-2 py-1.5 text-xs leading-4 hover:brightness-95 dark:hover:brightness-125 ${
        TONE[card.kind === 'release' ? 'planned' : card.state]
      }`}
    >
      <div className="min-w-0 flex-1">
        {/* The link's ::after makes the whole card its click target. */}
        <PatientLink
          id={card.patient}
          patientId={card.patientId}
          label={details}
          title={details}
          className="min-h-5 after:absolute after:inset-0 after:content-['']"
        />
        {card.kind === 'release' ? (
          <span className="block text-[var(--app-text-secondary)]">{waitingText(card.date, today)}</span>
        ) : (
          // The link's name already says all of this.
          <span aria-hidden className="flex flex-wrap gap-x-1.5 text-[var(--app-text-secondary)]">
            <span>{[card.label, ...card.more.map((m) => m.entry.label)].join(', ')}</span>
            {card.state === 'overdue' ? (
              <span className="whitespace-nowrap text-[var(--app-danger)]">{sinceText(card.daysSince)} überfällig</span>
            ) : isToday ? (
              <span className="whitespace-nowrap tabular-nums">{dueText(card, today)}</span>
            ) : (
              card.state === 'open' && <span className="text-[var(--app-primary)]">offen</span>
            )}
          </span>
        )}
      </div>
      {release && (
        <button
          type="button"
          aria-label={`Post-OP für ${card.patientId} freischalten`}
          title="Post-OP freischalten"
          onClick={() => onRelease(card)}
          className="group/lock relative z-10 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-[var(--app-border)] bg-[var(--app-surface)] p-0 text-[var(--app-primary)] hover:border-[var(--app-primary)] hover:bg-[var(--app-primary)] hover:text-[var(--app-surface)]"
        >
          <Lock size={15} aria-hidden className="group-hover/lock:hidden group-focus-visible/lock:hidden" />
          <LockOpen size={15} aria-hidden className="hidden group-hover/lock:block group-focus-visible/lock:block" />
        </button>
      )}
      <button
        type="button"
        aria-label={`${card.patientId} aus der Zeitleiste entfernen`}
        title="Aus der Zeitleiste entfernen"
        onClick={() => hiding.hide(card)}
        className="relative z-10 -mr-1 flex size-6 pointer-coarse:size-8 shrink-0 cursor-pointer items-center justify-center self-start rounded border-0 bg-transparent p-0 text-[var(--app-text-secondary)] hover:bg-[var(--app-surface)] hover:text-[var(--app-text)]"
      >
        <X size={14} aria-hidden />
      </button>
    </li>
  );
}
