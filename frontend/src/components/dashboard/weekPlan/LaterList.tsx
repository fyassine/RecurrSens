import { useState } from 'react';
import type { ReleasePlanCard, VisitPlanCard } from '../../../lib/weekPlan';
import PlanCard from './PlanCard';
import ToggleButton from './ToggleButton';

/** Visits after the two weeks. */
export default function LaterList({
  cards,
  onRelease,
}: {
  cards: VisitPlanCard[];
  onRelease: (card: ReleasePlanCard) => void;
}) {
  const [open, setOpen] = useState(false);
  if (cards.length === 0) return null;
  return (
    <div className="section mt-2 px-1">
      <ToggleButton open={open} onToggle={() => setOpen((v) => !v)}>
        Später: {cards.length} {cards.length === 1 ? 'Termin' : 'Termine'}
      </ToggleButton>
      {open && (
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0 pb-2">
          {cards.map((card) => (
            <li key={card.key} className="w-full @min-[700px]:w-[104px]">
              <PlanCard card={card} onRelease={onRelease} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
