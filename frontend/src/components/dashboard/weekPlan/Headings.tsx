import { AlertTriangle } from 'lucide-react';
import { formatShortDay, formatWeekday } from '../../../lib/days';

export function OverdueHeading({ count }: { count: number }) {
  return (
    <h3 className="m-0 flex min-h-11 items-center gap-1 border-b-2 border-[var(--app-danger)] px-2 py-1 text-xs font-semibold text-[var(--app-danger)]">
      <AlertTriangle size={14} className="shrink-0" aria-hidden />
      Überfällig{count > 0 && ` (${count})`}
    </h3>
  );
}

export function DayHeading({
  day,
  today,
  count,
  stacked = false,
}: {
  day: string;
  today: boolean;
  count: number;
  /** Weekday and date on two lines, for slim columns. */
  stacked?: boolean;
}) {
  return (
    <h3
      className={`m-0 min-h-11 border-b-2 py-1 text-xs tabular-nums ${stacked ? 'px-0.5 text-center' : 'px-2'} ${
        today
          ? 'border-[var(--app-primary)] font-semibold text-[var(--app-primary)]'
          : 'border-[var(--app-border)] font-normal text-[var(--app-text-secondary)]'
      }`}
    >
      <span className={stacked ? 'block' : ''}>{today ? 'Heute' : formatWeekday(day)}</span>{' '}
      <span className={stacked ? 'block' : 'whitespace-nowrap'}>{formatShortDay(day)}</span>
      {count > 0 && <span className="whitespace-nowrap"> ({count})</span>}
    </h3>
  );
}
