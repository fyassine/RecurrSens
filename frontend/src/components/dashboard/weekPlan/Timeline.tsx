import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { ActionIcon, Button } from '@mantine/core';
import { addDays, diffDays, formatDay, formatShortDay, startOfWeek } from '../../../lib/days';
import type { PlanCard, ReleasePlanCard, WeekPlan } from '../../../lib/weekPlan';
import Day from './Day';
import { useHideCards } from './useHideCards';

/** One calendar week, Monday to Sunday. What is overdue or waits for release is listed under today. */
export default function Timeline({
  plan,
  onRelease,
}: {
  plan: WeekPlan;
  onRelease: (card: ReleasePlanCard) => void;
}) {
  const { today, overdue, todays, future, releases } = plan;
  const [week, setWeek] = useState(0);
  const hiding = useHideCards();
  const monday = startOfWeek(today);
  const last = future.at(-1);
  const lastWeek = last ? Math.floor(diffDays(monday, last.date) / 7) : 0;
  const start = addDays(monday, week * 7);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));

  const cardsOn = (day: string): PlanCard[] => {
    const cards = day === today ? [...overdue, ...todays, ...releases] : future.filter((c) => c.date === day);
    return cards.filter((c) => !hiding.gone.has(c.key));
  };

  // Today gets room for two cards side by side; the days behind it are empty and stay slim.
  const columns = days
    .map((day) => (day === today ? 'minmax(0,2.4fr)' : day < today ? 'minmax(0,0.6fr)' : 'minmax(0,1fr)'))
    .join(' ');

  return (
    <div className="section">
      {/* Phones show today only, so there is nothing to page. */}
      <div className="hidden @min-[900px]:block">
        <div className="section-header justify-between">
          <span className="text-[13px] tabular-nums" aria-live="polite">
            {formatShortDay(start)}–{formatDay(days[6])}
          </span>
          <div className="flex items-center gap-1">
            <ActionIcon variant="default" size={30} aria-label="Vorherige Woche" disabled={week === 0} onClick={() => setWeek(week - 1)}>
              <ChevronLeft size={16} />
            </ActionIcon>
            <Button variant="default" size="compact-sm" h={30} onClick={() => setWeek(0)}>
              Heute
            </Button>
            <ActionIcon variant="default" size={30} aria-label="Nächste Woche" disabled={week >= lastWeek} onClick={() => setWeek(week + 1)}>
              <ChevronRight size={16} />
            </ActionIcon>
          </div>
        </div>
      </div>
      <ol
        aria-label="Wochenkalender"
        className="m-0 grid list-none gap-px bg-[var(--app-border)] p-0 @min-[900px]:min-h-80 @min-[900px]:grid-cols-[var(--week)]"
        style={{ '--week': columns } as React.CSSProperties}
      >
        {week !== 0 && (
          <Day day={today} today={today} cards={cardsOn(today)} onRelease={onRelease} hiding={hiding} phoneOnly />
        )}
        {days.map((day) => (
          // Keyed by day, so that another week starts folded.
          <Day key={day} day={day} today={today} cards={cardsOn(day)} onRelease={onRelease} hiding={hiding} />
        ))}
      </ol>
    </div>
  );
}
