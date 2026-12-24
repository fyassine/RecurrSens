import { useId } from 'react';
import { formatShortDay, formatWeekday, isWeekend } from '../../../lib/days';
import type { PlanCard, ReleasePlanCard } from '../../../lib/weekPlan';
import Card from './Card';
import CollapsibleList from './CollapsibleList';
import type { HideCards } from './useHideCards';

export default function Day({
  day,
  today,
  cards,
  onRelease,
  hiding,
  phoneOnly = false,
}: {
  day: string;
  today: string;
  cards: PlanCard[];
  onRelease: (card: ReleasePlanCard) => void;
  hiding: HideCards;
  /** Today while another week is paged to: phones have no paging. */
  phoneOnly?: boolean;
}) {
  const id = useId();
  const isToday = day === today;
  const empty = cards.length === 0;
  const name = isToday ? 'Heute' : formatWeekday(day);
  const background = isToday
    ? 'bg-[color-mix(in_srgb,var(--app-primary)_6%,var(--app-surface))]'
    : isWeekend(day)
      ? 'bg-[var(--app-bg)]'
      : 'bg-[var(--app-surface)]';

  return (
    // Below 900px only today is shown, which holds what is overdue.
    <li className={`min-w-0 ${background} ${phoneOnly ? '@min-[900px]:hidden' : isToday ? '' : 'hidden @min-[900px]:block'}`}>
      <section aria-labelledby={id}>
        <h3
          id={id}
          className={`m-0 px-2 py-2 text-xs tabular-nums @min-[900px]:text-center ${
            isToday ? 'font-bold text-[var(--app-primary)]' : 'font-normal text-[var(--app-text-secondary)]'
          }`}
        >
          {name}, {formatShortDay(day)}
        </h3>
        {empty ? (
          isToday ? (
            <p className="m-0 px-2 pb-2 text-center text-xs text-[var(--app-text-secondary)]">Heute keine Termine</p>
          ) : (
            <span className="sr-only">Keine Termine</span>
          )
        ) : (
          <div className="px-1.5 pb-2">
            <CollapsibleList
              items={cards}
              // Today is the work list, so nothing in it is folded away.
              max={isToday ? cards.length : 6}
              name={name}
              moreText={(n) => `+${n} weitere`}
              className={`grid grid-cols-1 items-start gap-1.5 @min-[480px]:grid-cols-[repeat(auto-fill,minmax(165px,1fr))] ${
                isToday ? '' : '@min-[900px]:grid-cols-1'
              }`}
            >
              {(card) => (
                <Card key={card.key} card={card} today={today} isToday={isToday} onRelease={onRelease} hiding={hiding} />
              )}
            </CollapsibleList>
          </div>
        )}
      </section>
    </li>
  );
}
