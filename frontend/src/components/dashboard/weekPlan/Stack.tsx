import { useState } from 'react';
import { stackCards, type PlanCard as Card, type ReleasePlanCard } from '../../../lib/weekPlan';
import PlanCard from './PlanCard';
import ToggleButton from './ToggleButton';

/** A column's cards: two, then the edges of the rest. */
export default function Stack({
  cards,
  name,
  onRelease,
}: {
  cards: Card[];
  /** The column, for the button's accessible name. */
  name: string;
  onRelease: (card: ReleasePlanCard) => void;
}) {
  const [open, setOpen] = useState(false);
  const { full, hidden } = stackCards(cards, 2);
  const text = open ? 'Weniger anzeigen' : `+${hidden} weitere`;

  return (
    <div className="flex min-w-0 flex-col gap-1 p-1">
      {cards.length === 0 ? (
        <p className="m-0 px-1 py-1 text-xs text-[var(--app-text-secondary)]">–</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {(open ? cards : full).map((card) => (
            <li key={card.key}>
              <PlanCard card={card} onRelease={onRelease} />
            </li>
          ))}
        </ul>
      )}
      {hidden > 0 && (
        <div>
          {!open && (
            <div aria-hidden className="-mt-1 mb-1">
              {Array.from({ length: Math.min(hidden, 2) }, (_, i) => (
                <div
                  key={i}
                  className="h-1 rounded-b border border-t-0 border-[var(--app-text-secondary)]"
                  style={{ marginInline: (i + 1) * 4 }}
                />
              ))}
            </div>
          )}
          <ToggleButton open={open} onToggle={() => setOpen((v) => !v)} label={`${text} (${name})`}>
            {text}
          </ToggleButton>
        </div>
      )}
    </div>
  );
}
