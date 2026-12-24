import type { ReleasePlanCard, WeekPlan } from '../../../lib/weekPlan';
import { DayHeading, OverdueHeading } from './Headings';
import Stack from './Stack';

/**
 * One row, Überfällig sticky at the left; empty days are slim. Columns with cards
 * have one fixed width, and dividers are shadows so that they take none of it.
 */
export default function TimelineBoard({
  plan,
  onRelease,
}: {
  plan: WeekPlan;
  onRelease: (card: ReleasePlanCard) => void;
}) {
  return (
    <div className="section">
      <div className="flex flex-col @min-[700px]:flex-row @min-[700px]:overflow-x-auto">
        <div
          role="group"
          aria-label="Überfällig"
          className={`min-w-0 bg-[var(--app-surface)] @min-[700px]:sticky @min-[700px]:left-0 @min-[700px]:z-10 @min-[700px]:block @min-[700px]:w-28 @min-[700px]:shrink-0 @min-[700px]:shadow-[inset_-1px_0_0_var(--app-border)] ${
            plan.overdue.length === 0 ? 'hidden' : ''
          }`}
        >
          <OverdueHeading count={plan.overdue.length} />
          <Stack cards={plan.overdue} name="Überfällig" onRelease={onRelease} />
        </div>
        {plan.days.map((day, i) => {
          const cards = plan.byDay[i];
          const slim = i > 0 && cards.length === 0;
          return (
            <div
              key={day}
              role="group"
              aria-label={i === 0 ? 'Heute' : day}
              className={`min-w-0 border-t border-[var(--app-border)] @min-[700px]:border-t-0 ${
                slim
                  ? 'hidden @min-[700px]:block @min-[700px]:w-12 @min-[700px]:shrink-0'
                  : '@min-[700px]:w-28 @min-[700px]:shrink-0'
              } ${
                i === 7
                  ? '@min-[700px]:shadow-[inset_2px_0_0_var(--app-text-secondary)]'
                  : i > 0
                    ? '@min-[700px]:shadow-[inset_1px_0_0_var(--app-border)]'
                    : ''
              }`}
            >
              <DayHeading day={day} today={i === 0} count={cards.length} stacked={slim} />
              <Stack cards={cards} name={i === 0 ? 'Heute' : day} onRelease={onRelease} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
