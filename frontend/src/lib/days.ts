// Calendar days as `YYYY-MM-DD` strings. All arithmetic runs in UTC, so neither
// the browser's time zone nor DST can shift a day.

const DAY_MS = 86_400_000;

function toUtc(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

export function addDays(day: string, days: number): string {
  return new Date(toUtc(day) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Days from `from` to `to`; negative if `to` is earlier. */
export function diffDays(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
}

export function isWeekend(day: string): boolean {
  return [0, 6].includes(new Date(toUtc(day)).getUTCDay());
}

/** The Monday of the day's week. */
export function startOfWeek(day: string): string {
  return addDays(day, -((new Date(toUtc(day)).getUTCDay() + 6) % 7));
}

function format(day: string, options: Intl.DateTimeFormatOptions): string {
  return new Date(toUtc(day)).toLocaleDateString('de-DE', { ...options, timeZone: 'UTC' });
}

/** 25.12. */
export const formatShortDay = (day: string) => format(day, { day: '2-digit', month: '2-digit' });

/** 25.12.2026 */
export const formatDay = (day: string) =>
  format(day, { day: '2-digit', month: '2-digit', year: 'numeric' });

export const formatWeekday = (day: string) => format(day, { weekday: 'short' });

/** Freitag, 25.12.2026 */
export const formatLongDay = (day: string) =>
  format(day, { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });

export function formatWindow(start: string | null, end: string | null): string | null {
  if (!start || !end) return null;
  return start === end ? formatDay(start) : `${formatShortDay(start)}–${formatDay(end)}`;
}

/** The server counts visit days in Europe/Berlin. */
export function todayInBerlin(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
